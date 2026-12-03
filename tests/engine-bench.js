// Browser side of the engine test bench. Renders synthetic "stream" audio offline through the
// real LimitrEngine + worklets and returns measurements. Driven by tests/run-engine-tests.js.

(function () {
  'use strict';

  const FS = 48000;
  const { LimitrSettings, LimitrEngine } = window;

  // ---------- deterministic signal generation ----------
  function rng(seed) {
    let a = seed >>> 0;
    return () => {
      a = (a + 0x6D2B79F5) >>> 0;
      let t = a;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  function onePoleLowpass(data, cutoff) {
    const a = 1 - Math.exp(-2 * Math.PI * cutoff / FS);
    let y = 0;
    for (let i = 0; i < data.length; i++) { y += (data[i] - y) * a; data[i] = y; }
  }
  function onePoleHighpass(data, cutoff) {
    const a = 1 - Math.exp(-2 * Math.PI * cutoff / FS);
    let lp = 0;
    for (let i = 0; i < data.length; i++) { lp += (data[i] - lp) * a; data[i] -= lp; }
  }

  // Voiced + noisy syllables with pauses: crest factor and dynamics roughly like talking.
  function voice(seconds, seed, { pitch = 140, brightness = 3500, continuous = false } = {}) {
    const r = rng(seed);
    const n = Math.round(seconds * FS);
    const out = new Float32Array(n);
    let phase = 0;
    let i = 0;
    let syllables = 0;
    while (i < n) {
      const dur = Math.round((continuous ? 0.25 + r() * 0.35 : 0.12 + r() * 0.16) * FS);
      const f0 = pitch * (0.85 + r() * 0.3);
      for (let j = 0; j < dur && i < n; j++, i++) {
        const t = j / dur;
        const env = Math.min(1, j / (0.015 * FS)) * (continuous ? 1 : Math.pow(1 - t, 0.6));
        phase += f0 / FS;
        if (phase >= 1) phase -= 1;
        const saw = 2 * phase - 1;
        out[i] = env * (0.7 * saw + 0.3 * (r() * 2 - 1));
      }
      syllables++;
      const gap = continuous ? 0.02 : (syllables % 8 === 0 ? 0.3 + r() * 0.4 : 0.04 + r() * 0.1);
      i += Math.round(gap * FS);
    }
    onePoleHighpass(out, 120);
    onePoleLowpass(out, brightness);
    return out;
  }

  // A voice with the waveform of real speech: glottal pulses through two formants that change with
  // each syllable, so every period is a sharp peak that rings out (crest about 16 dB), where
  // voice() is a sawtooth (crest about 5 dB within a syllable). For what depends on the shape of
  // the waveform: clipping and its repair.
  function pulsedVoice(seconds, seed) {
    const r = rng(seed);
    const n = Math.round(seconds * FS);
    const out = new Float32Array(n);
    let phase = 0, i = 0, syllables = 0;
    let y1a = 0, y2a = 0, y1b = 0, y2b = 0;
    while (i < n) {
      const dur = Math.round((0.12 + r() * 0.16) * FS);
      const f0 = 110 * (0.85 + r() * 0.4);
      const fa = 450 + r() * 400, fb = 1000 + r() * 900;
      const ra = Math.exp(-Math.PI * 90 / FS), rb = Math.exp(-Math.PI * 110 / FS);
      const a1a = -2 * ra * Math.cos(2 * Math.PI * fa / FS), a2a = ra * ra;
      const a1b = -2 * rb * Math.cos(2 * Math.PI * fb / FS), a2b = rb * rb;
      const gap = Math.round((++syllables % 8 === 0 ? 0.3 + r() * 0.4 : 0.04 + r() * 0.1) * FS);
      for (let j = 0; j < dur + gap && i < n; j++, i++) {
        let x = 0;
        if (j < dur) {
          const env = Math.min(1, j / (0.015 * FS)) * Math.pow(1 - j / dur, 0.6);
          phase += f0 / FS;
          if (phase >= 1) { phase -= 1; x = env; }
          x += env * 0.004 * (r() * 2 - 1);
        }
        const ya = x - a1a * y1a - a2a * y2a; y2a = y1a; y1a = ya;
        const yb = x - a1b * y1b - a2b * y2b; y2b = y1b; y1b = yb;
        out[i] = ya + 0.6 * yb;
      }
    }
    return out;
  }

  function chime(seconds) {
    const n = Math.round(seconds * FS);
    const out = new Float32Array(n);
    const hit = Math.round(0.27 * FS);
    for (let i = 0; i < n; i++) {
      const k = i % hit;
      const env = Math.exp(-k / (0.08 * FS));
      const t = i / FS;
      out[i] = env * (Math.sin(2 * Math.PI * 880 * t) + 0.6 * Math.sin(2 * Math.PI * 1320 * t) +
        0.4 * Math.sin(2 * Math.PI * 1760 * t));
    }
    return out;
  }

  function burst(seconds, seed) {
    const r = rng(seed);
    const n = Math.round(seconds * FS);
    const out = new Float32Array(n);
    for (let i = 0; i < n; i++) out[i] = (r() * 2 - 1) * Math.exp(-i / (0.04 * FS));
    return out;
  }

  // ---------- K-weighted loudness ----------
  function kWeight(data) {
    let K = Math.tan(Math.PI * 1681.974450955533 / FS);
    let Q = 0.7071752369554196;
    const Vh = Math.pow(10, 3.999843853973347 / 20);
    const Vb = Math.pow(Vh, 0.4996667741545416);
    let a0 = 1 + K / Q + K * K;
    const s = [(Vh + Vb * K / Q + K * K) / a0, 2 * (K * K - Vh) / a0, (Vh - Vb * K / Q + K * K) / a0,
      2 * (K * K - 1) / a0, (1 - K / Q + K * K) / a0];
    K = Math.tan(Math.PI * 38.13547087602444 / FS);
    Q = 0.5003270373238773;
    a0 = 1 + K / Q + K * K;
    const h = [1, -2, 1, 2 * (K * K - 1) / a0, (1 - K / Q + K * K) / a0];
    const out = new Float64Array(data.length);
    let z1 = 0, z2 = 0, w1 = 0, w2 = 0;
    for (let i = 0; i < data.length; i++) {
      const x = data[i];
      const y = s[0] * x + z1;
      z1 = s[1] * x - s[3] * y + z2;
      z2 = s[2] * x - s[4] * y;
      const v = h[0] * y + w1;
      w1 = h[1] * y - h[3] * v + w2;
      w2 = h[2] * y - h[4] * v;
      out[i] = v;
    }
    return out;
  }

  // Momentary (400 ms) loudness every 100 ms, stereo-summed like BS.1770
  function momentary(left, right) {
    const kl = kWeight(left);
    const kr = kWeight(right);
    const win = Math.round(0.4 * FS);
    const hop = Math.round(0.1 * FS);
    const values = [];
    for (let start = 0; start + win <= kl.length; start += hop) {
      let sum = 0;
      for (let i = start; i < start + win; i++) sum += kl[i] * kl[i] + kr[i] * kr[i];
      values.push({ t: (start + win) / FS, lufs: -0.691 + 10 * Math.log10(sum / win + 1e-20) });
    }
    return values;
  }

  function integrated(data) {
    const k = kWeight(data);
    let sum = 0;
    for (let i = 0; i < k.length; i++) sum += k[i] * k[i];
    // Stereo with identical channels: +3 dB relative to one channel
    return -0.691 + 10 * Math.log10(2 * sum / k.length + 1e-20);
  }

  function scaleTo(data, lufs) {
    const gain = Math.pow(10, (lufs - integrated(data)) / 20);
    for (let i = 0; i < data.length; i++) data[i] *= gain;
    return data;
  }

  function mix(target, source, atSeconds) {
    const offset = Math.round(atSeconds * FS);
    for (let i = 0; i < source.length && offset + i < target.length; i++) target[offset + i] += source[i];
  }

  // Timeline: normal talking with a sudden yell, an alert chime and a hard transient
  const NORMAL_LUFS = -24;
  const EVENTS = {
    yell: { start: 20, end: 22, lufs: NORMAL_LUFS + 14 },
    alert: { start: 30, end: 30.8, lufs: NORMAL_LUFS + 16 },
    clap: { start: 36, end: 36.15, lufs: NORMAL_LUFS + 12 }
  };
  const SCENARIO_SECONDS = 40;

  function buildScenario() {
    const n = SCENARIO_SECONDS * FS;
    const program = new Float32Array(n);
    const talk = scaleTo(voice(SCENARIO_SECONDS, 7), NORMAL_LUFS);
    // Silence the talker during the yell so the yell isn't double-counted
    const ys = EVENTS.yell.start * FS;
    const ye = EVENTS.yell.end * FS;
    for (let i = ys; i < ye; i++) talk[i] = 0;
    mix(program, talk, 0);
    mix(program, scaleTo(voice(2, 99, { pitch: 300, brightness: 7000, continuous: true }), EVENTS.yell.lufs), EVENTS.yell.start);
    mix(program, scaleTo(chime(0.8), EVENTS.alert.lufs), EVENTS.alert.start);
    mix(program, scaleTo(burst(0.15, 5), EVENTS.clap.lufs), EVENTS.clap.start);
    return program;
  }

  // ---------- rendering through the real engine ----------
  // changes: [{ at: seconds, settings }] applied mid-render, like a listener moving a control;
  // resets: [seconds] where a new video starts (the render waits while the worklet takes it in).
  // Returns the rendered audio, every meter message the worklet sent and how long the rendering
  // itself took (renderMs, for tests/bench/engine-cpu-bench.js).
  async function renderThroughEngine(left, right, settings, { enabled = true, failWorklets = false, changes = [], resets = [] } = {}) {
    const ctx = new OfflineAudioContext(2, left.length, FS);
    const buffer = ctx.createBuffer(2, left.length, FS);
    buffer.copyToChannel(left, 0);
    buffer.copyToChannel(right, 1);
    const source = ctx.createBufferSource();
    source.buffer = buffer;

    const engine = new LimitrEngine(ctx, {
      loadModule: failWorklets
        ? () => Promise.reject(new Error('blocked by test'))
        : path => ctx.audioWorklet.addModule('../' + path),
      loadBinary: path => fetch('../' + path).then(r => r.arrayBuffer())
    });
    engine.update(settings, enabled);
    await engine.init();
    const meters = [];
    if (engine.dspNode) {
      engine.dspNode.port.addEventListener('message', e => { if (e.data && e.data.type === 'meters') meters.push(e.data); });
    }
    for (const change of changes) {
      ctx.suspend(change.at).then(() => {
        engine.update(change.settings, enabled);
        ctx.resume();
      });
    }
    for (const at of resets) {
      ctx.suspend(at).then(() => {
        engine.resetAnalysis();
        // An offline render only reads the worklet's messages while it waits
        setTimeout(() => ctx.resume(), 100);
      });
    }
    source.connect(engine.input);
    engine.output.connect(ctx.destination);
    source.start();
    const renderStart = performance.now();
    const rendered = await ctx.startRendering();
    const renderMs = performance.now() - renderStart;
    await new Promise(resolve => setTimeout(resolve, 50)); // let queued meter messages arrive
    return { left: rendered.getChannelData(0), right: rendered.getChannelData(1), status: engine.status, meters, renderMs };
  }

  const LATENCY_S = 0.025; // guard lookahead + limiter lookahead

  function peakIn(data, from, to) {
    let peak = 0;
    for (let i = Math.round(from * FS); i < Math.round(to * FS) && i < data.length; i++) peak = Math.max(peak, Math.abs(data[i]));
    return peak;
  }

  // How much louder the first 20 ms of an event come through than the rest of it (dB)
  function onsetLeakDb(input, output, start) {
    const gain = (a, b) => peakIn(output, a + LATENCY_S, b + LATENCY_S) / (peakIn(input, a, b) + 1e-12);
    return 20 * Math.log10(gain(start, start + 0.02) / gain(start + 0.1, start + 0.25));
  }

  function scaled(program, sourceDb) {
    const g = Math.pow(10, (sourceDb - NORMAL_LUFS) / 20);
    return program.map(v => v * g);
  }

  function median(values) {
    const sorted = [...values].sort((a, b) => a - b);
    return sorted.length ? sorted[Math.floor(sorted.length / 2)] : NaN;
  }

  // What Limitr cuts at a meter reading: the spike guard or a raised-voice cut, whichever is deeper
  function cutDb(m) {
    return Math.min(m.guardDb, m.shoutDb || 0);
  }

  // The talking level: the median of momentary loudness after the BS.1770-4 relative gate
  // (blocks more than 10 LU under the mean don't count), so pauses and a background bed between
  // phrases don't pull it down. The engine gates the same way for "normal" (and then takes the
  // upper quartile, where the talking usually sits).
  function talkingLevel(values) {
    const heard = values.filter(v => v > -70);
    if (!heard.length) return NaN;
    const mean = -0.691 + 10 * Math.log10(heard.reduce((s, v) => s + Math.pow(10, (v + 0.691) / 10), 0) / heard.length);
    return median(heard.filter(v => v > mean - 10));
  }

  // A game or music bed: dull, slowly swelling noise
  function bed(seconds, seed) {
    const r = rng(seed);
    const n = Math.round(seconds * FS);
    const out = new Float32Array(n);
    for (let i = 0; i < n; i++) out[i] = (r() * 2 - 1) * (0.7 + 0.3 * Math.sin(2 * Math.PI * i / (3.7 * FS)));
    onePoleLowpass(out, 1200);
    onePoleHighpass(out, 60);
    return out;
  }

  // Keep `data` only inside the [from, to] phrases (20 ms ramps at the edges)
  function phrased(data, phrases) {
    const out = new Float32Array(data.length);
    const ramp = Math.round(0.02 * FS);
    for (const [from, to] of phrases) {
      const a = Math.round(from * FS);
      const b = Math.min(data.length, Math.round(to * FS));
      for (let i = a; i < b; i++) {
        const edge = Math.min(1, (i - a) / ramp, (b - i) / ramp);
        out[i] = data[i] * edge;
      }
    }
    return out;
  }

  function peakDb(...channels) {
    let peak = 0;
    for (const ch of channels) for (let i = 0; i < ch.length; i++) peak = Math.max(peak, Math.abs(ch[i]));
    return 20 * Math.log10(peak + 1e-12);
  }

  function presetSettings(id, overrides = {}) {
    return LimitrSettings.normalize({ ...LimitrSettings.applyPreset({ volume: 0 }, id), ...overrides });
  }

  // options.sourceDb: how loud the stream's normal talking is (default -24 LUFS)
  async function scenario(id, overrides = {}, options = {}) {
    const program = scaled(buildScenario(), options.sourceDb ?? NORMAL_LUFS);
    const settings = presetSettings(id, overrides);
    const out = await renderThroughEngine(program, program, settings, options);
    const inM = momentary(program, program);
    const outM = momentary(out.left, out.right);

    const within = (m, a, b) => m.filter(v => v.t >= a && v.t <= b);
    const gainDiff = (a, b) => within(outM, a, b).map((v, i) => v.lufs - within(inM, a, b)[i].lufs);

    const normalWindow = [8, 19.5];
    const normalIn = talkingLevel(within(inM, ...normalWindow).map(v => v.lufs));
    const normalOut = talkingLevel(within(outM, ...normalWindow).map(v => v.lufs));
    const normalGain = median(gainDiff(...normalWindow));

    const eventReport = {};
    for (const [name, ev] of Object.entries(EVENTS)) {
      const inPeak = Math.max(...within(inM, ev.start + 0.1, ev.end + 0.4).map(v => v.lufs));
      const outPeak = Math.max(...within(outM, ev.start + 0.1, ev.end + 0.4).map(v => v.lufs));
      eventReport[name] = {
        inAboveNormal: +(inPeak - normalIn).toFixed(1),
        outAboveNormal: +(outPeak - normalOut).toFixed(1),
        tamedBy: +(inPeak - outPeak).toFixed(1)
      };
    }

    // Recovery: first window after the yell where gain is back within 1 dB of the normal gain
    const after = within(outM, EVENTS.yell.end + 0.4, 29).map((v, i) => ({
      t: v.t, diff: v.lufs - within(inM, EVENTS.yell.end + 0.4, 29)[i].lufs
    }));
    const recovered = after.find(v => Math.abs(v.diff - normalGain) < 1);

    // Share of plain talking where Limitr cuts more than 1 dB, and what the popup would say
    const talkMeters = out.meters.filter(m => m.time >= normalWindow[0] && m.time <= normalWindow[1]);
    const guardBusy = talkMeters.length ? talkMeters.filter(m => cutDb(m) < -1).length / talkMeters.length : 0;
    const last = out.meters[out.meters.length - 1] || {};

    return {
      preset: id,
      dsp: out.status.dsp,
      guardBusy: +guardBusy.toFixed(2),
      spikes: last.spikes,
      maxSpikeDb: last.maxSpikeDb,
      raisedVoices: last.raisedVoices,
      thresholdShown: out.meters.some(m => Number.isFinite(m.thresholdDb)),
      alertOnsetLeakDb: +onsetLeakDb(program, out.left, EVENTS.alert.start).toFixed(2),
      normalInLufs: +normalIn.toFixed(1),
      normalOutLufs: +normalOut.toFixed(1),
      normalGainDb: +normalGain.toFixed(2),
      events: eventReport,
      recoverySeconds: recovered ? +(recovered.t - EVENTS.yell.end).toFixed(1) : null,
      outputPeakDbfs: +peakDb(out.left, out.right).toFixed(2)
    };
  }

  // A stream that starts quiet (an intro, a pause, the end of an ad) and then plays normally:
  // the normal talking afterwards must not be treated as a loud stretch (it becomes normal after
  // 3 s; the guard's release then takes a few seconds more in Sleep, so measure from 10 s)
  async function quietStart(id, { introDb = -45, sourceDb = -14, seconds = 30 } = {}) {
    const program = new Float32Array(seconds * FS);
    mix(program, scaleTo(voice(2, 3), introDb), 0);
    mix(program, scaleTo(voice(seconds - 2, 7), sourceDb), 2);
    const out = await renderThroughEngine(program, program, presetSettings(id));
    const talk = out.meters.filter(m => m.time >= 10);
    const inM = momentary(program, program).filter(v => v.t >= 10);
    const outM = momentary(out.left, out.right).filter(v => v.t >= 10);
    return {
      guardBusy: +(talk.filter(m => cutDb(m) < -1).length / talk.length).toFixed(2),
      deepest: +Math.min(...talk.map(cutDb)).toFixed(1),
      normalGainDb: +(median(outM.map(v => v.lufs)) - median(inM.map(v => v.lufs))).toFixed(1)
    };
  }

  // A stream that opens on room noise (a muted mic, an empty scene) before anyone talks: the noise
  // is not a level to defend, so the voice must not be cut once Limitr has heard a second of it.
  // Returns how long Limitr cut the voice by more than 3 dB, and its deepest cut after the
  // voice's first 1.5 s.
  async function silentStart(id, { silenceSeconds = 10, roomDb = -62, sourceDb = -16, seconds = 30 } = {}) {
    const program = new Float32Array(seconds * FS);
    mix(program, scaleTo(bed(seconds, 5), roomDb), 0);
    mix(program, scaleTo(voice(seconds - silenceSeconds, 7), sourceDb), silenceSeconds);
    const out = await renderThroughEngine(program, program, presetSettings(id));
    const voiceMeters = out.meters.filter(m => m.time >= silenceSeconds);
    let cutFor = 0;
    for (const m of voiceMeters) if (cutDb(m) < -3) cutFor = m.time - silenceSeconds;
    return {
      cutForSeconds: +cutFor.toFixed(1),
      deepestAfter: +Math.min(0, ...voiceMeters.filter(m => m.time >= silenceSeconds + 1.5).map(cutDb)).toFixed(1)
    };
  }

  // A stream that opens loud: a clip or a video mastered near -14 LUFS, far over the level assumed
  // before anything is heard. The guard holds it until normal is learned, then hands it to the
  // evener. Returns how much louder than where it settles the talk comes out in the seconds after
  // that handover, and how far the threshold the trace shows ("Taming starts here") rises over
  // where it settles once normal is known.
  async function loudStart(id, { sourceDb = -14, seconds = 20 } = {}) {
    const program = scaleTo(voice(seconds, 7), sourceDb);
    const out = await renderThroughEngine(program, program, presetSettings(id));
    const outM = momentary(out.left, out.right);
    const within = (a, b) => talkingLevel(outM.filter(v => v.t >= a && v.t <= b).map(v => v.lufs));
    const limits = (a, b) => out.meters.filter(m => m.time >= a && m.time <= b).map(m => m.thresholdDb);
    return {
      handoverAbove: +(within(1.5, 4) - within(10, seconds)).toFixed(1),
      limitAbove: +(Math.max(...limits(1.5, seconds)) - median(limits(10, seconds))).toFixed(1)
    };
  }

  // A raised voice strained into the mic: higher, saturated, pushed into 1-4 kHz and thin on its
  // body, but still in syllables (it pulses like talk). Its 3 s strain reads 7-10 dB, like a real
  // yell's first seconds.
  function strainedVoice(seconds, seed) {
    const out = voice(seconds, seed, { pitch: 260, brightness: 6000 });
    let peak = 0;
    for (const v of out) peak = Math.max(peak, Math.abs(v));
    for (let i = 0; i < out.length; i++) out[i] = Math.tanh(4 * out[i] / peak);
    const presence = out.slice();
    onePoleHighpass(presence, 1000);
    onePoleLowpass(presence, 4000);
    for (let i = 0; i < out.length; i++) out[i] += 3 * presence[i];
    onePoleHighpass(out, 500);
    return out;
  }

  // How a stream's first seconds are believed. 'calm' opens on calm talk at `sourceDb` (a video
  // mastered loud); 'yell' on `yellSeconds` of a strained voice raised 10 dB over the talk that
  // follows (a clip that opens mid-yell); 'bright' on `brightSeconds` of a quiet, bright sound at
  // `brightDb` before the talk (a clink, a jingle's tail). Returns how far the talk comes out over
  // where it settles, from 1.5 to 4 s into it and from 4 to 8 s, and how far the loudest moment of
  // the yell's first 3 s comes out over that.
  async function opening(id, { kind = 'calm', sourceDb = -14, yellSeconds = 5, brightSeconds = 1.5, brightDb = -30, seconds = 40 } = {}) {
    const program = new Float32Array(seconds * FS);
    let talkFrom = 0;
    if (kind === 'yell') {
      talkFrom = yellSeconds;
      mix(program, scaleTo(strainedVoice(yellSeconds, 11), sourceDb + 10), 0);
    } else if (kind === 'bright') {
      talkFrom = brightSeconds;
      const clinks = voice(brightSeconds, 13, { pitch: 600, brightness: 12000 });
      onePoleHighpass(clinks, 1500);
      mix(program, scaleTo(clinks, brightDb), 0);
    }
    mix(program, scaleTo(voice(seconds - talkFrom, 7), sourceDb), talkFrom);
    const out = await renderThroughEngine(program, program, presetSettings(id));
    const outM = momentary(out.left, out.right);
    const at = (a, b) => outM.filter(v => v.t >= a && v.t <= b).map(v => v.lufs);
    const settled = talkingLevel(at(seconds - 10, seconds));
    return {
      talkAbove: +(talkingLevel(at(talkFrom + 1.5, talkFrom + 4)) - settled).toFixed(1),
      laterAbove: +(talkingLevel(at(talkFrom + 4, talkFrom + 8)) - settled).toFixed(1),
      yellAbove: kind === 'yell' ? +(Math.max(...at(0.4, 3)) - settled).toFixed(1) : undefined
    };
  }

  // A quieter video, then a louder one (an ad after a documentary): the new video resets what
  // normal was, in a short gap between them. Returns how far the louder video's first 3 s come out
  // over the quieter one's talk, and whether the reset landed in the gap.
  async function louderAfter(id, { firstDb = -24, firstSeconds = 60, gapSeconds = 1, secondDb = -14, seconds = 20 } = {}) {
    const total = firstSeconds + gapSeconds + seconds;
    const program = new Float32Array(total * FS);
    mix(program, scaleTo(voice(firstSeconds, 7), firstDb), 0);
    const from = firstSeconds + gapSeconds;
    mix(program, scaleTo(voice(seconds, 21), secondDb), from);
    const out = await renderThroughEngine(program, program, presetSettings(id), { resets: [firstSeconds + 0.1] });
    const outM = momentary(out.left, out.right);
    const at = (a, b) => outM.filter(v => v.t >= a && v.t <= b).map(v => v.lufs);
    const before = talkingLevel(at(firstSeconds - 20, firstSeconds));
    return {
      secondAbove: +(talkingLevel(at(from + 0.4, from + 3)) - before).toFixed(1),
      resetInGap: out.meters.some(m => m.time > firstSeconds + 0.1 && m.time < from && !m.spikes && m.baselineDb === -23)
    };
  }

  // A new video's first moments, before its first 100 ms are measured, are tamed from where the
  // preset starts, like what follows (the engine used to defend -23 LUFS there whatever the
  // preset: 10 dB over Sleep's start). Silence after a reset sets the start too, so this shows
  // when the sound comes at once: the engine's first video, or the next one after a paused tab's
  // audio was suspended. With `firstDb`, a quieter video plays first and the new one resets what
  // normal was as its sound arrives, so the carry starts it lower. Returns how far the loudest
  // 50 ms of its first 120 ms come out over the loudest 50 ms of what follows until its normal is
  // known (0.15-0.9 s), where everything over the starting threshold is held at it.
  async function firstMoments(id, { sourceDb = -14, firstDb = null, firstSeconds = 60, gapSeconds = 1, seconds = 3 } = {}) {
    const from = firstDb === null ? 0 : firstSeconds + gapSeconds;
    const program = new Float32Array(Math.round((from + seconds) * FS));
    if (firstDb !== null) mix(program, scaleTo(voice(firstSeconds, 7), firstDb), 0);
    mix(program, scaleTo(voice(seconds, 21), sourceDb), from);
    const out = await renderThroughEngine(program, program, presetSettings(id), { resets: firstDb === null ? [] : [from] });
    const kl = kWeight(out.left);
    const kr = kWeight(out.right);
    const win = Math.round(0.05 * FS);
    const loudest = (a, b) => {
      let best = 0;
      for (let s = Math.round((from + a + LATENCY_S) * FS); s + win <= Math.round((from + b + LATENCY_S) * FS); s += Math.round(0.005 * FS)) {
        let sum = 0;
        for (let i = s; i < s + win; i++) sum += kl[i] * kl[i] + kr[i] * kr[i];
        best = Math.max(best, sum / win);
      }
      return -0.691 + 10 * Math.log10(best + 1e-20);
    };
    return { firstOver: +(loudest(0, 0.12) - loudest(0.15, 0.9)).toFixed(1) };
  }

  // Most streams open on the broadcaster setting up: minutes of room audio (a fan, the keyboard,
  // quiet music) loud enough to be learned as the stream's level, then the voice. The voice must
  // not be held down as a loud stretch for the preset's memory. Returns how long Limitr cut it
  // by more than 3 dB, its deepest cut from 1.5 to 5 s into the voice, and its share of time
  // cutting >1 dB once that is over.
  async function longSetup(id, { setupSeconds = 150, roomDb = -42, sourceDb = -16, talkSeconds = 40 } = {}) {
    const seconds = setupSeconds + talkSeconds;
    const program = new Float32Array(seconds * FS);
    mix(program, scaleTo(bed(seconds, 5), roomDb), 0);
    mix(program, scaleTo(voice(talkSeconds, 7), sourceDb), setupSeconds);
    const out = await renderThroughEngine(program, program, presetSettings(id));
    const voiceMeters = out.meters.filter(m => m.time >= setupSeconds);
    let cutFor = 0;
    for (const m of voiceMeters) if (cutDb(m) < -3) cutFor = m.time - setupSeconds;
    const after = voiceMeters.filter(m => m.time >= setupSeconds + cutFor + 5);
    const early = voiceMeters.filter(m => m.time >= setupSeconds + 1.5 && m.time <= setupSeconds + 5);
    return {
      cutForSeconds: +cutFor.toFixed(1),
      deepestAfter: +Math.min(0, ...early.map(cutDb)).toFixed(1),
      guardBusyAfter: after.length ? +(after.filter(m => cutDb(m) < -1).length / after.length).toFixed(2) : 0
    };
  }

  // What real streams look like: a streamer talking in phrases over a quieter game bed that
  // fills the pauses (on a recorded stream, the bed filled 43% of the time, 27 dB under the
  // voice). The talking must pass as if the bed weren't there. Returns the guard's share of
  // time cutting >1 dB during the phrases (after the first 25 s), its deepest cut, and how much
  // the talking level moved.
  async function talkWithBed(id, { sourceDb = -24, bedUnderDb = 22, talkShare = 0.45, seconds = 120 } = {}) {
    const r = rng(21);
    const phrases = [];
    for (let t = 0; t < seconds;) {
      const on = 1.5 + r() * 3.5;
      phrases.push([t, t + on]);
      t += on + on * (1 - talkShare) / talkShare * (0.5 + r());
    }
    const program = new Float32Array(seconds * FS);
    mix(program, scaleTo(bed(seconds, 11), sourceDb - bedUnderDb), 0);
    mix(program, phrased(scaleTo(voice(seconds, 7), sourceDb), phrases), 0);
    const out = await renderThroughEngine(program, program, presetSettings(id));
    const inPhrase = t => phrases.some(([a, b]) => t >= a + 0.4 && t <= b);
    const talk = out.meters.filter(m => m.time >= 25 && inPhrase(m.time));
    const inM = momentary(program, program).filter(v => v.t >= 25 && inPhrase(v.t));
    const outM = momentary(out.left, out.right).filter(v => v.t >= 25 && inPhrase(v.t));
    return {
      guardBusy: +(talk.filter(m => cutDb(m) < -1).length / talk.length).toFixed(2),
      deepest: +Math.min(...talk.map(cutDb)).toFixed(1),
      talkGainDb: +(talkingLevel(outM.map(v => v.lufs)) - talkingLevel(inM.map(v => v.lufs))).toFixed(1)
    };
  }

  // A long quiet intro (a "starting soon" screen with soft music), then the voice: normal must
  // not defend the intro for the preset's whole memory. Returns how long the voice was cut by
  // more than 3 dB after it started, the deepest cut from 1.5 to 5 s into it, and the share of
  // time cutting once that is over.
  // With `pauseSeconds`, the voice comes in 4 s phrases with pauses that long, the music still
  // playing under them.
  async function longQuietIntro(id, { introSeconds = 40, introDb = -45, sourceDb = -14, seconds = 100, pauseSeconds = 0 } = {}) {
    const program = new Float32Array(seconds * FS);
    mix(program, scaleTo(bed(seconds, 11), introDb), 0);
    let talk = scaleTo(voice(seconds - introSeconds, 7), sourceDb);
    if (pauseSeconds) {
      const phrases = [];
      for (let t = 0; t < seconds - introSeconds; t += 4 + pauseSeconds) phrases.push([t, t + 4]);
      talk = phrased(talk, phrases);
    }
    mix(program, talk, introSeconds);
    const out = await renderThroughEngine(program, program, presetSettings(id));
    const voiceMeters = out.meters.filter(m => m.time >= introSeconds + 1);
    let lastDeep = null;
    for (const m of voiceMeters) if (cutDb(m) < -3) lastDeep = m.time;
    const cutFor = lastDeep === null ? 0 : lastDeep - introSeconds;
    const after = voiceMeters.filter(m => m.time >= introSeconds + cutFor + 5);
    const early = voiceMeters.filter(m => m.time >= introSeconds + 1.5 && m.time <= introSeconds + 5);
    return {
      cutForSeconds: +cutFor.toFixed(1),
      deepestAfter: +Math.min(0, ...early.map(cutDb)).toFixed(1),
      guardBusyAfter: after.length ? +(after.filter(m => cutDb(m) < -1).length / after.length).toFixed(2) : 0
    };
  }

  // A recorded stream (served by the test runner): the guard's share of time cutting >1 dB after
  // the first `skip` seconds, the talking level in and out, and the loudest moments measured
  // against the talking level of the 20 s around them, in and out. A short clip can be looped so
  // the engine is settled when the measured pass starts. With `yells` and `calm` (time ranges in
  // the recording, measured in the last pass), also how far the yells sit above the calm talk,
  // in and out, and the calm talk's level.
  async function recording(id, url, { skip = 10, loops = 1, yells = null, calm = null } = {}) {
    if (!window.recordings) window.recordings = {};
    if (!window.recordings[url]) {
      const decoded = await new OfflineAudioContext(2, FS, FS).decodeAudioData(await (await fetch(url)).arrayBuffer());
      window.recordings[url] = [decoded.getChannelData(0), decoded.numberOfChannels > 1 ? decoded.getChannelData(1) : decoded.getChannelData(0)];
    }
    const [l, r] = window.recordings[url];
    const left = new Float32Array(l.length * loops);
    const right = new Float32Array(l.length * loops);
    for (let k = 0; k < loops; k++) {
      left.set(l, k * l.length);
      right.set(r, k * l.length);
    }
    const from = (loops - 1) * l.length / FS + skip;
    const out = await renderThroughEngine(left, right, presetSettings(id));
    const meters = out.meters.filter(m => m.time > from);
    const inM = momentary(left, right);
    const outM = momentary(out.left, out.right);
    const after = m => m.filter(v => v.t > from).map(v => v.lufs);
    const local = (m, t) => talkingLevel(m.filter(v => v.t > from && Math.abs(v.t - t) < 10).map(v => v.lufs));
    // The loudest moments, at least 3 s apart
    const order = inM.map((v, i) => i).filter(i => inM[i].t > from).sort((a, b) => inM[b].lufs - inM[a].lufs);
    const picked = [];
    for (const i of order) {
      if (picked.every(j => Math.abs(inM[j].t - inM[i].t) > 3)) picked.push(i);
      if (picked.length === 6) break;
    }
    const offset = (loops - 1) * l.length / FS;
    const level = (m, ranges) => {
      const v = m.filter(x => ranges.some(([a, b]) => x.t >= offset + a + 0.4 && x.t <= offset + b)).map(x => Math.pow(10, x.lufs / 10));
      return 10 * Math.log10(v.reduce((s, x) => s + x, 0) / v.length);
    };
    const yelling = yells && calm ? {
      yellsOverCalmIn: +(level(inM, yells) - level(inM, calm)).toFixed(1),
      yellsOverCalmOut: +(level(outM, yells) - level(outM, calm)).toFixed(1),
      calmIn: +level(inM, calm).toFixed(1),
      calmOut: +level(outM, calm).toFixed(1)
    } : {};
    return {
      ...yelling,
      guardBusy: +(meters.filter(m => cutDb(m) < -1).length / meters.length).toFixed(3),
      talkingIn: +talkingLevel(after(inM)).toFixed(1),
      talkingOut: +talkingLevel(after(outM)).toFixed(1),
      loudest: picked.map(i => ({
        t: +inM[i].t.toFixed(0),
        inAbove: +(inM[i].lufs - local(inM, inM[i].t)).toFixed(1),
        outAbove: +(outM[i].lufs - local(outM, inM[i].t)).toFixed(1)
      }))
    };
  }

  // A long loud stretch (+11 dB yelling for `seconds`) inside normal talking, after 25 s of it
  // (the stream's first 20 s aren't defended): how far above normal does it come out 8 and 15 s in?
  async function sustained(id, { sourceDb = NORMAL_LUFS, seconds = 20, overrides = {} } = {}) {
    const from = 25;
    const total = from + seconds + 10;
    const program = new Float32Array(total * FS);
    const talk = scaleTo(voice(total, 7), NORMAL_LUFS);
    for (let i = from * FS; i < (from + seconds) * FS; i++) talk[i] = 0;
    mix(program, talk, 0);
    mix(program, scaleTo(voice(seconds, 99, { pitch: 300, brightness: 7000, continuous: true }), NORMAL_LUFS + 11), from);
    const input = scaled(program, sourceDb);
    const out = await renderThroughEngine(input, input, presetSettings(id, overrides));
    const inM = momentary(input, input);
    const outM = momentary(out.left, out.right);
    const within = (m, a, b) => m.filter(v => v.t >= a && v.t <= b).map(v => v.lufs);
    const normalOut = talkingLevel(within(outM, 5, from - 0.5));
    const normalIn = talkingLevel(within(inM, 5, from - 0.5));
    const above = at => median(within(outM, from + at - 0.5, from + at + 0.5)) - normalOut;
    return {
      inAbove: +(median(within(inM, from + 5, from + 10)) - normalIn).toFixed(1),
      at8: +above(8).toFixed(1),
      at15: +above(15).toFixed(1)
    };
  }

  // Loudness range (EBU Tech 3342): the spread, 10th to 95th percentile, of 3 s short-term
  // loudness every 100 ms, gated at -70 LUFS and 20 LU under the gated mean. A calm dubbed
  // documentary measures about 5 LU; streams 10 to 20.
  function loudnessRange(left, right) {
    const kl = kWeight(left), kr = kWeight(right);
    const hop = FS / 10;
    const n = Math.floor(kl.length / hop);
    const sub = new Float64Array(n);
    for (let b = 0; b < n; b++) {
      let e = 0;
      for (let i = b * hop; i < (b + 1) * hop; i++) e += kl[i] * kl[i] + kr[i] * kr[i];
      sub[b] = e / hop;
    }
    const st = [];
    for (let b = 29, sum = sub.slice(0, 29).reduce((s, v) => s + v, 0); b < n; b++) {
      sum += sub[b];
      st.push(sum / 30);
      sum -= sub[b - 29];
    }
    const heard = st.filter(p => -0.691 + 10 * Math.log10(p + 1e-20) > -70);
    if (!heard.length) return NaN;
    const gate = -0.691 + 10 * Math.log10(heard.reduce((s, p) => s + p, 0) / heard.length) - 20;
    const kept = heard.map(p => -0.691 + 10 * Math.log10(p)).filter(v => v > gate).sort((a, b) => a - b);
    const at = q => kept[Math.min(kept.length - 1, Math.floor(kept.length * q))];
    return at(0.95) - at(0.1);
  }

  // Spectral balance every 100 ms over 400 ms: the edge of the sound (2-8 kHz) against its body
  // (150-600 Hz), in dB. A yell or a shrill sound tips it up; a clean voice sits about -10. Also
  // the edge's own level (dB of mean square), for sound with almost no body to measure against.
  function balance(left, right) {
    const biquad = (x, [b0, b1, b2, a1, a2]) => {
      const y = new Float32Array(x.length);
      let z1 = 0, z2 = 0;
      for (let i = 0; i < x.length; i++) { const v = b0 * x[i] + z1; z1 = b1 * x[i] - a1 * v + z2; z2 = b2 * x[i] - a2 * v; y[i] = v; }
      return y;
    };
    const w = f => 2 * Math.PI * f / FS;
    const bp = (() => { const al = Math.sin(w(300)) / 1.4, a0 = 1 + al; return [al / a0, 0, -al / a0, -2 * Math.cos(w(300)) / a0, (1 - al) / a0]; })();
    const hp = (() => { const c = Math.cos(w(2000)), al = Math.sin(w(2000)) / Math.SQRT2, a0 = 1 + al; return [(1 + c) / 2 / a0, -(1 + c) / a0, (1 + c) / 2 / a0, -2 * c / a0, (1 - al) / a0]; })();
    const lowpassAt = f => { const c = Math.cos(w(f)), al = Math.sin(w(f)) / Math.SQRT2, a0 = 1 + al; return [(1 - c) / 2 / a0, (1 - c) / a0, (1 - c) / 2 / a0, -2 * c / a0, (1 - al) / a0]; };
    const highpassAt = f => { const c = Math.cos(w(f)), al = Math.sin(w(f)) / Math.SQRT2, a0 = 1 + al; return [(1 + c) / 2 / a0, -(1 + c) / a0, (1 + c) / 2 / a0, -2 * c / a0, (1 - al) / a0]; };
    const lp = lowpassAt(8000);
    const mono = new Float32Array(left.length);
    for (let i = 0; i < mono.length; i++) mono[i] = (left[i] + right[i]) / 2;
    const lo = biquad(mono, bp), hi = biquad(biquad(mono, hp), lp);
    // The presence band, 1-4 kHz: where a strained voice puts its extra energy
    const mid = biquad(biquad(mono, highpassAt(1000)), lowpassAt(4000));
    const hop = FS / 10, n = Math.floor(mono.length / hop), elo = new Float64Array(n), ehi = new Float64Array(n), emid = new Float64Array(n);
    for (let b = 0; b < n; b++) for (let i = b * hop; i < (b + 1) * hop; i++) { elo[b] += lo[i] * lo[i]; ehi[b] += hi[i] * hi[i]; emid[b] += mid[i] * mid[i]; }
    const out = [];
    for (let b = 3; b < n; b++) {
      const sum = a => a[b] + a[b - 1] + a[b - 2] + a[b - 3];
      out.push({
        t: (b + 1) / 10,
        tilt: 10 * Math.log10((sum(ehi) + 1e-20) / (sum(elo) + 1e-20)),
        edge: 10 * Math.log10(sum(ehi) / (4 * hop) + 1e-20),
        presence: 10 * Math.log10(sum(emid) / (4 * hop) + 1e-20)
      });
    }
    return out;
  }

  // One band's level in a signal between two times (dB of mean square), through fourth-order edges
  function bandLevel(data, lowHz, highHz, from, to) {
    const w = f => 2 * Math.PI * f / FS;
    const hp = f => { const c = Math.cos(w(f)), al = Math.sin(w(f)) / Math.SQRT2, a0 = 1 + al; return [(1 + c) / 2 / a0, -(1 + c) / a0, (1 + c) / 2 / a0, -2 * c / a0, (1 - al) / a0]; };
    const lp = f => { const c = Math.cos(w(f)), al = Math.sin(w(f)) / Math.SQRT2, a0 = 1 + al; return [(1 - c) / 2 / a0, (1 - c) / a0, (1 - c) / 2 / a0, -2 * c / a0, (1 - al) / a0]; };
    let x = data;
    for (const [b0, b1, b2, a1, a2] of [hp(lowHz), hp(lowHz), lp(highHz), lp(highHz)]) {
      const y = new Float32Array(x.length);
      let z1 = 0, z2 = 0;
      for (let i = 0; i < x.length; i++) { const v = b0 * x[i] + z1; z1 = b1 * x[i] - a1 * v + z2; z2 = b2 * x[i] - a2 * v; y[i] = v; }
      x = y;
    }
    const i0 = Math.round(from * FS), i1 = Math.min(x.length, Math.round(to * FS));
    let sum = 0;
    for (let i = i0; i < i1; i++) sum += x[i] * x[i];
    return 10 * Math.log10(sum / Math.max(1, i1 - i0) + 1e-20);
  }

  // A labelled recording from the dataset (tools/eval-dataset.js): the talking level outside the
  // loud parts, in and out; the guard's share of that time cutting >1 dB; and each loud part's
  // loudest 400 ms over the talking level, in and out. After the first `skip` seconds.
  async function datasetFile(id, url, { loud = [], harsh = [], skip = 10 } = {}) {
    const decoded = await new OfflineAudioContext(2, FS, FS).decodeAudioData(await (await fetch(url)).arrayBuffer());
    const left = decoded.getChannelData(0);
    const right = decoded.numberOfChannels > 1 ? decoded.getChannelData(1) : left;
    const out = await renderThroughEngine(left, right, presetSettings(id));
    const inM = momentary(left, right);
    const outM = momentary(out.left, out.right);
    // A loud part's own blocks, and a second either side (onsets and the guard's release)
    const nearLoud = t => loud.some(([a, b]) => t >= a - 1 && t <= b + 1.4);
    const normal = m => m.filter(v => v.t >= skip && !nearLoud(v.t)).map(v => v.lufs);
    const talkIn = talkingLevel(normal(inM));
    const talkOut = talkingLevel(normal(outM));
    // The talk well away from every loud part (5 s), where nothing loud should be cutting it
    const far = m => m.filter(v => v.t >= skip && !loud.some(([a, b]) => v.t >= a - 5 && v.t <= b + 5.4)).map(v => v.lufs);
    const farIn = far(inM), farOut = far(outM);
    const worst3 = m => {
      const v = m.filter(x => x.t >= skip).map(x => Math.pow(10, x.lufs / 10));
      let best = 0, sum = 0;
      for (let i = 0; i < v.length; i++) {
        sum += v[i];
        if (i >= 30) sum -= v[i - 30];
        if (i >= 29) best = Math.max(best, sum / 30);
      }
      return 10 * Math.log10(best);
    };
    const p99 = m => { const v = m.filter(x => x.t >= skip).map(x => x.lufs).sort((a, b) => a - b); return v[Math.floor(0.99 * (v.length - 1))]; };
    // What the cuts took off (the guard, a raised-voice cut, the limiter; not the comfortable
    // level, which moves everything alike), averaged as power over what came in, so pauses count
    // for little
    const cutOver = list => {
      let w = 0, g = 0;
      for (const m of list) {
        const p = Math.pow(10, m.inDb / 10);
        w += p;
        g += p * Math.pow(10, (cutDb(m) + (m.limiterDb || 0)) / 10);
      }
      return w > 0 ? +(-10 * Math.log10(g / w)).toFixed(2) : null;
    };
    const awayFromLoud = out.meters.filter(m => m.time >= skip && !loud.some(([a, b]) => m.time >= a - 5 && m.time <= b + 5.4));
    const meters = out.meters.filter(m => m.time >= skip && !nearLoud(m.time));
    const from = Math.round(skip * FS);
    // Harshness: each harsh part's balance over the usual balance of the talk (talk-level blocks
    // away from every marked part), in and out; and how much the talk's own balance moved
    const balIn = balance(left, right), balOut = balance(out.left, out.right);
    const nearMarked = t => nearLoud(t) || harsh.some(([a, b]) => t >= a - 1 && t <= b + 1.4);
    const usual = (bal, m, talk) => median(bal.filter((v, k) => v.t >= skip && !nearMarked(v.t) && m[k] && Math.abs(m[k].lufs - talk) <= 6).map(v => v.tilt));
    const usualIn = usual(balIn, inM, talkIn), usualOut = usual(balOut, outM, talkOut);
    // The talk's own 1-4 kHz level, as loud parts' presence is measured against it
    const talkPresence = (bal, m, talk) => median(bal.filter((v, k) => v.t >= skip && !nearMarked(v.t) && m[k] && Math.abs(m[k].lufs - talk) <= 6).map(v => v.presence));
    const presenceIn = talkPresence(balIn, inM, talkIn), presenceOut = talkPresence(balOut, outM, talkOut);
    const over = (bal, [a, b], u) => { const v = bal.filter(x => x.t >= a + 0.4 && x.t <= b + 0.4).map(x => x.tilt); return v.length ? v.reduce((s, x) => s + x, 0) / v.length - u : NaN; };
    return {
      talkIn: +talkIn.toFixed(1),
      talkOut: +talkOut.toFixed(1),
      // The yardstick of a calm documentary: how far anything rises over the talk. The loudest 3 s
      // (from the momentary blocks' power) and the momentary 99th percentile, everywhere after skip
      worst3In: +(worst3(inM) - talkIn).toFixed(1),
      worst3Out: +(worst3(outM) - talkOut).toFixed(1),
      p99In: +(p99(inM) - talkIn).toFixed(1),
      p99Out: +(p99(outM) - talkOut).toFixed(1),
      talkCut: cutOver(meters),
      farCut: awayFromLoud.length >= 50 ? cutOver(awayFromLoud) : null,
      // Out minus in, so presets compare: how much the evener and every cut took off that talk
      farGain: farIn.length >= 20 ? +(talkingLevel(farOut) - talkingLevel(farIn)).toFixed(1) : null,
      dsp: out.status.dsp,
      talkDuller: +(usualOut - usualIn).toFixed(1),
      harsh: harsh.map(r => ({ at: r[0], inAbove: +over(balIn, r, usualIn).toFixed(1), outAbove: +over(balOut, r, usualOut).toFixed(1) }))
        .filter(h => Number.isFinite(h.inAbove)),
      rangeIn: +loudnessRange(left.subarray(from), right.subarray(from)).toFixed(1),
      rangeOut: +loudnessRange(out.left.subarray(from), out.right.subarray(from)).toFixed(1),
      // Any cut on the talk counts: the guard's, and a raised voice's
      guardBusy: meters.length ? +(meters.filter(m => cutDb(m) < -1).length / meters.length).toFixed(3) : 0,
      // Each loud part at its loudest moment, and on the whole (its mean power: a raised voice can
      // go on for long, and its every second counts)
      loud: loud.map(([a, b]) => {
        let k = -1;
        inM.forEach((v, i) => { if (v.t >= a + 0.4 && v.t <= b + 0.4 && (k < 0 || v.lufs > inM[k].lufs)) k = i; });
        const whole = (m, key = 'lufs') => {
          const v = m.filter(x => x.t >= a + 0.4 && x.t <= b + 0.4).map(x => Math.pow(10, x[key] / 10));
          return 10 * Math.log10(v.reduce((s, x) => s + x, 0) / v.length);
        };
        // Its first 2 s (a burst's onset is what wakes a sleeper), and its 1-4 kHz on the whole
        const first = m => Math.max(...m.filter(x => x.t >= a + 0.4 && x.t <= Math.min(b, a + 2) + 0.4).map(x => x.lufs));
        return k < 0 ? null : {
          at: a, inAbove: +(inM[k].lufs - talkIn).toFixed(1), outAbove: +(outM[k].lufs - talkOut).toFixed(1),
          inWhole: +(whole(inM) - talkIn).toFixed(1), outWhole: +(whole(outM) - talkOut).toFixed(1),
          inFirst: +(first(inM) - talkIn).toFixed(1), outFirst: +(first(outM) - talkOut).toFixed(1),
          inPresence: +(whole(balIn, 'presence') - presenceIn).toFixed(1), outPresence: +(whole(balOut, 'presence') - presenceOut).toFixed(1)
        };
      }).filter(Boolean)
    };
  }

  // A streamer who turns the mic (or the music) up on purpose, over a few seconds, and keeps it
  // there for 20 s after 40 s of talking: a slow rise must not walk normal up with it. Returns how
  // far above normal talking the boom comes out 8 and 15 s after it is fully up.
  async function boom(id, { boomDb = 9, rampSeconds = 5, seconds = 20, sourceDb = NORMAL_LUFS, talkSeconds = 40 } = {}) {
    const from = talkSeconds;
    const total = from + rampSeconds + seconds + 10;
    const talk = scaleTo(voice(total, 7), NORMAL_LUFS);
    for (let i = from * FS; i < total * FS; i++) {
      const t = i / FS - from;
      const up = t < rampSeconds ? t / rampSeconds : t < rampSeconds + seconds ? 1 : 0;
      talk[i] *= Math.pow(10, boomDb * up / 20);
    }
    const input = scaled(talk, sourceDb);
    const out = await renderThroughEngine(input, input, presetSettings(id));
    const inM = momentary(input, input);
    const outM = momentary(out.left, out.right);
    const within = (m, a, b) => m.filter(v => v.t >= a && v.t <= b).map(v => v.lufs);
    const normalIn = talkingLevel(within(inM, 25, from));
    const normalOut = talkingLevel(within(outM, 25, from));
    const up = from + rampSeconds;
    const above = (m, normal, at) => talkingLevel(within(m, up + at - 2, up + at + 2)) - normal;
    return {
      inAbove: +above(inM, normalIn, 10).toFixed(1),
      at8: +above(outM, normalOut, 8).toFixed(1),
      at15: +above(outM, normalOut, 15).toFixed(1)
    };
  }

  // A fit of raised voice after 40 s of talk: a few dB up for 12 s, too little to count as a jump
  // from normal, and then the same talk again. Normal must not walk up with it: the guard holds it,
  // and the talk after it comes out as loud as before. Returns how far normal rose, how far over
  // the talk before it the raised voice and the talk after it come out.
  async function raisedVoice(id, { raiseDb = 3, talkSeconds = 40, seconds = 12, afterSeconds = 15, sourceDb = NORMAL_LUFS } = {}) {
    const from = talkSeconds, to = talkSeconds + seconds;
    const total = to + afterSeconds;
    const talk = scaleTo(voice(total, 7), NORMAL_LUFS);
    const up = Math.pow(10, raiseDb / 20);
    for (let i = from * FS; i < to * FS; i++) talk[i] *= up;
    const input = scaled(talk, sourceDb);
    const out = await renderThroughEngine(input, input, presetSettings(id));
    const outM = momentary(out.left, out.right);
    const within = (a, b) => talkingLevel(outM.filter(v => v.t >= a && v.t <= b).map(v => v.lufs));
    const normals = out.meters.filter(m => m.time >= from - 5).map(m => m.baselineDb);
    const before = within(from - 15, from);
    return {
      normalRise: +(Math.max(...normals) - normals[0]).toFixed(1),
      raisedAbove: +(within(from + 2, to) - before).toFixed(1),
      afterAbove: +(within(to + 3, total) - before).toFixed(1)
    };
  }

  // A dense stretch in place of the talk, a few dB louder on the whole but hardly on its peaks:
  // 'strained' is a raised, strained voice into a mic whose chain clamps it (higher, continuous,
  // saturated, pushed into the 1-4 kHz the ear is most sensitive to); 'ad' is an ad break or a
  // song, as dense but in a normal tone. Returns how far over the talk before it the stretch comes
  // out on the whole (mean power) and at its loudest, in and out, and the talk after it; and what
  // the raised voice cut and the popup counted.
  async function denseStretch(id, { kind = 'strained', overDb = 3, talkSeconds = 40, seconds = 12, afterSeconds = 15, sourceDb = NORMAL_LUFS } = {}) {
    const from = talkSeconds, to = talkSeconds + seconds;
    const total = to + afterSeconds;
    const talk = scaleTo(voice(total, 7), NORMAL_LUFS);
    let stretch;
    if (kind === 'strained') {
      stretch = voice(seconds, 11, { pitch: 210, brightness: 6000, continuous: true });
      let peak = 0;
      for (const v of stretch) peak = Math.max(peak, Math.abs(v));
      for (let i = 0; i < stretch.length; i++) stretch[i] = Math.tanh(4 * stretch[i] / peak);
      const presence = stretch.slice();
      onePoleHighpass(presence, 1000);
      onePoleLowpass(presence, 4000);
      for (let i = 0; i < stretch.length; i++) stretch[i] += presence[i];
    } else {
      stretch = voice(seconds, 11, { continuous: true });
      mix(stretch, scaleTo(bed(seconds, 13), integrated(stretch) - 6), 0);
    }
    scaleTo(stretch, integrated(talk.subarray(0, from * FS)) + overDb);
    talk.set(stretch, from * FS);
    const input = scaled(talk, sourceDb);
    const out = await renderThroughEngine(input, input, presetSettings(id));
    const inM = momentary(input, input);
    const outM = momentary(out.left, out.right);
    const at = (m, a, b) => m.filter(v => v.t >= a && v.t <= b).map(v => v.lufs);
    const whole = v => 10 * Math.log10(v.reduce((s, x) => s + Math.pow(10, x / 10), 0) / v.length);
    const report = m => {
      const before = talkingLevel(at(m, from - 15, from));
      return {
        whole: +(whole(at(m, from + 0.4, to + 0.4)) - before).toFixed(1),
        loudest: +(Math.max(...at(m, from + 0.4, to + 0.4)) - before).toFixed(1),
        after: +(talkingLevel(at(m, to + 3, total)) - before).toFixed(1)
      };
    };
    const last = out.meters[out.meters.length - 1] || {};
    return {
      in: report(inM),
      out: report(outM),
      deepestRaisedDb: +(-Math.min(0, ...out.meters.map(m => m.shoutDb || 0))).toFixed(1),
      spikes: last.spikes,
      raisedVoices: last.raisedVoices,
      maxRaisedDb: last.maxRaisedDb === undefined ? undefined : +last.maxRaisedDb.toFixed(1)
    };
  }

  // Talk with harsh moments in place of it, as loud as the talk: a crowd or a cymbal-heavy song
  // (hits of noise above 3 kHz). Returns each harsh part's balance (edge over body, as in
  // balance()) in and out and its edge level out; the talk's usual balance in and out and its edge
  // level out, away from the parts; each part's top (5.5-9 kHz) level out, where the stage's cuts
  // meet; and the deepest cut the meters showed for harsh sound. Set a
  // run against one with deharshEnabled off to see what it did: the guard and the evener read the
  // input, so they act alike in both, and only the harsh-sound stage changes the edge.
  async function harshParts(id, { overrides = {}, sourceDb = NORMAL_LUFS, parts = [[20, 24], [32, 35]], seconds = 45 } = {}) {
    const program = scaleTo(voice(seconds, 7), NORMAL_LUFS);
    const r = rng(5);
    const hit = Math.round(0.3 * FS);
    for (const [a, b] of parts) {
      program.fill(0, Math.round(a * FS), Math.round(b * FS));
      const noise = new Float32Array(Math.round((b - a) * FS));
      for (let i = 0; i < noise.length; i++) noise[i] = (r() * 2 - 1) * Math.exp(-(i % hit) / (0.15 * FS));
      onePoleHighpass(noise, 3000);
      onePoleHighpass(noise, 3000);
      mix(program, scaleTo(noise, NORMAL_LUFS), a);
    }
    const input = scaled(program, sourceDb);
    const out = await renderThroughEngine(input, input, presetSettings(id, overrides));
    const inM = momentary(input, input);
    const balIn = balance(input, input);
    const balOut = balance(out.left, out.right);
    const talk = talkingLevel(inM.map(v => v.lufs));
    const near = t => parts.some(([a, b]) => t >= a - 1 && t <= b + 1.4);
    const usual = (bal, key = 'tilt') => median(bal.filter((v, k) => v.t >= 10 && !near(v.t) && Math.abs(inM[k].lufs - talk) <= 6).map(v => v[key]));
    const during = (bal, [a, b], key = 'tilt') => {
      const v = bal.filter(x => x.t >= a + 0.4 && x.t <= b + 0.4).map(x => x[key]);
      return v.reduce((s, x) => s + x, 0) / v.length;
    };
    const cuts = out.meters.map(m => m.harshDb).filter(Number.isFinite);
    return {
      dsp: out.status.dsp,
      talkIn: +usual(balIn).toFixed(2),
      talkOut: +usual(balOut).toFixed(2),
      talkEdgeOut: +usual(balOut, 'edge').toFixed(2),
      parts: parts.map(p => ({ at: p[0], in: +during(balIn, p).toFixed(1), out: +during(balOut, p).toFixed(1), edgeOut: +during(balOut, p, 'edge').toFixed(1),
        topOut: +bandLevel(out.left, 5500, 9000, p[0] + 0.5 + LATENCY_S, p[1] + LATENCY_S).toFixed(1) })),
      harshDb: +Math.min(0, ...cuts).toFixed(1)
    };
  }

  // Hard-clipped speech: the pulsed voice driven 6 dB into a hard ceiling, which measures like a
  // hot, clipped stream the listener sent in (2.2% of its samples at the ceiling against 2.3%,
  // 75 flat tops a second against 79, 13 samples long at the median and 29 at the 90th percentile
  // in both), optionally scaled down (0.5: a player at -6 dB). Rendered as the preset
  // has it and with the harsh-sound stage off: the guard and the evener read the input, so they
  // act alike in both and the flat tops stand at the same height. Returns the flat tops of the
  // input, and of both renders counted against that one height (the off render's maximum: a
  // render's own maximum rises with the first rebuilt peak, and would hide every top left as it
  // was); how much higher the loudest thousandth of the samples reach with the stage on; and the
  // repairs a second (per channel) the meters reported.
  async function declipCheck(id, { scale = 1, drive = 2, seconds = 12 } = {}) {
    const raw = pulsedVoice(seconds, 7);
    let pk = 0;
    for (let i = 0; i < raw.length; i++) pk = Math.max(pk, Math.abs(raw[i]));
    const clipped = new Float32Array(raw.length);
    for (let i = 0; i < raw.length; i++) {
      const x = (raw[i] / (pk + 1e-12)) * drive;
      clipped[i] = (x > 1 ? 1 : x < -1 ? -1 : x) * scale;
    }
    const on = await renderThroughEngine(clipped, clipped, presetSettings(id));
    const off = await renderThroughEngine(clipped, clipped, presetSettings(id, { deharshEnabled: false }));
    const from = Math.round(4 * FS), to = Math.round((seconds - 1) * FS);
    const maxOf = data => { let m = 0; for (let i = from; i < to; i++) m = Math.max(m, Math.abs(data[i])); return m; };
    const flatRuns = (data, height) => {
      let runs = 0, run = 0;
      for (let i = from + 1; i < to; i++) {
        if (Math.abs(data[i]) > 0.72 * height && Math.abs(data[i] - data[i - 1]) < 0.015 * height) run++;
        else {
          if (run >= 5) runs++;
          run = 0;
        }
      }
      return runs;
    };
    // The level only a thousandth of the samples exceed, over the RMS: the peaks as a whole, not
    // the one highest sample
    const crest = data => {
      const abs = Float32Array.from(data.subarray(from, to), Math.abs).sort();
      let sum2 = 0;
      for (let i = from; i < to; i++) sum2 += data[i] * data[i];
      return 20 * Math.log10(abs[Math.floor(abs.length * 0.999)] / Math.sqrt(sum2 / (to - from) + 1e-20));
    };
    const height = maxOf(off.left);
    const rates = on.meters.filter(m => m.time >= 4 && m.time <= seconds - 1).map(m => m.clipRate);
    return {
      in: flatRuns(clipped, maxOf(clipped)),
      off: flatRuns(off.left, height),
      on: flatRuns(on.left, height),
      crestGain: +(crest(on.left) - crest(off.left)).toFixed(2),
      repairs: rates.length && rates.every(Number.isFinite) ? +(rates.reduce((s, v) => s + v, 0) / rates.length).toFixed(1) : null
    };
  }

  // Short 80 ms 7.2 kHz sibilant spikes inside normal talking: the lookahead de-esser must catch
  // the sibilant on time without muffling the vowel right after it or dulling the rest of the talk.
  function biquad(x, c) {
    const y = new Float32Array(x.length);
    let z1 = 0, z2 = 0;
    for (let i = 0; i < x.length; i++) {
      const v = c[0] * x[i] + z1;
      z1 = c[1] * x[i] - c[3] * v + z2;
      z2 = c[2] * x[i] - c[4] * v;
      y[i] = v;
    }
    return y;
  }
  // Where an "s" sits: a band-pass at 7.2 kHz (Q 2.5), as [b0, b1, b2, a1, a2]
  const SIBILANT_BAND = (() => {
    const w0 = 2 * Math.PI * 7200 / FS;
    const al = Math.sin(w0) / (2 * 2.5), a0 = 1 + al;
    return [al / a0, 0, -al / a0, -2 * Math.cos(w0) / a0, (1 - al) / a0];
  })();

  async function sibilanceCheck(id, { overrides = {}, seconds = 20 } = {}) {
    const talk = scaleTo(voice(seconds, 7), -20);
    const program = talk.slice();
    const hits = [12, 14, 16];
    const r = rng(19);
    const sibDur = Math.round(0.08 * FS);
    const bp = SIBILANT_BAND;
    for (const at of hits) {
      const burstNoise = new Float32Array(sibDur);
      for (let i = 0; i < sibDur; i++) {
        const env = Math.min(1, i / (0.005 * FS), (sibDur - 1 - i) / (0.005 * FS));
        burstNoise[i] = (r() * 2 - 1) * env;
      }
      const sib = scaleTo(biquad(burstNoise, bp), -13);
      const start = Math.round(at * FS);
      // Clear a short consonant window so the sibilant stands cleanly before the next vowel
      program.fill(0, start, start + sibDur);
      mix(program, sib, at);
    }
    const out = await renderThroughEngine(program, program, presetSettings(id, overrides));
    const sibOut = biquad(out.left, bp);
    const w = f => 2 * Math.PI * f / FS;
    const hp2 = (() => { const c = Math.cos(w(2000)), a = Math.sin(w(2000)) / Math.SQRT2, d = 1 + a; return [(1 + c) / 2 / d, -(1 + c) / d, (1 + c) / 2 / d, -2 * c / d, (1 - a) / d]; })();
    const lp8 = (() => { const c = Math.cos(w(8000)), a = Math.sin(w(8000)) / Math.SQRT2, d = 1 + a; return [(1 - c) / 2 / d, (1 - c) / d, (1 - c) / 2 / d, -2 * c / d, (1 - a) / d]; })();
    const edgeOut = biquad(biquad(out.left, hp2), lp8);
    const rmsDb = (arr, a, b) => {
      const i0 = Math.round((a + LATENCY_S) * FS), i1 = Math.round((b + LATENCY_S) * FS);
      let s = 0;
      for (let i = i0; i < i1 && i < arr.length; i++) s += arr[i] * arr[i];
      return 10 * Math.log10(s / Math.max(1, i1 - i0) + 1e-20);
    };
    const hitSibDb = hits.map(t => +rmsDb(sibOut, t + 0.005, t + 0.075).toFixed(2));
    // Vowel strictly after each sibilant + de-esser release (140 to 350 ms after hit start)
    const afterEdgeDb = hits.map(t => +rmsDb(edgeOut, t + 0.14, t + 0.35).toFixed(2));
    return {
      hitSibDb,
      afterEdgeDb,
      cleanEdgeDb: +rmsDb(edgeOut, 6, 11).toFixed(2)
    };
  }

  // The voice of a stream that is bright all along (a thin, edgy mic: most of its energy at
  // 2-7 kHz), at -22 LUFS
  function brightVoice(seconds) {
    const sig = voice(seconds, 17, { pitch: 240, brightness: 10000 });
    onePoleHighpass(sig, 800);
    const edge = sig.slice();
    onePoleHighpass(edge, 2200);
    for (let i = 0; i < sig.length; i++) sig[i] += 2.5 * edge[i];
    return scaleTo(sig, -22);
  }

  // The bright stream's voice coming in loud and hissing after a breath: a pause, then from
  // 20 s on the same voice rising by `overDb` within `rampSeconds`, with a hiss where an "s" sits
  // on top for `hissSeconds` (`hissDb` over the raised voice), as a shout that starts on a
  // sibilant does. The guard holds it from its first moments, while the last 3 s still read as
  // calm talk. Returns the 2-5 kHz level out over the stretch from..to seconds into the rise (set
  // a run against one with deharshEnabled off for how much the stage softened the voice under the
  // hiss), how far over the talk the part came out at its loudest, and the guard's deepest hold
  // in that stretch.
  async function sibilantShout(id, { overrides = {}, overDb = 6, rampSeconds = 0.5, hissDb = 6, hissSeconds = 1, pauseSeconds = 1.5, from = 0.15, to = 0.6, seconds = 30 } = {}) {
    const sig = brightVoice(seconds);
    const i0 = Math.round(20 * FS), i1 = Math.round(23 * FS), ramp = Math.round(rampSeconds * FS);
    sig.fill(0, i0 - Math.round(pauseSeconds * FS), i0);
    const r = rng(23);
    const noise = new Float32Array(Math.round(hissSeconds * FS));
    for (let i = 0; i < noise.length; i++) noise[i] = (r() * 2 - 1) * Math.min(1, (noise.length - 1 - i) / (0.02 * FS));
    const hiss = scaleTo(biquad(noise, SIBILANT_BAND), -22 + hissDb);
    const up = Math.pow(10, overDb / 20);
    for (let i = i0; i < i1; i++) {
      const k = Math.min(1, (i - i0) / ramp);
      sig[i] = (1 + (up - 1) * k) * (sig[i] + (i - i0 < hiss.length ? hiss[i - i0] : 0));
    }
    const out = await renderThroughEngine(sig, sig, presetSettings(id, overrides));
    const inM = momentary(sig, sig);
    const outM = momentary(out.left, out.right);
    const at = (m, a, b) => m.filter(v => v.t >= a && v.t <= b).map(v => v.lufs);
    const guard = out.meters.filter(m => m.time >= 20 + from && m.time <= 20 + to).map(m => m.guardDb);
    return {
      dsp: out.status.dsp,
      riseMidDb: +bandLevel(out.left, 2000, 5000, 20 + from + LATENCY_S, 20 + to + LATENCY_S).toFixed(2),
      riseIn: +(Math.max(...at(inM, 20.2, 23.4)) - talkingLevel(at(inM, 8, 18))).toFixed(1),
      riseOut: +(Math.max(...at(outM, 20.2, 23.4)) - talkingLevel(at(outM, 8, 18))).toFixed(1),
      guardDb: guard.length ? +Math.min(...guard).toFixed(1) : null
    };
  }

  // The bright stream again, getting lively for a while: the same voice in the same tone, 7 dB
  // louder from 20 to 24 s. Returns how far over its talk that stretch came out at its loudest,
  // and how much of it the guard and the raised-voice stage held down by over 1 dB: speech in
  // the stream's own tone has the room any other speech has.
  async function brightLively(id, { overrides = {}, seconds = 34 } = {}) {
    const sig = brightVoice(seconds);
    const up = Math.pow(10, 7 / 20);
    for (let i = Math.round(20 * FS); i < Math.round(24 * FS); i++) sig[i] *= up;
    const out = await renderThroughEngine(sig, sig, presetSettings(id, overrides));
    const inM = momentary(sig, sig);
    const outM = momentary(out.left, out.right);
    const at = (m, a, b) => m.filter(v => v.t >= a && v.t <= b).map(v => v.lufs);
    const meters = out.meters.filter(m => m.time >= 20.5 && m.time <= 24);
    const share = key => meters.length ? +(100 * meters.filter(m => m[key] < -1).length / meters.length).toFixed(1) : null;
    return {
      dsp: out.status.dsp,
      riseIn: +(Math.max(...at(inM, 20.4, 24.4)) - talkingLevel(at(inM, 8, 20))).toFixed(1),
      riseOut: +(Math.max(...at(outM, 20.4, 24.4)) - talkingLevel(at(outM, 8, 20))).toFixed(1),
      guardShare: share('guardDb'),
      raisedShare: share('shoutDb')
    };
  }

  // A harsh yell: calm talk, then five seconds of a raised voice (+10 dB) that is brighter than
  // the talk and comes in syllables, as a yell does. Returns how much softer its 2-8 kHz came out
  // (set a run against one with deharshEnabled off), and what the meters showed for harsh sound
  // once the yell was a second old: the deepest cut, and the shallowest, which is how far the
  // stage let go between two syllables.
  async function harshYell(id, { overrides = {}, sourceDb = NORMAL_LUFS, from = 20, seconds = 32 } = {}) {
    const program = scaleTo(voice(seconds, 7), NORMAL_LUFS);
    const yell = voice(5, 11, { pitch: 230, brightness: 12000 });
    onePoleHighpass(yell, 1000);
    program.fill(0, Math.round(from * FS), Math.round((from + 5) * FS));
    mix(program, scaleTo(yell, NORMAL_LUFS + 10), from);
    const input = scaled(program, sourceDb);
    const out = await renderThroughEngine(input, input, presetSettings(id, overrides));
    const cuts = out.meters.filter(m => m.time >= from + 1 && m.time <= from + 5 && Number.isFinite(m.harshDb)).map(m => m.harshDb);
    return {
      dsp: out.status.dsp,
      edgeDb: +bandLevel(out.left, 2000, 8000, from + 0.5 + LATENCY_S, from + 5 + LATENCY_S).toFixed(2),
      deepestDb: cuts.length ? +Math.min(...cuts).toFixed(1) : null,
      shallowestDb: cuts.length ? +Math.max(...cuts).toFixed(1) : null,
      meanDb: cuts.length ? +(cuts.reduce((a, b) => a + b, 0) / cuts.length).toFixed(2) : null
    };
  }

  // A stream that is bright all along (a thin, edgy mic: most of its energy at 2-7 kHz, from its
  // first second on). Its own balance is what it usually sounds like, so the harsh-sound stage
  // learns it and leaves the talk's tone alone; a tone the listener finds too bright is the
  // equalizer's to change. Returns the edge (2-8 kHz) and balance out, 20 s in and later. Set a
  // run against one with deharshEnabled off.
  async function brightStream(id, { overrides = {}, seconds = 30 } = {}) {
    const sig = brightVoice(seconds);
    const out = await renderThroughEngine(sig, sig, presetSettings(id, overrides));
    const balOut = balance(out.left, out.right);
    const late = balOut.filter(x => x.t >= 20 && x.t <= seconds - 1);
    const lateMeters = out.meters.filter(m => m.time >= 20 && m.time <= seconds - 1);
    const share = key => lateMeters.length ? +(100 * lateMeters.filter(m => m[key] < -1).length / lateMeters.length).toFixed(1) : null;
    return {
      lateTiltDb: +median(late.map(x => x.tilt)).toFixed(2),
      lateEdgeDb: +median(late.map(x => x.edge)).toFixed(2),
      // How much of that time the raised-voice stage and the guard held its talk down by over 1 dB
      raisedShare: share('shoutDb'),
      guardShare: share('guardDb')
    };
  }

  // Steady sound that isn't speech, at the talking level from the first second on: white noise
  // (rain, a fan, applause) or pink noise (a crowd's hum, a waterfall). It is this stream's usual
  // sound, so there is nothing harsh to take off. Returns its edge (2-8 kHz) and body
  // (150-600 Hz) level out over the last 15 s, and the deepest cut the meters showed there. Set a
  // run against one with deharshEnabled off.
  async function steadySound(id, { kind = 'white', sourceDb = NORMAL_LUFS, overrides = {}, seconds = 45 } = {}) {
    const r = rng(23);
    const sig = new Float32Array(seconds * FS);
    if (kind === 'pink') {
      let b0 = 0, b1 = 0, b2 = 0, b3 = 0, b4 = 0, b5 = 0, b6 = 0;
      for (let i = 0; i < sig.length; i++) {
        const w = r() * 2 - 1;
        b0 = 0.99886 * b0 + w * 0.0555179; b1 = 0.99332 * b1 + w * 0.0750759; b2 = 0.96900 * b2 + w * 0.1538520;
        b3 = 0.86650 * b3 + w * 0.3104856; b4 = 0.55000 * b4 + w * 0.5329522; b5 = -0.7616 * b5 - w * 0.0168980;
        sig[i] = b0 + b1 + b2 + b3 + b4 + b5 + b6 + w * 0.5362;
        b6 = w * 0.115926;
      }
    } else {
      for (let i = 0; i < sig.length; i++) sig[i] = r() * 2 - 1;
    }
    scaleTo(sig, sourceDb);
    const out = await renderThroughEngine(sig, sig, presetSettings(id, overrides));
    const a = seconds - 15 + LATENCY_S, b = seconds - 1 + LATENCY_S;
    const cuts = out.meters.filter(m => m.time >= seconds - 15).map(m => m.harshDb).filter(Number.isFinite);
    return {
      edgeDb: +bandLevel(out.left, 2000, 8000, a, b).toFixed(2),
      bodyDb: +bandLevel(out.left, 150, 600, a, b).toFixed(2),
      harshDb: +Math.min(0, ...cuts).toFixed(1)
    };
  }

  // A held vowel that was never clipped: 130 Hz pulses through two formants (700 and 1200 Hz),
  // steady for half a minute, like a sung note or a drone. Its rounded crests come at one height,
  // period after period, as a clipped stream's flat tops do, but there is nothing to repair.
  // Returns its presence (1-4 kHz) level and loudness out over the last 10 s, and the repairs a
  // second (per channel) the meters reported from 5 s on. Set a run against one with
  // deharshEnabled off.
  async function heldVowel(id, { sourceDb = NORMAL_LUFS, overrides = {}, seconds = 30 } = {}) {
    const resonator = (f, bw) => {
      const rr = Math.exp(-Math.PI * bw / FS), a1 = -2 * rr * Math.cos(2 * Math.PI * f / FS), a2 = rr * rr;
      let y1 = 0, y2 = 0;
      return x => { const y = x - a1 * y1 - a2 * y2; y2 = y1; y1 = y; return y; };
    };
    const f1 = resonator(700, 90), f2 = resonator(1200, 110);
    const sig = new Float32Array(seconds * FS);
    let phase = 0;
    for (let i = 0; i < sig.length; i++) {
      phase += 130 / FS;
      let pulse = 0;
      if (phase >= 1) { phase -= 1; pulse = 1; }
      sig[i] = f1(pulse) + 0.6 * f2(pulse);
    }
    scaleTo(sig, sourceDb);
    const out = await renderThroughEngine(sig, sig, presetSettings(id, overrides));
    const a = seconds - 10 + LATENCY_S, b = seconds - 1 + LATENCY_S;
    const rates = out.meters.filter(m => m.time >= 5).map(m => m.clipRate);
    return {
      presenceDb: +bandLevel(out.left, 1000, 4000, a, b).toFixed(2),
      levelLufs: +integrated(out.left.subarray(Math.round(a * FS), Math.round(b * FS))).toFixed(2),
      repairs: rates.length && rates.every(Number.isFinite) ? +Math.max(...rates).toFixed(1) : null
    };
  }

  // Hyper-compressed brickwalled speech vs natural dynamic speech at the same input LUFS:
  // above levelTarget, the brickwalled stream lands softer (density comfort); below levelTarget,
  // quiet dense audio is left untouched.
  async function denseComfort(id, { sourceDb = -10, seconds = 25 } = {}) {
    const dyn = scaleTo(voice(seconds, 7), sourceDb);
    const rawDense = voice(seconds, 7, { continuous: true });
    let pk = 0;
    for (let i = 0; i < rawDense.length; i++) pk = Math.max(pk, Math.abs(rawDense[i]));
    const brick = new Float32Array(rawDense.length);
    for (let i = 0; i < rawDense.length; i++) {
      const x = (rawDense[i] / (pk + 1e-12)) * 3.5;
      brick[i] = x > 1 ? 1 : x < -1 ? -1 : x;
    }
    scaleTo(brick, sourceDb);
    const outDyn = await renderThroughEngine(dyn, dyn, presetSettings(id));
    const outBrick = await renderThroughEngine(brick, brick, presetSettings(id));
    const level = arr => integrated(arr.subarray(16 * FS, (seconds - 1) * FS));
    return {
      dynIn: +level(dyn).toFixed(2),
      dynOut: +level(outDyn.left).toFixed(2),
      brickIn: +level(brick).toFixed(2),
      brickOut: +level(outBrick.left).toFixed(2)
    };
  }

  // The same brickwalled speech, loud, with the player paused for 12 s (digital silence) after
  // 40 s: it must come back at the level it left, not louder for a while. Returns the loudness
  // out over the 10 s before the pause and from 5 to 11 s after it.
  async function densePause(id, { sourceDb = -10, pauseSeconds = 12 } = {}) {
    const rawDense = voice(70, 7, { continuous: true });
    let pk = 0;
    for (let i = 0; i < rawDense.length; i++) pk = Math.max(pk, Math.abs(rawDense[i]));
    const brick = new Float32Array(rawDense.length);
    for (let i = 0; i < rawDense.length; i++) {
      const x = (rawDense[i] / (pk + 1e-12)) * 3.5;
      brick[i] = x > 1 ? 1 : x < -1 ? -1 : x;
    }
    scaleTo(brick, sourceDb);
    const program = new Float32Array((70 + pauseSeconds) * FS);
    program.set(brick.subarray(0, 40 * FS), 0);
    program.set(brick.subarray(40 * FS), (40 + pauseSeconds) * FS);
    const out = await renderThroughEngine(program, program, presetSettings(id));
    const level = (from, to) => integrated(out.left.subarray(Math.round((from + LATENCY_S) * FS), Math.round((to + LATENCY_S) * FS)));
    const resume = 40 + pauseSeconds;
    return { before: +level(30, 40).toFixed(2), after: +level(resume + 5, resume + 11).toFixed(2) };
  }

  // A streamer who keeps yelling: fits of +11 dB, 4 to 12 s long, from the stream's first seconds,
  // with calm talk in between. However often they come, the fits are spikes the listener didn't
  // set the volume for. Returns how far each fit comes out above the calm talk's talking level
  // (the median of its momentary loudness), in and out.
  async function yellingFits(id, { fits = [[6, 10], [14, 24], [29, 35], [40, 52]], seconds = 58 } = {}) {
    const program = new Float32Array(seconds * FS);
    const talk = scaleTo(voice(seconds, 7), NORMAL_LUFS);
    for (const [a, b] of fits) for (let i = a * FS; i < b * FS; i++) talk[i] = 0;
    mix(program, talk, 0);
    fits.forEach(([a, b], k) => mix(program, scaleTo(voice(b - a, 99 + k, { pitch: 300, brightness: 7000, continuous: true }), NORMAL_LUFS + 11), a));
    const out = await renderThroughEngine(program, program, presetSettings(id));
    const inM = momentary(program, program);
    const outM = momentary(out.left, out.right);
    const within = (m, ranges) => m.filter(v => ranges.some(([a, b]) => v.t >= a + 0.5 && v.t <= b)).map(v => v.lufs);
    // The calm talk: before the first fit and between them
    const calm = fits.map(([a], k) => [k === 0 ? 1 : fits[k - 1][1], a]).concat([[fits[fits.length - 1][1], seconds]]);
    const calmIn = talkingLevel(within(inM, calm));
    const calmOut = talkingLevel(within(outM, calm));
    return fits.map(fit => ({
      at: fit[0],
      inAbove: +(median(within(inM, [fit])) - calmIn).toFixed(1),
      outAbove: +(median(within(outM, [fit])) - calmOut).toFixed(1)
    }));
  }

  // Talking, a 30 s pause (silence from the site, the preset's own hiss still playing), talking:
  // normal talk must come back at the level it left
  async function pauseAndResume(id, overrides = {}) {
    const program = new Float32Array(70 * FS);
    const talk = scaleTo(voice(70, 7), NORMAL_LUFS);
    for (let i = 20 * FS; i < 50 * FS; i++) talk[i] = 0;
    mix(program, talk, 0);
    const out = await renderThroughEngine(program, program, presetSettings(id, overrides));
    const inM = momentary(program, program);
    const outM = momentary(out.left, out.right);
    const gainIn = (a, b) => median(outM.filter(v => v.t >= a && v.t <= b).map((v, i) => v.lufs -
      inM.filter(w => w.t >= a && w.t <= b)[i].lufs));
    return { before: +gainIn(10, 19).toFixed(1), after: +gainIn(51, 57).toFixed(1) };
  }

  // Real recorded speech (a WAV from the test runner) at a source level: how often and how deep
  // Limitr cuts it. Normal talking should be left alone.
  async function speechCut(id, wav, sourceDb) {
    const decoded = await new OfflineAudioContext(1, FS, FS).decodeAudioData(wav);
    const talk = scaleTo(Float32Array.from(decoded.getChannelData(0)), sourceDb);
    const out = await renderThroughEngine(talk, talk, presetSettings(id));
    const meters = out.meters.filter(m => m.time > 5);
    return {
      busy: meters.filter(m => cutDb(m) < -1).length / meters.length,
      deepest: Math.min(...meters.map(cutDb))
    };
  }

  // Volume moved up and down while the limiter is working: the output must stay under 0 dBFS
  async function volumeSteps(id, sourceDb) {
    const program = scaled(buildScenario(), sourceDb);
    const base = presetSettings(id, { volume: 12 });
    const at = (seconds, volume) => ({ at: seconds, settings: { ...base, volume } });
    const out = await renderThroughEngine(program, program, base, {
      changes: [at(20.05, 0), at(20.6, 12), at(30.02, 0), at(30.3, 12), at(36.0, 0)]
    });
    return { outputPeakDbfs: +peakDb(out.left, out.right).toFixed(2) };
  }

  // Native DynamicsCompressorNode measured makeup vs our formula
  async function makeupCases(cases) {
    const results = [];
    for (const c of cases) {
      const ctx = new OfflineAudioContext(1, FS, FS);
      const osc = ctx.createOscillator();
      osc.frequency.value = 1000;
      const pre = ctx.createGain();
      pre.gain.value = Math.pow(10, -60 / 20);
      const comp = ctx.createDynamicsCompressor();
      comp.threshold.value = c.threshold;
      comp.ratio.value = c.ratio;
      comp.knee.value = c.knee;
      osc.connect(pre).connect(comp).connect(ctx.destination);
      osc.start();
      const data = (await ctx.startRendering()).getChannelData(0);
      let peak = 0;
      for (let i = FS / 2; i < data.length; i++) peak = Math.max(peak, Math.abs(data[i]));
      results.push({
        ...c,
        measuredDb: +(20 * Math.log10(peak) + 60).toFixed(3),
        formulaDb: +LimitrEngine.compressorMakeupDb(c.threshold, c.knee, c.ratio).toFixed(3)
      });
    }
    return results;
  }

  // Compressor enabled, quiet tone far below threshold: must come out at unity
  async function compensatedCompressor() {
    const n = FS * 2;
    const tone = new Float32Array(n);
    for (let i = 0; i < n; i++) tone[i] = 0.001 * Math.sin(2 * Math.PI * 1000 * i / FS);
    const settings = presetSettings('off', {
      compressorEnabled: true, compThreshold: -30, compRatio: 12, compKnee: 6
    });
    const out = await renderThroughEngine(tone, tone, settings);
    const inDb = peakDb(tone.subarray(FS));
    const outDb = peakDb(out.left.subarray(FS));
    return { gainDb: +(outDb - inDb).toFixed(3) };
  }

  // Loud bursts well over 0 dBFS: output peaks must never exceed the ceiling
  async function limiterCeiling(ceiling, failWorklets = false) {
    const n = FS * 3;
    const r = rng(3);
    const sig = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      const env = (i % FS) < FS * 0.3 ? 2.5 : 0.1;  // +8 dBFS bursts
      sig[i] = env * (r() * 2 - 1);
    }
    const settings = presetSettings('off', { limiterEnabled: true, limiterCeiling: ceiling });
    const out = await renderThroughEngine(sig, sig, settings, { failWorklets });
    return { ceiling, outputPeakDbfs: +peakDb(out.left, out.right).toFixed(3), dsp: out.status.dsp };
  }

  // Disabled engine must be bit-exact passthrough
  async function bypassExact() {
    const program = buildScenario().subarray(0, FS * 5);
    const settings = presetSettings('sleep', { volume: -10 });
    const out = await renderThroughEngine(program, program, settings, { enabled: false });
    let maxDiff = 0;
    for (let i = 0; i < program.length; i++) maxDiff = Math.max(maxDiff, Math.abs(out.left[i] - program[i]));
    return { maxDiff };
  }

  // "Off" preset while enabled: only latency, no level or tone change
  async function offTransparent() {
    const program = buildScenario().subarray(0, FS * 5);
    const out = await renderThroughEngine(program, program, presetSettings('off'));
    let best = { lag: 0, err: Infinity };
    for (let lag = 0; lag < 2000; lag += 1) {
      let err = 0;
      for (let i = FS; i < FS + 4000; i++) err += Math.abs(out.left[i + lag] - program[i]);
      if (err < best.err) best = { lag, err };
    }
    let maxDiff = 0;
    for (let i = 0; i + best.lag < program.length; i++) {
      maxDiff = Math.max(maxDiff, Math.abs(out.left[i + best.lag] - program[i]));
    }
    return { latencyMs: +(best.lag / FS * 1000).toFixed(2), maxDiff };
  }

  window.bench = {
    renderThroughEngine,
    presetSettings,
    makeupCases,
    compensatedCompressor,
    limiterCeiling,
    bypassExact,
    offTransparent,
    scenario,
    sustained,
    boom,
    raisedVoice,
    denseStretch,
    yellingFits,
    harshParts,
    declipCheck,
    sibilanceCheck,
    harshYell,
    brightStream,
    brightLively,
    sibilantShout,
    steadySound,
    heldVowel,
    denseComfort,
    densePause,
    quietStart,
    silentStart,
    loudStart,
    opening,
    louderAfter,
    firstMoments,
    longSetup,
    talkWithBed,
    longQuietIntro,
    recording,
    datasetFile,
    pauseAndResume,
    volumeSteps,
    speechCut: (id, base64, sourceDb) => speechCut(id, Uint8Array.from(atob(base64), c => c.charCodeAt(0)).buffer, sourceDb),
    presetIds: () => LimitrSettings.PRESET_ORDER.slice(),
    userAgent: () => navigator.userAgent
  };
  window.benchReady = true;
})();
