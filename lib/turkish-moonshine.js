// Turkish speech recognition for live captions: QiTV ASR's Turkish Moonshine small (CC BY 4.0,
// "QiTV ASR Turkish - Ozan Karaali"; Moonshine Streaming Small trained further on Turkish TV
// dialogue) with a fused Turkish LSTM language model (external TV-polished 1024-dim LSTM minus
// the decoder's distilled 384-dim internal LM, quantized to 8 bits with the small LSTM kept fp32).
// It reads whole pieces of speech, as English Moonshine does, and writes cased, punctuated text,
// numbers as words.
//
// Its int8 Moonshine v2 files and fused LM run here with onnxruntime-web (lib/ort.bundle.min.mjs,
// the one transformers.js uses): the encoder over the piece, then the merged decoder with batched
// beam search and shallow fusion with the LSTM LM. Read again as a sentence grows, it can go on
// from its last reading (below) and reuses cached LM states across readings.

// A pinned revision: unsigned decoder weights (a4dea612) plus its fused dynamic-batch LM (lm/lm.int8.onnx).
const REVISION = '9f30ce1c73559df212e5946c7a55243a8025c60f';
const REPO_URL = `https://huggingface.co/ozankaraali/qitv-asr-tr-moonshine-small/resolve/${REVISION}/`;
const MODEL_URL = `${REPO_URL}onnx/`;
const LM_URL = `${REPO_URL}lm/`;
const ENCODER = 'encoder_model_quantized.onnx';
const DECODER = 'decoder_model_merged_quantized.onnx';
const TOKENS = 'tokens.txt';
const LM_FILE = 'lm.int8.onnx';
const CACHE = 'limitr-qitv-asr-tr-moonshine-small';
export const TURKISH_MOONSHINE_MB = 200;

const SAMPLE_RATE = 16000;
const FRAME = 80;          // the encoder reads whole 80-sample (5 ms) frames
const BOS = 1;
const EOS = 2;
const HEADS = 8;           // the decoder's attention heads, and each one's size
const HEAD_SIZE = 64;
// Beam search and shallow fusion settings (matching QiTV's services/captions/moon_beam.py):
// the fused LM already bakes in scale=2.0 and non-EOS shift=0.4, so LM_WEIGHT=0.10, LENGTH_BONUS=0.41
// evaluates 0.20 * (log p_LM - ratio * log p_ILM) + 0.45 per non-EOS token.
const BEAM_WIDTH = 4;
const PRE_TOPK = 8;
const LM_WEIGHT = 0.10;
const LENGTH_BONUS = 0.41;
const EOS_GAP = 1.0;       // an end only within this of the hypothesis's best token
const LM_LAYERS = 2;
const LM_HIDDEN = 1408;    // 1024 (external LM) + 384 (distilled internal LM)
const LM_STATE_LEN = LM_LAYERS * LM_HIDDEN;
const LM_CACHE_MAX = 512;  // LRU cached LM states across growing readings (~30 MB max)
// QiTV's cap on a piece's tokens (services/captions/guards.py): about three words a second at
// most in fast speech, a word a token or two. It leaves room for that and stops a loop early.
const TOKENS_BASE = 8;
const TOKENS_PER_S = 6;
// QiTV's token-level loop guard (services/captions/moon_ort.py): drop a beam hypothesis whose tail
// repeats an n-gram of 1..8 tokens (4+ times for n <= 2, 3+ times for longer).
const LOOP_MAX_N = 8;

// A model file from the Cache API, or downloaded once into it
async function modelFile(base, name) {
  const url = base + name;
  const cache = await caches.open(CACHE);
  let response = await cache.match(url);
  if (!response) {
    response = await fetch(url);
    if (!response.ok) throw new Error(`${name}: HTTP ${response.status}`);
    await cache.put(url, response.clone());
  }
  return new Uint8Array(await response.arrayBuffer());
}

// Files kept from another revision (an earlier Limitr's download) go once this one's are in
async function pruneStale() {
  const cache = await caches.open(CACHE);
  for (const request of await cache.keys()) if (!request.url.startsWith(REPO_URL)) await cache.delete(request);
}

// tokens.txt: each piece's bytes in base64, then its id. The first four (the specials) are a NUL.
function readPieces(text) {
  const decoder = new TextDecoder();
  const pieces = [];
  for (const line of text.split('\n')) {
    const [encoded, id] = line.trim().split(' ');
    if (!encoded || id === undefined) continue;
    const bytes = Uint8Array.from(atob(encoded), c => c.charCodeAt(0));
    pieces[Number(id)] = bytes.length === 1 && bytes[0] === 0 ? '' : decoder.decode(bytes);
  }
  return pieces;
}

// Top `count` next tokens from a row of logits (as { token, lp } with log-softmax over the whole
// row), excluding control tokens 0, 1, 3 (padding, BOS, UNK).
export function bestTokens(data, offset, width, count) {
  let max = -Infinity;
  for (let i = 0; i < width; i++) {
    const v = data[offset + i];
    if (v > max) max = v;
  }
  let sum = 0;
  for (let i = 0; i < width; i++) sum += Math.exp(data[offset + i] - max);
  const norm = max + Math.log(sum);
  const topTok = new Int32Array(count);
  const topVal = new Float32Array(count);
  topVal.fill(-Infinity);
  for (let v = 0; v < width; v++) {
    if (v <= 3 && v !== EOS) continue;
    const val = data[offset + v];
    if (val <= topVal[count - 1]) continue;
    let k = count - 1;
    while (k > 0 && (val > topVal[k - 1] || (val === topVal[k - 1] && v < topTok[k - 1]))) {
      topVal[k] = topVal[k - 1];
      topTok[k] = topTok[k - 1];
      k--;
    }
    topVal[k] = val;
    topTok[k] = v;
  }
  const out = [];
  for (let k = 0; k < count; k++) if (topVal[k] > -Infinity) out.push({ token: topTok[k], lp: topVal[k] - norm });
  return out;
}

// Whether the tail of `tokens` repeats an n-gram like a decoder loop
export function loopTail(tokens) {
  const size = tokens.length;
  for (let n = 1; n <= LOOP_MAX_N; n++) {
    const repeats = n <= 2 ? 4 : 3;
    if (size < n * repeats) break;
    let ok = true;
    for (let k = 2; k <= repeats && ok; k++) {
      const a = size - n * k;
      const b = size - n;
      for (let j = 0; j < n; j++) {
        if (tokens[a + j] !== tokens[b + j]) {
          ok = false;
          break;
        }
      }
    }
    if (ok) return true;
  }
  return false;
}

// Group tokens into words (a word starts at a piece with a leading space)
function toResult(written, pieces) {
  const words = [];
  for (const token of written) {
    const piece = pieces[token] || '';
    if (!words.length || piece.startsWith(' ')) words.push({ tokens: [token], text: piece });
    else {
      words[words.length - 1].tokens.push(token);
      words[words.length - 1].text += piece;
    }
  }
  return { text: written.map(id => pieces[id] || '').join('').trim(), tokens: written, words: words.slice(0, -1) };
}

// Reading the line being spoken again as it grows (lib/transcriber.js), most of the cost was
// reading what was already read. So a reading may be given:
//   - prefix: the tokens already shown, which the decoder takes in one call instead of writing
//     them again a token at a time; it goes on from there;
//   - key: the piece it continues (the same sentence, longer). The encoder then reads only the
//     new sound and STITCH.leftS before it, and its output is joined to the last reading's,
//     whose last STITCH.rightS (heard without what followed) is read again. A piece no longer
//     than the last reading (the finished sentence) takes the start of its output.
// A reading's result: { text, tokens, words }, words being each of its words but the last (the
// word being spoken, which the next reading often changes) as { tokens, text }.
// The decoder's cached calls never read the encoder's output (its keys and values come in the
// cache), so they get a one-frame stand-in: same tokens (measured), less work a token.
const HOP = 320;                         // sound samples to an encoder frame (20 ms)
const STITCH = { leftS: 1.0, rightS: 0.5 };
const KEPT = 2;                          // encoder outputs kept, for the pieces being read

// ort: onnxruntime-web, its threads already set. base: where the onnx files are (tests), else the Hub;
// lmBase: where lm.int8.onnx is (defaults to Hub's lm/ or `base` for local servers);
// stitch: STITCH's lengths instead (benches), or false to read every piece whole;
// beam: beam width (default 4; 1 without LM runs greedy).
export async function loadTurkishMoonshine(ort, {
  base = MODEL_URL,
  lmBase = base === MODEL_URL ? LM_URL : base,
  stitch = STITCH,
  beam = BEAM_WIDTH,
  useLm = true
} = {}) {
  const fetches = [ENCODER, DECODER, TOKENS].map(name => modelFile(base, name));
  const wantLm = Boolean(useLm && beam > 1);
  if (wantLm) fetches.push(modelFile(lmBase, LM_FILE));
  const [encoderBytes, decoderBytes, tokenBytes, lmBytes] = await Promise.all(fetches);
  if (base === MODEL_URL) pruneStale().catch(() => {});

  const options = { executionProviders: ['wasm'], graphOptimizationLevel: 'all' };
  const encoder = await ort.InferenceSession.create(encoderBytes, options);
  const decoder = await ort.InferenceSession.create(decoderBytes, options);
  const lmSess = lmBytes ? await ort.InferenceSession.create(lmBytes, options) : null;

  const pieces = readPieces(new TextDecoder().decode(tokenBytes));
  const past = decoder.inputNames.filter(name => name.startsWith('past_key_values.'));
  const selfPast = past.filter(name => name.includes('.decoder.'));
  const crossPast = past.filter(name => name.includes('.encoder.'));
  const present = name => name.replace('past_key_values.', 'present.');
  const stepFetches = ['logits', ...selfPast.map(present)];
  const empty = new ort.Tensor('float32', new Float32Array(0), [1, HEADS, 0, HEAD_SIZE]);
  const ids = (list, batch = 1) => new ort.Tensor('int64', BigInt64Array.from(list, BigInt), [batch, list.length / batch]);
  const kept = new Map();                // key -> { length, hidden }
  const standIns = new Map();            // batch -> [batch, 1, encWidth] zero tensor

  // LRU cache of LM states keyed by comma-joined token ids: growing readings hit cached prefixes
  const lmCache = new Map();
  let lmRoot = null;
  if (lmSess) {
    const zeros = new Float32Array(LM_STATE_LEN);
    const r = await lmSess.run({
      x: ids([BOS]),
      h0: new ort.Tensor('float32', zeros, [LM_LAYERS, 1, LM_HIDDEN]),
      c0: new ort.Tensor('float32', zeros, [LM_LAYERS, 1, LM_HIDDEN])
    });
    lmRoot = {
      key: '',
      row: new Float32Array(r.log_softmax.data),
      h: new Float32Array(r.next_h0.data),
      c: new Float32Array(r.next_c0.data)
    };
    r.log_softmax.dispose?.();
    r.next_h0.dispose?.();
    r.next_c0.dispose?.();
  }

  function lmCacheGet(key) {
    const hit = lmCache.get(key);
    if (!hit) return null;
    lmCache.delete(key);
    lmCache.set(key, hit);
    return hit;
  }

  function lmCacheSet(key, value) {
    if (lmCache.has(key)) lmCache.delete(key);
    lmCache.set(key, value);
    if (lmCache.size > LM_CACHE_MAX) lmCache.delete(lmCache.keys().next().value);
  }

  // Evaluate any LM nodes missing their next-token row in a single batched call (batch = 1..beam)
  async function ensureLmNodes(nodes) {
    const todo = [];
    const seen = new Map();
    for (const node of nodes) {
      if (node.row) continue;
      const hit = lmCacheGet(node.key);
      if (hit) {
        node.row = hit.row;
        node.h = hit.h;
        node.c = hit.c;
        node.parent = null;
        continue;
      }
      if (!seen.has(node.key)) {
        seen.set(node.key, node);
        todo.push(node);
      }
    }
    if (!todo.length) return;
    const M = todo.length;
    const xArr = new BigInt64Array(M);
    const hArr = new Float32Array(LM_LAYERS * M * LM_HIDDEN);
    const cArr = new Float32Array(LM_LAYERS * M * LM_HIDDEN);
    for (let b = 0; b < M; b++) {
      const n = todo[b];
      xArr[b] = BigInt(n.token);
      const ph = n.parent.h;
      const pc = n.parent.c;
      for (let l = 0; l < LM_LAYERS; l++) {
        const src = l * LM_HIDDEN;
        const dst = (l * M + b) * LM_HIDDEN;
        hArr.set(ph.subarray(src, src + LM_HIDDEN), dst);
        cArr.set(pc.subarray(src, src + LM_HIDDEN), dst);
      }
    }
    const r = await lmSess.run({
      x: new ort.Tensor('int64', xArr, [M, 1]),
      h0: new ort.Tensor('float32', hArr, [LM_LAYERS, M, LM_HIDDEN]),
      c0: new ort.Tensor('float32', cArr, [LM_LAYERS, M, LM_HIDDEN])
    });
    const ls = r.log_softmax.data;
    const vocab = r.log_softmax.dims[r.log_softmax.dims.length - 1];
    const nh = r.next_h0.data;
    const nc = r.next_c0.data;
    for (let b = 0; b < M; b++) {
      const n = todo[b];
      const row = new Float32Array(vocab);
      row.set(ls.subarray(b * vocab, (b + 1) * vocab));
      const h = new Float32Array(LM_STATE_LEN);
      const c = new Float32Array(LM_STATE_LEN);
      for (let l = 0; l < LM_LAYERS; l++) {
        const src = (l * M + b) * LM_HIDDEN;
        const dst = l * LM_HIDDEN;
        h.set(nh.subarray(src, src + LM_HIDDEN), dst);
        c.set(nc.subarray(src, src + LM_HIDDEN), dst);
      }
      n.row = row;
      n.h = h;
      n.c = c;
      n.parent = null;
      lmCacheSet(n.key, { row, h, c });
    }
    r.log_softmax.dispose?.();
    r.next_h0.dispose?.();
    r.next_c0.dispose?.();
    // Copy onto any duplicate-key nodes in `nodes`
    for (const node of nodes) {
      if (!node.row) {
        const ref = seen.get(node.key);
        node.row = ref.row;
        node.h = ref.h;
        node.c = ref.c;
        node.parent = null;
      }
    }
  }

  // Advance LM state through a known prefix, hitting cached prefix states whenever possible
  async function lmNodeForPrefix(prefix) {
    if (!lmSess) return null;
    if (!prefix.length) return lmRoot;
    const keys = new Array(prefix.length);
    for (let i = 0; i < prefix.length; i++) keys[i] = i === 0 ? String(prefix[0]) : `${keys[i - 1]},${prefix[i]}`;
    // Find the longest already-cached prefix
    let node = lmRoot;
    let start = 0;
    for (let i = prefix.length - 1; i >= 0; i--) {
      const hit = lmCacheGet(keys[i]);
      if (hit) {
        node = { key: keys[i], row: hit.row, h: hit.h, c: hit.c, parent: null };
        start = i + 1;
        break;
      }
    }
    for (let i = start; i < prefix.length; i++) {
      const next = { parent: node, token: prefix[i], key: keys[i], row: null, h: null, c: null };
      await ensureLmNodes([next]);
      node = next;
    }
    return node;
  }

  function standInFor(batch, encWidth) {
    let tensor = standIns.get(batch);
    if (!tensor) {
      tensor = new ort.Tensor('float32', new Float32Array(batch * encWidth), [batch, 1, encWidth]);
      standIns.set(batch, tensor);
    }
    return tensor;
  }

  async function encodeWhole(samples) {
    const { last_hidden_state: hidden } = await encoder.run({ input_values: new ort.Tensor('float32', samples, [1, samples.length]) });
    return hidden;
  }

  // The encoder's output for `samples`, from the last reading of the same piece where it can
  async function encode(samples, key) {
    const prior = key != null && stitch ? kept.get(key) : null;
    let hidden = null;
    if (prior && samples.length <= prior.length && samples.length % HOP === 0) {
      // No new sound (the finished sentence, its trailing pause trimmed): the start of the last
      // reading's output, which heard all of it and a little after
      const [, frames, width] = prior.hidden.dims;
      const take = Math.min(frames, samples.length / HOP);
      hidden = new ort.Tensor('float32', prior.hidden.data.slice(0, take * width), [1, take, width]);
    } else if (prior && samples.length > prior.length && prior.length % HOP === 0) {
      const [, frames, width] = prior.hidden.dims;
      const keep = Math.max(0, frames - Math.round(stitch.rightS * SAMPLE_RATE / HOP));
      const from = Math.max(0, keep - Math.round(stitch.leftS * SAMPLE_RATE / HOP));
      if (from > 0) {
        const part = await encodeWhole(samples.subarray(from * HOP));
        const skip = keep - from;
        const total = keep + part.dims[1] - skip;
        const data = new Float32Array(total * width);
        data.set(prior.hidden.data.subarray(0, keep * width));
        data.set(part.data.subarray(skip * width), keep * width);
        part.dispose?.();
        hidden = new ort.Tensor('float32', data, [1, total, width]);
      }
    }
    if (!hidden) hidden = await encodeWhole(samples);
    if (key != null && stitch) {
      if (prior && prior.hidden !== hidden) prior.hidden.dispose?.();
      kept.delete(key);
      kept.set(key, { length: samples.length, hidden });
      while (kept.size > KEPT) {
        const oldestKey = kept.keys().next().value;
        kept.get(oldestKey).hidden.dispose?.();
        kept.delete(oldestKey);
      }
    }
    return hidden;
  }

  // Greedy decode (used only when beam <= 1 in benchmarks)
  async function decodeGreedy(hidden, written, cap) {
    const feeds = { input_ids: ids([BOS, ...written]), encoder_hidden_states: hidden, use_cache_branch: new ort.Tensor('bool', [false], [1]) };
    for (const name of past) feeds[name] = empty;
    let out = await decoder.run(feeds);
    const cross = Object.fromEntries(crossPast.map(name => [name, out[present(name)]]));
    const standIn = standInFor(1, hidden.dims[2]);
    const vocab = out.logits.dims[out.logits.dims.length - 1];
    try {
      while (written.length < cap) {
        const row = out.logits.data;
        const offset = row.length - vocab;
        let top = 0;
        for (let v = 1; v < vocab; v++) if (row[offset + v] > row[offset + top]) top = v;
        out.logits.dispose?.();
        if (top === EOS) break;
        written.push(top);
        if (written.length >= cap) break;
        const step = { input_ids: ids([top]), encoder_hidden_states: standIn, use_cache_branch: new ort.Tensor('bool', [true], [1]), ...cross };
        for (const name of selfPast) step[name] = out[present(name)];
        const prev = out;
        out = await decoder.run(step, stepFetches);
        for (const name of selfPast) prev[present(name)].dispose?.();
      }
    } finally {
      for (const name of selfPast) out[present(name)]?.dispose?.();
      for (const name of crossPast) cross[name]?.dispose?.();
    }
    return written;
  }

  // Batched beam search with optional LSTM LM shallow fusion
  async function decodeBeam(hidden, written, cap, width) {
    const encWidth = hidden.dims[2];
    const feeds = { input_ids: ids([BOS, ...written]), encoder_hidden_states: hidden, use_cache_branch: new ort.Tensor('bool', [false], [1]) };
    for (const name of past) feeds[name] = empty;
    const pref = await decoder.run(feeds);
    const vocab = pref.logits.dims[pref.logits.dims.length - 1];
    const firstRow = bestTokens(pref.logits.data, pref.logits.data.length - vocab, vocab, PRE_TOPK);
    pref.logits.dispose?.();

    const cross1 = Object.fromEntries(crossPast.map(name => [name, pref[present(name)]]));
    const crossByBatch = new Map([[1, cross1]]);
    function crossFor(B) {
      let c = crossByBatch.get(B);
      if (c) return c;
      c = {};
      for (const name of crossPast) {
        const t1 = cross1[name];
        const src = t1.data;
        const dst = new Float32Array(src.length * B);
        for (let b = 0; b < B; b++) dst.set(src, b * src.length);
        c[name] = new ort.Tensor('float32', dst, [B, t1.dims[1], t1.dims[2], t1.dims[3]]);
      }
      crossByBatch.set(B, c);
      return c;
    }

    let curSelf = Object.fromEntries(selfPast.map(name => [name, pref[present(name)]]));
    const lmWeight = lmSess ? LM_WEIGHT : 0;
    let live = [];
    const finished = [];
    let bestFinished = -Infinity;

    try {
      const startLm = await lmNodeForPrefix(written);
      live = [{ score: 0, tokens: written, model: 0, lm: 0, lmNode: startLm, slot: 0, row: firstRow }];
      for (let step = written.length; step <= cap; step++) {
        if (lmWeight) await ensureLmNodes(live.map(h => h.lmNode));
        const candidates = [];
        for (let index = 0; index < live.length; index++) {
          const h = live[index];
          if (!h.row.length) continue;
          const floor = h.row[0].lp - EOS_GAP;
          const lmRow = lmWeight ? h.lmNode.row : null;
          for (const { token, lp } of h.row) {
            if (token === EOS && lp < floor) continue;
            const model = h.model + lp;
            const fused = lmRow ? h.lm + lmRow[token] : 0;
            const count = h.tokens.length + (token !== EOS ? 1 : 0);
            const score = model + lmWeight * fused + LENGTH_BONUS * count;
            candidates.push({ score, index, token, model, fused });
          }
        }
        candidates.sort((a, b) => b.score - a.score);
        const chosen = [];
        for (let rank = 0; rank < candidates.length; rank++) {
          const c = candidates[rank];
          const parent = live[c.index];
          if (c.token === EOS) {
            if (rank < width) {
              finished.push({ score: c.score, tokens: parent.tokens });
              if (c.score > bestFinished) bestFinished = c.score;
            }
            continue;
          }
          const tokens = [...parent.tokens, c.token];
          if (loopTail(tokens)) continue;
          if (tokens.length >= cap) {
            finished.push({ score: c.score, tokens });
            if (c.score > bestFinished) bestFinished = c.score;
            continue;
          }
          const lmNode = lmWeight ? {
            parent: parent.lmNode,
            token: c.token,
            key: parent.lmNode.key ? `${parent.lmNode.key},${c.token}` : String(c.token),
            row: null,
            h: null,
            c: null
          } : null;
          chosen.push({
            score: c.score, tokens, model: c.model, lm: c.fused, lmNode,
            parentSlot: parent.slot, slot: chosen.length, row: null
          });
          if (chosen.length === width) break;
        }
        if (!chosen.length) break;
        if (finished.length >= width && chosen[0].score < bestFinished) break;

        const B = chosen.length;
        const stepFeed = {
          input_ids: new ort.Tensor('int64', BigInt64Array.from(chosen, h => BigInt(h.tokens[h.tokens.length - 1])), [B, 1]),
          encoder_hidden_states: standInFor(B, encWidth),
          use_cache_branch: new ort.Tensor('bool', [true], [1]),
          ...crossFor(B)
        };
        for (const name of selfPast) {
          const prevT = curSelf[name];
          const prevB = prevT.dims[0];
          const stride = prevT.data.length / prevB;
          const src = prevT.data;
          const dst = new Float32Array(B * stride);
          for (let b = 0; b < B; b++) {
            const ps = chosen[b].parentSlot;
            dst.set(src.subarray(ps * stride, (ps + 1) * stride), b * stride);
          }
          stepFeed[name] = new ort.Tensor('float32', dst, [B, prevT.dims[1], prevT.dims[2], prevT.dims[3]]);
        }
        const out = await decoder.run(stepFeed, stepFetches);
        for (const name of selfPast) curSelf[name].dispose?.();
        curSelf = Object.fromEntries(selfPast.map(name => [name, out[present(name)]]));
        const logData = out.logits.data;
        for (let b = 0; b < B; b++) chosen[b].row = bestTokens(logData, b * vocab, vocab, PRE_TOPK);
        out.logits.dispose?.();
        live = chosen;
      }
    } finally {
      for (const name of selfPast) curSelf[name]?.dispose?.();
      for (const c of crossByBatch.values()) for (const name of crossPast) c[name]?.dispose?.();
    }

    const pool = finished.length ? finished : live;
    let best = pool[0];
    for (let i = 1; i < pool.length; i++) if (pool[i].score > best.score) best = pool[i];
    return best.tokens;
  }

  // One piece of 16 kHz mono speech (from its start) to text. key: the piece it continues, so
  // the encoder can go on from there; prefix: tokens it already said, to go on from
  async function transcribe(audio, { prefix = [], key = null, beam: readBeam = beam } = {}) {
    const length = Math.ceil(audio.length / FRAME) * FRAME;
    if (!length) return { text: '', tokens: [], words: [] };
    let samples = audio;
    if (length !== audio.length || !(audio instanceof Float32Array)) {
      samples = new Float32Array(length);
      samples.set(audio);
    }
    const hidden = await encode(samples, key);
    const cap = Math.floor(TOKENS_BASE + TOKENS_PER_S * audio.length / SAMPLE_RATE);
    const written = prefix.slice(0, cap);
    if (written.length >= cap) {
      if (key == null || !stitch) hidden.dispose?.();
      return toResult(written, pieces);
    }
    let resultTokens;
    try {
      resultTokens = readBeam > 1
        ? await decodeBeam(hidden, written, cap, readBeam)
        : await decodeGreedy(hidden, written, cap);
    } finally {
      if (key == null || !stitch) hidden.dispose?.();
    }
    return toResult(resultTokens, pieces);
  }

  return { transcribe };
}
