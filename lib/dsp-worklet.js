// Limitr DSP core (AudioWorklet). Input 0 is the program, input 1 the optional tape hiss.
//
// Spike guard. Pulls loudness back down wherever it goes more than `guardHeadroom` dB above the
//   stream's normal loudness, as far as it's believed (below). Loudness is the largest of three
//   K-weighted readings, each minus the crest it normally has on this stream: a fast one (2 ms
//   rise) for hits, a 50 ms one for onsets of sustained sound, and a 400 ms-like one for what the
//   ear hears of sustained sound. A 20 ms lookahead lets the gain move before an onset reaches the
//   output.
// Normal loudness is the talking level: the upper quartile of the last 20 s of momentary loudness
//   after the BS.1770-4 relative gate (blocks more than 10 LU under the window's mean loudness
//   don't count: pauses and the game or music bed between phrases, which otherwise drag a plain
//   median 20 dB under the voice; the quartile, where the talking usually sits, keeps a louder
//   bed from taking over while the voice is there a quarter of the time). Normal follows drifts
//   of up to 3 dB around the level it is defending; a jump of more than 3 dB above that level
//   (however slowly it builds: a mic or music turned up over a few seconds) only becomes the
//   new normal once it has lasted `guardMemory` seconds (20 s until the familiar level is
//   known; 3 s while the stream is new, if the jump is 12 dB or more: an intro or a pause came
//   first): a yelling fit stays a spike. A smaller jump, a yell's size, starts over whenever the
//   stream is back at normal for 2 s, so a streamer's fits never add up to a new normal however
//   often they come. Coming back to the stream's familiar level (the same statistic over the
//   last 4 × `guardMemory` seconds) is always allowed, and normal never sinks more than 6 dB
//   under it, so a quiet stretch (a BRB screen) doesn't leave the voice ducked. Blocks under
//   -50 LUFS (silence, a muted mic or an empty room while the streamer sets up) are never
//   learned; normal is first known after 1 s of sound, and what the guard cut before that, or
//   while a new stream's real level arrived, is let go at once.
// Only speech teaches normal: it pulses with its syllables (25 ms frames on 300 Hz-3 kHz spread
//   10 dB over 400 ms), where ambience, a music bed or game sound barely do. While there's little
//   speech in the window, normal holds; with none for the first 5 s of sound it is learned
//   provisionally from everything, and the first speech re-seeds it at once. Normal rises over 10 s
//   when the last 3 s are only a little louder (a louder passage stays louder, a fit doesn't), and
//   the talk coming back to the defended level after a quiet stretch takes normal back at once.
// Believed normal: a stream's first seconds aren't trusted (a video can open mid-yell, and a loud
//   opening that became normal left the guard idle). The guard defends the normal it believes:
//   a new stream starts at the comfortable level (`guardStartUnder` dB under it on Sleep), or at
//   the level listened to lately if that is lower (the speech of the last 4 × `guardMemory`
//   seconds, across videos: an ad after a quiet documentary). Calm speech, which pulses and wasn't
//   strained lately, is believed at its own level at once, up to the level listened to lately;
//   the rest of a louder normal (a yell, music, sound that doesn't pulse) is believed halfway
//   after 10 s of sound. Speech is strained when its 3 s strain (below) reaches `strainedDb` in a
//   raised voice, `strainRaisedDb` over the guard's threshold (calm talk and quiet bright sounds
//   read strained too); nothing is calm for `strainMemory` seconds after. The comfortable level
//   takes the stream down only as far as the guard lets it be loud, and what the guard holds
//   because the stream isn't believed yet isn't counted as a spike.
// Room for speech (`speechRoomDb`): while the last second is mostly speech, the guard allows that
//   much more over normal, for a narrator's or a talker's own emphasis. It shrinks away as the
//   sound climbs past `speechRoomFade` dB over the believed normal, so the onset of a yell, an
//   alert or a raised voice gets none of it, nor does a stream held because it isn't believed yet.
// Raised voice (`shoutEnabled`): a voice raised for seconds, or a strained one that's dense rather
//   than loud, stays near the talk. The last 3 s over normal by more than `shoutAllow` (plus
//   `speechRoomLevelDb` while it's speech) comes off within about a second, at most `shoutMaxCut`;
//   a strained voice, brighter on 1-4 kHz against 150-600 Hz than the stream's usual talk, counts
//   up to 3 dB louder. The last second's level starts the cut early and holds it while the burst
//   goes on. It and the guard never add: the larger cut wins. When speech re-seeds normal, what
//   it cut against the old normal lets go as fast as the guard's. A cut past what a spike needs
//   (3 dB) that the guard hadn't already caught as a spike is counted too, as a raised voice.
// Harsh sound (`deharshEnabled`): a yell into the mic, a shrill alert, a crowd, a clipping mic or
//   piercing sibilance makes listening fatiguing. Five parts run inside the guard's 20 ms
//   lookahead (no extra latency). What the three above 2 kHz take off together never passes
//   `deharshMaxCut`, the listener's "Most it may soften".
//   1. De-clipper: finds flat tops with sharp corners that keep coming back at one height,
//      directly in the guard's delay line (at any scale: a site's volume may leave the peaks well
//      under 0 dBFS), and rebuilds each as an arch (a cubic Hermite spline that only ever raises
//      a sample). A rounded crest, as a held vowel or a sung note has, is left alone. It reads
//      what the worklet is given: behind the tone stage's filters (Sleep's low cut and high
//      shelf) flat tops are tilted and smoothed, and fewer are found.
//   2. Lookahead de-esser (5.5-11 kHz -> 7.2 kHz bell): comes down on a stabbing sibilant before
//      its onset leaves the lookahead and lets go before the next vowel.
//   3. High shelf at 2 kHz: 2-8 kHz against 150-600 Hz, over the stream's own usual balance. That
//      is learned at the talking level from everything, speech or not, so a stream that is bright
//      all along, or steady noise, keeps its tone: there is no fixed limit on brightness (2.7.0
//      had one, and a gate on the learning; they dulled a bright streamer's talk and steady noise
//      for good). In calm talk that nothing is holding down, the reading falls fast and the
//      shelf lets go fast, so a bright consonant doesn't muffle the vowel after it; in a yell or
//      a raised voice both stay slow, so the cut holds between the syllables.
//   4. Clipping-grit tamer (2.8 kHz bell): while the de-clipper repairs six or more tops a second,
//      up to 30% of `deharshMaxCut` eases the midrange buzz clipping leaves.
//   5. Boxy guard (~500 Hz bell): eases a 400-650 Hz hump while it towers over both the lower
//      body (120-280 Hz) and the upper mids (1-4 kHz), by fixed thresholds, up to half of
//      `deharshMaxCut` (3.5 dB at most).
// Comfortable level (the evener): turns the same normal loudness down to `levelTarget` within about
//   a second when the stream is louder (at most `levelMaxCut`), and lifts a quieter one slowly by
//   at most `levelMaxBoost` (0 in most presets: quieter sound is left alone). A dense stream (its
//   talking level under 2.4 dB over the mean of its last 20 s, pauses of up to 2 s included: a
//   brickwalled mix) lands up to 1.5 dB under the target, and up to 1.2 dB more while the
//   de-clipper is busy on it, so it doesn't pound louder than speech with its natural dynamics.
//   That holds in every preset with a comfortable level; the clipping part needs the harsh-sound
//   stage. A longer pause (a paused player) isn't counted, and the history outlives it.
// The hiss joins after the guard, so it's never measured or ducked. Then the post gain (volume,
//   tab volume and compressor makeup, smoothed per sample), so the guard always judges the stream
//   at its own level and the volume changes loudness only.
// Brickwall limiter on what is output: ceiling min(`limiterCeiling` + post gain, 0 dBFS). Sample-
//   peak lookahead limiter (sliding-minimum hold, release, then box smoothing over the lookahead
//   window); the smoothed gain is provably at or below the gain each delayed sample needs.
//
// Every stage is always in the signal path with constant latency, so toggling them is click-free:
// a disabled stage simply holds unity gain.

const GUARD_LOOKAHEAD_MS = 20;
const LIMITER_LOOKAHEAD_MS = 5;
const FAST_RISE_S = 0.002;
const FAST_FALL_S = 0.03;
const MEDIUM_TAU_S = 0.05;
const SLOW_TAU_S = 0.2;           // a one-pole at 0.2 s weighs about like a 400 ms window
const DISPLAY_TAU_S = 0.1;
const MAX_CREST_DB = 12;
// How far under the knee (as a fraction of mean square, about 4e-9 dB) loudness must be for the
// guard to skip computing it in dB: far more than rounding can move it, far less than matters
const KNEE_MARGIN = 1e-9;
// Hits (the fast reading) get at most this much headroom whatever the preset: on recorded
// streams, a talker's hits reach 4–5 dB over their usual crest (3 dB touched them a sixth of
// the time), and more lets alert and clap onsets through. The preset's headroom still sets how
// loud sustained sound may get.
const HIT_HEADROOM_DB = 5;
const SUB_BLOCK_S = 0.1;          // momentary loudness = mean of 4 sub-blocks (400 ms)
const SHORT_BLOCKS = 200;         // 20 s of non-silent audio
const MAX_MEMORY_S = 300;
const MAX_BLOCKS = 4 * MAX_MEMORY_S * 10;
const ESTABLISHED_BLOCKS = 1200;  // the familiar level needs 2 min of audio (or half its window)
const LONG_EVERY_BLOCKS = 10;     // the familiar level is refreshed once a second
const NORMAL_PERCENTILE = 0.75;   // where the talking usually sits; spikes must fill a quarter of the window
const RELATIVE_GATE_DB = 10;      // BS.1770-4 relative gate: blocks this far under the mean don't count
const DRIFT_DB = 3;               // normal follows drifts this small right away
const NEW_MEMORY_S = 3;           // a jump becomes normal this fast while the stream is new (20 s)...
const NEW_JUMP_DB = 12;           // ...if it is this big (an intro or a pause came first; a yell is smaller)
const YOUNG_MEMORY_S = 20;        // ...and this fast while the familiar level is unknown
const RETURN_S = 2;               // back at normal this long, a yell-sized jump was a fit: it starts over
const FLOOR_DB = 6;
const NORMAL_TAU_S = 1;
// Normal is learned from speech: it pulses with its syllables, where ambience, a music bed or
// game sound barely do
const PULSE_FRAME_S = 0.025;      // 25 ms frames over the last 400 ms...
const PULSE_DB = 10;              // ...spread this much (2nd-highest over 2nd-lowest) on 300 Hz-3 kHz
const SPEECH_NEED_BLOCKS = 10;    // speech is there: this many speech-like blocks...
const SPEECH_OF_BLOCKS = 15;      // ...of the last this many
const SPEECH_LONG_BLOCKS = 100;   // the familiar level follows its speech once 10 s of it are there
const NO_SPEECH_LOCK_BLOCKS = 50; // without speech for this much sound (5 s), a provisional normal
// Room for speech's own emphasis while the last second is mostly speech: from this share of it...
const SPEECH_ROOM_FROM = 0.6;
const SPEECH_ROOM_FULL = 0.9;     // ...to all of the room here
const SPEECH_ROOM_FADE_DB = 2;    // the room shrinks to none over this much, from where the preset fades it
const RISE_GATE_DB = 2;           // the 3 s loudness this little over normal is the stream drifting up...
const RISE_GATE_TAU_S = 10;       // ...followed this slowly, so a louder passage stays louder
const SILENCE_GATE_DB = -50;     // quieter blocks are silence or room noise (a muted mic): never learned from
// Before normal is known, the guard judges against a default; once it is, whatever that cut is let
// go this fast, for this long, instead of at the preset's release
const LOCK_RELEASE_TAU_S = 0.05;
const LOCK_RELEASE_S = 0.5;
const DEFAULT_NORMAL_DB = -23;
// The level listened to lately carries into a new video unless the preset changed or nothing has
// played for this long (ms, wall clock: an idle page suspends its audio)
const CARRY_IDLE_MS = 10 * 60 * 1000;
const CALM_NEED_BLOCKS = 10;      // calm speech is believed at its own level once 1 s of it is there
const BELIEF_HALF_S = 10;         // the rest of a louder normal: halfway after this much sound
// Strain is only read once the 3 s window holds this many blocks of sound (one bright first block
// isn't strain)
const STRAIN_SOUND_BLOCKS = 10;
const STRAIN_SOUND_MS = Math.pow(10, (SILENCE_GATE_DB + 0.691) / 10);
const DEFAULT_FAST_CREST_DB = 6;  // typical block peaks above momentary loudness, before learning
const DEFAULT_MEDIUM_CREST_DB = 3;
const MIN_BLOCKS_FOR_NORMAL = 10;  // 1 s of sound: the first 400 ms window is still filling as a voice starts
const LEVEL_CUT_TAU_S = 1;
const LEVEL_LIFT_TAU_S = 2;
const POST_TAU_S = 0.02;
const HEARD_TAU_S = 0.15;         // reduction averaged about like 400 ms loudness
const STEADY_TAU_S = 5;           // a steady cut is not a spike
const STEADY_TAU_IN_SPIKE_S = 60; // ...but a stuck one eventually stops counting as one
const METER_INTERVAL_S = 0.05;
const SPIKE_START_DB = 3;
const SPIKE_END_DB = 1;
const MAX_CHANNELS = 8;
// After this long of digital silence (nothing connected: Limitr off, or the tab captured instead;
// or only zeros: a paused player) the worklet stops computing until sound comes back. By then
// silence has released every gain and emptied every filter (the slowest, the steady cut that
// spikes are counted against, to under 1%), so it holds that settled state instead.
const IDLE_AFTER_S = 30;
// Harsh sound: how its balance is read and how the dynamic stages answer
const HARSH_EVERY = 32;            // samples between looks at the balance (under a millisecond)
const HARSH_TAU_S = 0.1;           // body energy smoothing
const HARSH_RISE_S = 0.09;         // edge rise keeps short normal speech syllables from overshooting...
const HARSH_FALL_S = 0.022;        // ...while in calm talk a fast fall clears bright consonants before the next vowel
const HARSH_ALLOW_DB = 3;          // brighter than usual by this much is still the voice
const HARSH_RATIO = 1.2;           // each dB of excess brightness takes this much off the top
const HARSH_LOUD_DB = -6;          // only within this much of the talking level, or louder
const HARSH_LEARN_TAU_S = 20;      // the usual balance follows the talking this slowly
const HARSH_DEFAULT_DB = -10;      // until the stream's own is known
const HARSH_LEARN_DB = 6;          // blocks this close to the talking level are talking
const HARSH_ON_DB = 0.05;          // a smaller cut is none: the filter is left out
// Calm talk is cut only while its brightness lasts: the balance over this long is this much past the
// allowance too (short sibilants are handled cleanly by the lookahead de-esser instead)...
const HARSH_LASTS_S = 1;
const HARSH_LASTS_DB = 1;
const HARSH_CALM_OVER_DB = 1;      // ...where calm: its last 3 s under this much over normal
const HARSH_AT_ONCE_DB = 13;       // ...and this far past the allowance is cut at once all the same
// Raised voice: a strained voice (more 1-4 kHz over 150-600 Hz than the stream's usual talk)
// counts as louder than it measures, by its strain past this, up to this much
const STRAIN_ALLOW_DB = 1;
const STRAIN_CAP_DB = 3;
const STRAIN_DEFAULT_DB = -6;      // the usual balance until the stream's own is known
const SHOUT_BLOCKS = 30;           // the 3 s loudness it judges...
const SHOUT_FAST_BLOCKS = 10;      // ...and the last second, for an onset or the end of a burst
const SHOUT_FAST_EXTRA_DB = 2;     // the last second needs this much more than the 3 s loudness
const SHOUT_ACTIVE_DB = 10;        // blocks this far under normal are pauses, not calm talk
const SHOUT_HOLD_DB = 2;           // the cut holds while the last second's sound is this close to the 3 s
const SHOUT_ATTACK_S = 0.3;
const SHOUT_RELEASE_S = 0.5;
const SHELF_HZ = 2000;
const SHELF_SLOPE = 0.8;
const SHELF_ATTACK_S = 0.01;
const SHELF_RELEASE_S = 0.25;
const SHELF_SPEECH_RELEASE_S = 0.06; // fast release in calm talk, so clean vowels aren't dulled
// Fast lookahead split-band de-esser (5.5-11 kHz -> 7.2 kHz peaking bell)
const DEESS_HZ = 7200;
const DEESS_Q = 1.1;
const SIB_ATT_S = 0.0015;
const SIB_REL_S = 0.035;
const WIDE_ATT_S = 0.005;
const WIDE_REL_S = 0.012;          // fast release so wide drops cleanly right after clipped vowels
const DEESS_ATT_S = 0.0015;
const DEESS_REL_S = 0.038;
const DEESS_OVER_WIDE_DB = 4.0;    // sib must clearly exceed instantaneous wideband speech (150-4k)
const DEESS_OVER_NORM_DB = -4.0;   // AND exceed talking normal minus this (polite NatGeo sibilants pass)
const DEESS_NORM_RATIO = 1.4;
const DEESS_WIDE_RATIO = 0.9;
// Boxy / megaphone proximity-hump guard (~500 Hz peaking bell): only engages on a true 400-650 Hz
// resonant peak towering over both 120-280 Hz low body and 1-4 kHz presence
const BOXY_HZ = 500;
const BOXY_Q = 1.2;
const BOXY_ENV_S = 0.18;
const BOXY_ATT_S = 0.15;
const BOXY_REL_S = 0.4;
const BOXY_OVER_LOW_DB = 2.4;
const BOXY_OVER_PRES_DB = 6.5;
const BOXY_MAX_CAP_DB = 3.5;
// Clipping-grit tamer (~2.8 kHz peaking bell): eases the midrange buzz a codec smears out of a
// mic that is hard-clipping, while it clips. (A fixed limit on 1-4 kHz against the body was tried
// in 2.7.0 and dropped: it cut a calm documentary's consonants and a bright streamer's normal talk.)
const BITE_HZ = 2800;
const BITE_Q = 0.85;
const BITE_ATT_S = 0.025;
const BITE_REL_S = 0.15;
const BITE_CLIP_MAX_DB = 2.2;      // gentle midrange smoothing when active clipping rate is high
// Real-time scale-invariant de-clipper (in-place inside the guard's 20 ms lookahead)
const DECLIP_RMS_S = 0.05;
const DECLIP_PEAK_DECAY_S = 2.5;
const DECLIP_CONF_DECAY_S = 4;     // quick decay so rare coincidental plateaus never build confidence
const DECLIP_MIN_CONF = 6;         // require recurring clips at a consistent ceiling
const DECLIP_CORNER = 0.3;         // each corner turns 60% of the slope beside it (the sum of two steps) within two samples
const DECLIP_SCAN_LAG = 16;        // samples behind write head (exit lookahead), >900 samples ahead of playback
const DECLIP_RATE_TAU_S = 2;       // smoothing for clips/sec indicator
// Density-aware comfortable level: hyper-compressed brickwalled streams (tiny gap between p75 and
// 20 s mean loudness, or heavy continuous clipping) get pulled slightly lower to match natural speech comfort
const DENSE_MIN_BLOCKS = 50;       // 5 s of audio before applying density offset
const DENSE_PAUSE_BLOCKS = 20;     // a pause of up to 2 s is the talk's own; a longer one (a paused player) isn't counted
const DENSE_GAP_DB = 2.4;          // streams with (normal - 20s mean) under this are unusually dense
const DENSE_MAX_CUT_DB = 1.5;      // max extra cut for density alone
const DENSE_CLIP_CUT_DB = 1.2;     // extra comfort cut when a dense stream is heavily clipping

const dbToLin = db => Math.pow(10, db / 20);
const linToDb = x => (x > 0 ? 20 * Math.log10(x) : -Infinity);
const msToLufs = ms => (ms > 1e-12 ? -0.691 + 10 * Math.log10(ms) : -120);
const coeff = (seconds, fs) => (seconds > 0 ? 1 - Math.exp(-1 / (seconds * fs)) : 1);
const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);

// ITU-R BS.1770 K-weighting for an arbitrary sample rate
function kWeighting(fs) {
  let K = Math.tan(Math.PI * 1681.974450955533 / fs);
  let Q = 0.7071752369554196;
  const Vh = Math.pow(10, 3.999843853973347 / 20);
  const Vb = Math.pow(Vh, 0.4996667741545416);
  let a0 = 1 + K / Q + K * K;
  const shelf = [
    (Vh + Vb * K / Q + K * K) / a0,
    2 * (K * K - Vh) / a0,
    (Vh - Vb * K / Q + K * K) / a0,
    2 * (K * K - 1) / a0,
    (1 - K / Q + K * K) / a0
  ];
  K = Math.tan(Math.PI * 38.13547087602444 / fs);
  Q = 0.5003270373238773;
  a0 = 1 + K / Q + K * K;
  const highpass = [1, -2, 1, 2 * (K * K - 1) / a0, (1 - K / Q + K * K) / a0];
  return { shelf, highpass };
}

// RBJ cookbook biquads, as [b0, b1, b2, a1, a2]
function bandpass(f0, q, fs) {
  const w = 2 * Math.PI * f0 / fs;
  const al = Math.sin(w) / (2 * q);
  const a0 = 1 + al;
  return [al / a0, 0, -al / a0, -2 * Math.cos(w) / a0, (1 - al) / a0];
}

function highpass(f0, fs) {
  const w = 2 * Math.PI * f0 / fs;
  const al = Math.sin(w) / Math.SQRT2;
  const c = Math.cos(w);
  const a0 = 1 + al;
  return [(1 + c) / 2 / a0, -(1 + c) / a0, (1 + c) / 2 / a0, -2 * c / a0, (1 - al) / a0];
}

function lowpass(f0, fs) {
  const w = 2 * Math.PI * f0 / fs;
  const al = Math.sin(w) / Math.SQRT2;
  const c = Math.cos(w);
  const a0 = 1 + al;
  return [(1 - c) / 2 / a0, (1 - c) / a0, (1 - c) / 2 / a0, -2 * c / a0, (1 - al) / a0];
}

// A high shelf of gainDb, written into out (it changes while a harsh moment comes and goes, so
// it makes no garbage)
function highShelf(f0, slope, gainDb, fs, out) {
  const A = Math.pow(10, gainDb / 40);
  const w = 2 * Math.PI * f0 / fs;
  const c = Math.cos(w);
  const al = Math.sin(w) / 2 * Math.sqrt((A + 1 / A) * (1 / slope - 1) + 2);
  const sq = 2 * Math.sqrt(A) * al;
  const a0 = (A + 1) - (A - 1) * c + sq;
  out[0] = A * ((A + 1) + (A - 1) * c + sq) / a0;
  out[1] = -2 * A * ((A - 1) + (A + 1) * c) / a0;
  out[2] = A * ((A + 1) + (A - 1) * c - sq) / a0;
  out[3] = 2 * ((A - 1) - (A + 1) * c) / a0;
  out[4] = ((A + 1) - (A - 1) * c - sq) / a0;
}

// A peaking EQ bell of gainDb, written into out (zero allocation on the audio thread)
function peaking(f0, q, gainDb, fs, out) {
  const A = Math.pow(10, gainDb / 40);
  const w = 2 * Math.PI * f0 / fs;
  const al = Math.sin(w) / (2 * q);
  const c = Math.cos(w);
  const a0 = 1 + al / A;
  out[0] = (1 + al * A) / a0;
  out[1] = -2 * c / a0;
  out[2] = (1 - al * A) / a0;
  out[3] = -2 * c / a0;
  out[4] = (1 - al / A) / a0;
}

// Whether every channel of an input holds only zeros (true for one with nothing connected)
function silent(channels) {
  for (let ch = 0; ch < channels.length; ch++) {
    const data = channels[ch];
    for (let i = 0; i < data.length; i++) if (data[i] !== 0) return false;
  }
  return true;
}

// k-th smallest of a[0..n) (Hoare quickselect, reorders a)
function select(a, n, k) {
  let lo = 0;
  let hi = n - 1;
  while (hi > lo) {
    const pivot = a[(lo + hi) >> 1];
    let i = lo;
    let j = hi;
    while (i <= j) {
      while (a[i] < pivot) i++;
      while (a[j] > pivot) j--;
      if (i <= j) {
        const t = a[i];
        a[i] = a[j];
        a[j] = t;
        i++;
        j--;
      }
    }
    if (k <= j) hi = j;
    else if (k >= i) lo = i;
    else break;
  }
  return a[k];
}

class LimitrDspProcessor extends AudioWorkletProcessor {
  constructor(options) {
    super();
    const fs = sampleRate;
    this.fs = fs;

    this.params = {
      guardEnabled: true,
      guardHeadroom: 4,
      guardMemory: 60,
      guardRatio: 10,
      guardKnee: 4,
      guardAttack: 5,
      guardHold: 150,
      guardRelease: 800,
      guardMaxReduction: 30,
      guardStartUnder: 0,
      strainedDb: 6,
      strainRaisedDb: 3,
      strainMemory: 30,
      levelEnabled: false,
      levelTarget: -23,
      levelMaxBoost: 6,
      levelMaxCut: 24,
      deharshEnabled: false,
      deharshMaxCut: 8,
      shoutEnabled: false,
      speechRoomDb: 0,
      speechRoomLevelDb: 0,
      speechRoomFade: 6,
      shoutAllow: 1.5,
      shoutMaxCut: 10,
      limiterEnabled: true,
      limiterCeiling: -1,
      limiterRelease: 80,
      postGainDb: 0
    };

    const initial = options && options.processorOptions && options.processorOptions.params;
    if (initial) this.applyParams(initial);

    const k = kWeighting(fs);
    this.kShelf = k.shelf;
    this.kHighpass = k.highpass;
    this.aRise = coeff(FAST_RISE_S, fs);
    this.aFall = coeff(FAST_FALL_S, fs);
    this.aMedium = coeff(MEDIUM_TAU_S, fs);
    this.aSlow = coeff(SLOW_TAU_S, fs);
    this.aDisplay = coeff(DISPLAY_TAU_S, fs);
    this.aLevelCut = coeff(LEVEL_CUT_TAU_S, fs);
    this.aLevelLift = coeff(LEVEL_LIFT_TAU_S, fs);
    this.aPost = coeff(POST_TAU_S, fs);
    this.aHeard = coeff(HEARD_TAU_S, fs);
    this.aSteady = coeff(STEADY_TAU_S, fs);
    this.aSteadyInSpike = coeff(STEADY_TAU_IN_SPIKE_S, fs);
    this.aNormal = 1 - Math.exp(-SUB_BLOCK_S / NORMAL_TAU_S);
    this.aShoutAttack = coeff(SHOUT_ATTACK_S, fs);
    this.aShoutRelease = coeff(SHOUT_RELEASE_S, fs);
    this.aGateRise = 1 - Math.exp(-SUB_BLOCK_S / RISE_GATE_TAU_S);

    this.guardDelay = Math.max(1, Math.round(fs * GUARD_LOOKAHEAD_MS / 1000));
    this.limDelay = Math.max(1, Math.round(fs * LIMITER_LOOKAHEAD_MS / 1000));
    this.subBlockLength = Math.round(fs * SUB_BLOCK_S);
    this.speechHigh = highpass(300, fs);
    this.speechLow = lowpass(3000, fs);
    this.speechState = new Float64Array(4);
    this.pulseLength = Math.round(fs * PULSE_FRAME_S);
    this.pulseFrames = new Float64Array(16);
    this.pulseSort = new Float64Array(16);
    this.pulseAcc = 0;
    this.pulseCount = 0;
    this.pulsePos = 0;
    this.speechFlags = new Uint8Array(SPEECH_OF_BLOCKS);
    this.speechHistory = new Uint8Array(MAX_BLOCKS);
    this.calmHistory = new Uint8Array(MAX_BLOCKS);
    this.centerSlots = new Int32Array(SPEECH_OF_BLOCKS).fill(-1);
    this.flagMomentary = new Float64Array(SPEECH_OF_BLOCKS);
    this.centerPos = 0;
    this.meterInterval = Math.round(fs * METER_INTERVAL_S);
    this.idleAfter = Math.round(fs * IDLE_AFTER_S);
    this.silentFor = 0;
    this.resting = false;

    // Harsh sound: detector bands on the mono sum (body, edge, pres, sibilance, boxy, low-body)
    // and the dynamic EQ stages they drive (high shelf, de-esser, boxy guard, clipping-grit tamer)
    this.bandBody = bandpass(300, 0.7, fs);
    this.bandEdgeHigh = highpass(2000, fs);
    this.bandEdgeLow = lowpass(Math.min(8000, fs * 0.45), fs);
    this.bandPresHigh = highpass(1000, fs);
    this.bandPresLow = lowpass(Math.min(4000, fs * 0.45), fs);
    this.bandSibHigh = highpass(Math.min(5500, fs * 0.4), fs);
    this.bandSibLow = lowpass(Math.min(11000, fs * 0.45), fs);
    this.bandBoxy = bandpass(BOXY_HZ, 1.5, fs);
    this.bandLowHigh = highpass(120, fs);
    this.bandLowLow = lowpass(280, fs);
    this.harshState = new Float64Array(20);
    this.harshAccPres = 0;
    this.harshAccSib = 0;
    this.harshAccBoxy = 0;
    this.harshAccLow = 0;
    this.subPres = 0;
    this.shortBlocks = new Float64Array(SHOUT_BLOCKS);
    this.shortBody = new Float64Array(SHOUT_BLOCKS);
    this.shortPres = new Float64Array(SHOUT_BLOCKS);
    this.aHarsh = 1 - Math.exp(-HARSH_EVERY / (HARSH_TAU_S * fs));
    this.aHarshRise = 1 - Math.exp(-HARSH_EVERY / (HARSH_RISE_S * fs));
    this.aHarshFall = 1 - Math.exp(-HARSH_EVERY / (HARSH_FALL_S * fs));
    this.aHarshLasts = 1 - Math.exp(-HARSH_EVERY / (HARSH_LASTS_S * fs));
    this.aShelfAttack = 1 - Math.exp(-HARSH_EVERY / (SHELF_ATTACK_S * fs));
    this.aShelfRelease = 1 - Math.exp(-HARSH_EVERY / (SHELF_RELEASE_S * fs));
    this.aShelfSpeechRelease = 1 - Math.exp(-HARSH_EVERY / (SHELF_SPEECH_RELEASE_S * fs));
    this.aSibAtt = 1 - Math.exp(-HARSH_EVERY / (SIB_ATT_S * fs));
    this.aSibRel = 1 - Math.exp(-HARSH_EVERY / (SIB_REL_S * fs));
    this.aWideAtt = 1 - Math.exp(-HARSH_EVERY / (WIDE_ATT_S * fs));
    this.aWideRel = 1 - Math.exp(-HARSH_EVERY / (WIDE_REL_S * fs));
    this.aDeessAtt = 1 - Math.exp(-HARSH_EVERY / (DEESS_ATT_S * fs));
    this.aDeessRel = 1 - Math.exp(-HARSH_EVERY / (DEESS_REL_S * fs));
    this.aBoxyEnv = 1 - Math.exp(-HARSH_EVERY / (BOXY_ENV_S * fs));
    this.aBoxyAtt = 1 - Math.exp(-HARSH_EVERY / (BOXY_ATT_S * fs));
    this.aBoxyRel = 1 - Math.exp(-HARSH_EVERY / (BOXY_REL_S * fs));
    this.aBiteAtt = 1 - Math.exp(-HARSH_EVERY / (BITE_ATT_S * fs));
    this.aBiteRel = 1 - Math.exp(-HARSH_EVERY / (BITE_REL_S * fs));
    this.shelf = new Float64Array(5);
    this.deess = new Float64Array(5);
    this.boxy = new Float64Array(5);
    this.bite = new Float64Array(5);
    this.harshBody = 0;
    this.harshEdge = 0;
    this.harshPres = 0;
    this.lastingBody = 0;
    this.lastingEdge = 0;
    this.sibEnv = 0;
    this.wideEnv = 0;
    this.boxyEnv = 0;
    this.lowEnv = 0;
    this.harshCount = 0;
    this.harshAccBody = 0;
    this.harshAccEdge = 0;
    this.harshFloor = 0;
    this.harshMaxCut = 0;
    this.subBody = 0;
    this.subEdge = 0;
    this.shelfCut = 0;
    this.shelfCutApplied = 0;
    this.shelfOn = false;
    this.shelf[0] = 1;
    this.deessCut = 0;
    this.deessCutApplied = 0;
    this.deessOn = false;
    this.deess[0] = 1;
    this.boxyCut = 0;
    this.boxyCutApplied = 0;
    this.boxyOn = false;
    this.boxy[0] = 1;
    this.biteCut = 0;
    this.biteCutApplied = 0;
    this.biteOn = false;
    this.bite[0] = 1;

    // Real-time scale-invariant de-clipper state (in-place on guardBuffers)
    this.aDeclipRms = coeff(DECLIP_RMS_S, fs);
    this.declipPeakDecay = Math.exp(-1 / (DECLIP_PEAK_DECAY_S * fs));
    this.declipConfDecay = Math.exp(-SUB_BLOCK_S / DECLIP_CONF_DECAY_S);
    this.aClipRate = 1 - Math.exp(-SUB_BLOCK_S / DECLIP_RATE_TAU_S);
    this.declipMinSmp = Math.max(3, Math.round(4 * fs / 48000));
    this.declipMaxSmp = Math.min(Math.max(16, this.guardDelay - DECLIP_SCAN_LAG - 24), Math.round(75 * fs / 48000));
    this.declipRms2 = new Float64Array(MAX_CHANNELS);
    this.declipRunPos = new Float64Array(MAX_CHANNELS);
    this.declipRunNeg = new Float64Array(MAX_CHANNELS);
    this.declipCeilPos = new Float64Array(MAX_CHANNELS);
    this.declipCeilNeg = new Float64Array(MAX_CHANNELS);
    this.declipConfPos = new Float64Array(MAX_CHANNELS);
    this.declipConfNeg = new Float64Array(MAX_CHANNELS);
    this.declipFlatLen = new Int32Array(MAX_CHANNELS);
    this.declipFlatSign = new Int32Array(MAX_CHANNELS);
    this.declipSkip = new Int32Array(MAX_CHANNELS);
    this.declipFlatRef = new Float64Array(MAX_CHANNELS);
    this.declipFlatSum = new Float64Array(MAX_CHANNELS);
    this.declipFlatDiff = new Float64Array(MAX_CHANNELS);
    this.declipPrimed = 0;
    this.clipEventsSub = 0;
    this.clipRate = 0;

    // 20 s ungated sub-block power (including pauses) for density-aware comfortable level
    this.allSubPower = new Float32Array(SHORT_BLOCKS);
    this.allPowerPos = 0;
    this.allPowerCount = 0;
    this.pauseBlocks = 0;

    // Momentary loudness of the last 4 × guardMemory seconds; block peaks of the faster readings
    // for the last 20 s (their crest only needs to be recent)
    this.momentaryHistory = new Float32Array(MAX_BLOCKS);
    this.momentaryPower = new Float32Array(MAX_BLOCKS);  // the same, as mean square, for the gate
    this.fastPeaks = new Float32Array(SHORT_BLOCKS);
    this.mediumPeaks = new Float32Array(SHORT_BLOCKS);
    this.scratch = new Float64Array(MAX_BLOCKS);
    this.scratchFast = new Float64Array(SHORT_BLOCKS);
    this.scratchMedium = new Float64Array(SHORT_BLOCKS);
    // The speech listened to lately, across videos (a reset keeps it): its momentary loudness
    this.longSpeech = new Float32Array(MAX_BLOCKS);
    this.longSpeechPos = 0;
    this.longSpeechCount = 0;
    this.lastSoundAt = 0;

    this.channels = 0;
    this.allocate(2);
    this.resetAnalysis();
    this.postLin = dbToLin(this.params.postGainDb);
    this.updateDerived();

    this.port.onmessage = (event) => {
      const data = event.data || {};
      if (data.type === 'config') {
        const startKey = this.startKey();
        this.applyParams(data.params || {});
        // Another preset's start: the level listened to before doesn't carry into it
        if (this.startKey() !== startKey) this.forgetCarry();
        this.updateDerived();
      } else if (data.type === 'reset') {
        this.resetAnalysis();
      } else if (data.type === 'shift' && Number.isFinite(data.db)) {
        this.shiftAnalysis(data.db);
      }
    };
  }

  applyParams(params) {
    for (const key of Object.keys(this.params)) {
      if (params[key] !== undefined) this.params[key] = params[key];
    }
  }

  allocate(channels) {
    this.channels = channels;
    this.kState = new Float64Array(Math.max(2, channels) * 4);
    this.guardBuffers = Array.from({ length: channels }, () => new Float32Array(this.guardDelay));
    this.limBuffers = Array.from({ length: channels }, () => new Float32Array(this.limDelay));
    this.stage1 = new Float64Array(channels);
    this.shelfState = new Float64Array(Math.max(2, channels) * 2);
    this.deessState = new Float64Array(Math.max(2, channels) * 2);
    this.boxyState = new Float64Array(Math.max(2, channels) * 2);
    this.biteState = new Float64Array(Math.max(2, channels) * 2);
    this.sources = new Array(channels).fill(null);
    this.noises = new Array(channels).fill(null);
    this.outs = new Array(channels).fill(null);
    this.silence = new Float32Array(128);
    this.guardWrite = 0;
    this.limWrite = 0;
    this.resetDeclipState();

    // Sliding-minimum deque over limDelay + 1 samples
    const cap = this.limDelay + 2;
    this.dqValue = new Float64Array(cap);
    this.dqIndex = new Float64Array(cap);
    this.dqHead = 0;
    this.dqTail = 0;
    this.dqCap = cap;
    this.sampleIndex = 0;

    this.boxBuffer = new Float64Array(this.limDelay).fill(1);
    this.boxPos = 0;
    this.limHold = 1;
  }

  resetDeclipState() {
    this.declipRms2.fill(0);
    this.declipRunPos.fill(0);
    this.declipRunNeg.fill(0);
    this.declipCeilPos.fill(0);
    this.declipCeilNeg.fill(0);
    this.declipConfPos.fill(0);
    this.declipConfNeg.fill(0);
    this.declipFlatLen.fill(0);
    this.declipFlatSign.fill(0);
    this.declipSkip.fill(0);
    this.declipFlatRef.fill(0);
    this.declipFlatSum.fill(0);
    this.declipFlatDiff.fill(0);
    this.declipPrimed = 0;
    this.clipEventsSub = 0;
    this.clipRate = 0;
  }

  // Forget what "normal" was: a new video, or the listener said so
  resetAnalysis() {
    // A new video starts no louder than the level listened to lately
    this.carryLow = this.longSpeechLevel();
    this.fast = 0;
    this.medium = 0;
    this.slow = 0;
    this.display = 0;
    this.subAccum = 0;
    this.subFastPeak = 0;
    this.subMediumPeak = 0;
    this.subCount = 0;
    this.subBlocks = [0, 0, 0, 0];
    this.subBlockPos = 0;
    this.subBlocksSeen = 0;
    this.shortBlocks.fill(0);
    this.shortPos = 0;
    this.shortSeen = 0;
    this.shoutTarget = 0;
    this.shoutGain = 0;
    this.shoutReleaseLeft = 0;
    this.shortBody.fill(0);
    this.shortPres.fill(0);
    this.usualTilt = STRAIN_DEFAULT_DB;
    this.tiltHeard = 0;
    this.strain = 0;
    this.fastNow = -Infinity;
    this.fastOver = -Infinity;
    this.historyPos = 0;
    this.historyCount = 0;
    this.blocksSinceLong = 0;
    this.familiar = null;
    this.normalMomentary = DEFAULT_NORMAL_DB;
    this.settled = DEFAULT_NORMAL_DB;
    this.normalLocked = false;
    this.provisional = false;
    this.soundHeard = 0;
    this.sinceStrained = Infinity;
    // From its very first block: until the first 100 ms are measured, the guard already defends
    // where the preset starts
    this.startLevel = this.startOf();
    this.believed = this.startLevel;
    this.beliefExtra = 0;
    this.speechRoom = 0;
    this.speechRoomLevel = 0;
    this.guardRoom = 0;
    this.speechLike = false;
    this.speechNow = false;
    this.pulse = 0;
    this.speechFlags.fill(0);
    this.speechFlagPos = 0;
    this.centerSlots.fill(-1);
    this.shortOver = 0;
    this.loudFor = 0;
    this.backFor = 0;
    this.jumpAge = 0;
    this.fastCrest = DEFAULT_FAST_CREST_DB;
    this.mediumCrest = DEFAULT_MEDIUM_CREST_DB;
    this.guardGain = 0;
    this.holdLeft = 0;
    this.lockReleaseLeft = 0;
    this.usualBalance = HARSH_DEFAULT_DB;
    this.balanceHeard = 0;
    this.allSubPower.fill(0);
    this.allPowerPos = 0;
    this.allPowerCount = 0;
    this.pauseBlocks = 0;
    this.resetDeclipState();
    this.levelGain = 0;
    this.levelTargetGain = 0;
    this.meterCountdown = 0;
    this.heard = 0;
    this.steady = 0;
    this.inSpike = false;
    this.spikePeak = 0;
    this.spikes = 0;
    this.lastSpikeDb = 0;
    this.maxSpikeDb = 0;
    this.lastSpikeAt = 0;
    this.inRaised = false;
    this.raisedCounted = false;
    this.raisedPeak = 0;
    this.raisedVoices = 0;
    this.maxRaisedDb = 0;
    this.limMin = 1;
    this.peakOut = 0;
  }

  // Where a new stream's believed normal starts: the comfortable level (`guardStartUnder` under
  // it), or the level listened to lately if that is lower, minus the headroom
  startOf() {
    const p = this.params;
    return Math.min(p.levelTarget - p.guardStartUnder, this.carryLow === null ? Infinity : this.carryLow) - p.guardHeadroom;
  }

  // What a new stream's starting threshold depends on
  startKey() {
    const p = this.params;
    return `${p.levelTarget}|${p.guardHeadroom}|${p.guardStartUnder}|${p.guardMemory}`;
  }

  forgetCarry() {
    this.carryLow = null;
    this.longSpeechCount = 0;
  }

  // The source got louder or quieter by `db` without the content changing (the site's volume)
  shiftAnalysis(db) {
    const n = Math.min(this.historyCount, MAX_BLOCKS);
    const power = Math.pow(10, db / 10);
    for (let i = 0; i < n; i++) {
      this.momentaryHistory[i] += db;
      this.momentaryPower[i] *= power;
    }
    const m = Math.min(this.historyCount, SHORT_BLOCKS);
    for (let i = 0; i < m; i++) {
      this.fastPeaks[i] += db;
      this.mediumPeaks[i] += db;
    }
    if (this.familiar !== null) this.familiar += db;
    this.normalMomentary += db;
    this.settled += db;
    this.believed += db;
    for (let i = 0; i < MAX_BLOCKS; i++) this.longSpeech[i] += db;
    if (this.carryLow !== null) this.carryLow += db;
    for (let i = 0; i < SHOUT_BLOCKS; i++) this.shortBlocks[i] *= power;
    for (let i = 0; i < SPEECH_OF_BLOCKS; i++) this.flagMomentary[i] += db;
    this.fast *= power;
    this.medium *= power;
    this.slow *= power;
    this.display *= power;
    for (let i = 0; i < SHORT_BLOCKS; i++) this.allSubPower[i] *= power;
    this.harshBody *= power;
    this.harshEdge *= power;
    this.harshPres *= power;
    this.lastingBody *= power;
    this.lastingEdge *= power;
    this.sibEnv *= power;
    this.wideEnv *= power;
    this.boxyEnv *= power;
    this.lowEnv *= power;
    const gain = dbToLin(db);
    for (let ch = 0; ch < MAX_CHANNELS; ch++) {
      this.declipRms2[ch] *= power;
      this.declipRunPos[ch] *= gain;
      this.declipRunNeg[ch] *= gain;
      this.declipCeilPos[ch] *= gain;
      this.declipCeilNeg[ch] *= gain;
      this.declipFlatRef[ch] *= gain;
      this.declipFlatSum[ch] *= gain;
      this.declipFlatDiff[ch] *= gain;
    }
  }

  updateDerived() {
    const p = this.params;
    this.aAttack = coeff(Math.max(0.1, p.guardAttack) / 1000, this.fs);
    this.aRelease = coeff(Math.max(10, p.guardRelease) / 1000, this.fs);
    this.aLockRelease = coeff(LOCK_RELEASE_TAU_S, this.fs);
    this.holdSamples = Math.round(Math.max(0, p.guardHold) / 1000 * this.fs);
    this.aLimRelease = coeff(Math.max(5, p.limiterRelease) / 1000, this.fs);
    this.slopeFactor = p.guardRatio > 1 ? 1 - 1 / p.guardRatio : 0;
    this.longBlocks = clamp(Math.round(4 * p.guardMemory / SUB_BLOCK_S), SHORT_BLOCKS, MAX_BLOCKS);
    this.postTarget = dbToLin(p.postGainDb);
    this.aSettled = 1 - Math.exp(-SUB_BLOCK_S / Math.max(1, p.guardMemory));
  }

  // The newest `take` blocks that pass the relative gate (BS.1770-4: more than 10 LU under the
  // window's mean loudness is not what the window is about: pauses, a game or music bed between
  // phrases). Their loudness goes to `scratch`; with `peaks`, the block peaks of the fast and
  // medium readings go to `scratchFast`/`scratchMedium` (only kept for the last 20 s). Returns
  // how many passed; the loudest block always does.
  gated(take, peaks) {
    const n = Math.min(this.historyCount, take, MAX_BLOCKS);
    let j = this.historyPos % MAX_BLOCKS;
    let sum = 0;
    for (let i = 0; i < n; i++) {
      j = j === 0 ? MAX_BLOCKS - 1 : j - 1;
      sum += this.momentaryPower[j];
    }
    const gate = msToLufs(sum / n) - RELATIVE_GATE_DB;
    let m = 0;
    j = this.historyPos % MAX_BLOCKS;
    for (let i = 0; i < n; i++) {
      j = j === 0 ? MAX_BLOCKS - 1 : j - 1;
      const v = this.momentaryHistory[j];
      if (v > gate) {
        this.scratch[m] = v;
        if (peaks) {
          this.scratchFast[m] = this.fastPeaks[j % SHORT_BLOCKS];
          this.scratchMedium[m] = this.mediumPeaks[j % SHORT_BLOCKS];
        }
        m++;
      }
    }
    return m;
  }

  // The level of the speech-like blocks of the last 1.5 s (their upper quartile), to start from
  seedLevel() {
    let sum = 0, count = 0;
    for (let i = 0; i < SPEECH_OF_BLOCKS; i++) {
      if (this.speechFlags[i]) { sum += Math.pow(10, (this.flagMomentary[i] + 0.691) / 10); count++; }
    }
    if (count === 0) return null;
    const gate = msToLufs(sum / count) - RELATIVE_GATE_DB;
    let m = 0;
    for (let i = 0; i < SPEECH_OF_BLOCKS; i++) {
      if (this.speechFlags[i] && this.flagMomentary[i] > gate) this.scratch[m++] = this.flagMomentary[i];
    }
    return m ? this.usualLevel(this.scratch, m) : null;
  }

  // Where the speech among the newest `take` blocks usually sits (gated as BS.1770-4), or null
  // with fewer than `need` speech blocks (`flags` picks which blocks count: all speech, or calm)
  speechLevel(take, need, flags = this.speechHistory) {
    const n = Math.min(this.historyCount, take, MAX_BLOCKS);
    let j = this.historyPos % MAX_BLOCKS;
    let sum = 0, count = 0;
    for (let i = 0; i < n; i++) {
      j = j === 0 ? MAX_BLOCKS - 1 : j - 1;
      if (flags[j]) { sum += this.momentaryPower[j]; count++; }
    }
    if (count < need) return null;
    const gate = msToLufs(sum / count) - RELATIVE_GATE_DB;
    let m = 0;
    j = this.historyPos % MAX_BLOCKS;
    for (let i = 0; i < n; i++) {
      j = j === 0 ? MAX_BLOCKS - 1 : j - 1;
      if (flags[j] && this.momentaryHistory[j] > gate) this.scratch[m++] = this.momentaryHistory[j];
    }
    return m ? this.usualLevel(this.scratch, m) : null;
  }

  // The level of the speech listened to lately, across videos (gated the same way), or null with
  // under 10 s of it
  longSpeechLevel() {
    if (this.longSpeechCount < SPEECH_LONG_BLOCKS) return null;
    const n = Math.min(this.longSpeechCount, this.longBlocks);
    let sum = 0;
    for (let i = 1; i <= n; i++) sum += Math.pow(10, (this.longSpeech[(this.longSpeechPos - i + MAX_BLOCKS) % MAX_BLOCKS] + 0.691) / 10);
    const gate = msToLufs(sum / n) - RELATIVE_GATE_DB;
    let m = 0;
    for (let i = 1; i <= n; i++) {
      const v = this.longSpeech[(this.longSpeechPos - i + MAX_BLOCKS) % MAX_BLOCKS];
      if (v > gate) this.scratch[m++] = v;
    }
    return m ? this.usualLevel(this.scratch, m) : null;
  }

  // Where the first n `values` usually sit (their upper quartile; reorders them)
  usualLevel(values, n) {
    return select(values, n, Math.min(n - 1, Math.floor(n * NORMAL_PERCENTILE)));
  }

  // Loudness bookkeeping, every 100 ms of audio
  onSubBlock(meanSquare, fastPeak, mediumPeak) {
    this.subBlocks[this.subBlockPos] = meanSquare;
    this.subBlockPos = (this.subBlockPos + 1) & 3;
    if (this.subBlocksSeen < 4) this.subBlocksSeen++;
    const momentary = msToLufs(
      (this.subBlocks[0] + this.subBlocks[1] + this.subBlocks[2] + this.subBlocks[3]) / this.subBlocksSeen
    );
    const p = this.params;

    // Speech: the last 400 ms pulse with syllables on the speech band
    const ps = this.pulseSort;
    for (let i = 0; i < 16; i++) {
      const v = this.pulseFrames[i];
      let j = i - 1;
      while (j >= 0 && ps[j] > v) { ps[j + 1] = ps[j]; j--; }
      ps[j + 1] = v;
    }
    this.pulse = 10 * Math.log10((ps[14] + 1e-20) / (ps[1] + 1e-20));
    this.speechLike = momentary > SILENCE_GATE_DB && this.pulse >= PULSE_DB;
    this.speechFlags[this.speechFlagPos] = this.speechLike ? 1 : 0;
    this.flagMomentary[this.speechFlagPos] = momentary;
    this.speechFlagPos = (this.speechFlagPos + 1) % SPEECH_OF_BLOCKS;
    let speechBlocks = 0;
    for (let i = 0; i < SPEECH_OF_BLOCKS; i++) speechBlocks += this.speechFlags[i];
    this.speechNow = speechBlocks >= SPEECH_NEED_BLOCKS;
    // Room for speech's emphasis, while the last second is mostly speech
    let lastSecond = 0;
    for (let i = 1; i <= 10; i++) lastSecond += this.speechFlags[(this.speechFlagPos - i + SPEECH_OF_BLOCKS) % SPEECH_OF_BLOCKS];
    const speechShare = clamp((lastSecond / 10 - SPEECH_ROOM_FROM) / (SPEECH_ROOM_FULL - SPEECH_ROOM_FROM), 0, 1);
    this.speechRoom = p.speechRoomDb * speechShare;
    this.speechRoomLevel = p.speechRoomLevelDb * speechShare;
    let stored = -1;

    // De-clipper rate (clips/sec per channel) and slow confidence decay when no clips occur
    const rateNow = this.clipEventsSub / (SUB_BLOCK_S * Math.max(1, this.channels));
    this.clipRate += (rateNow - this.clipRate) * this.aClipRate;
    this.clipEventsSub = 0;
    for (let ch = 0; ch < this.channels; ch++) {
      this.declipConfPos[ch] *= this.declipConfDecay;
      this.declipConfNeg[ch] *= this.declipConfDecay;
    }

    // Track 20 s of non-spike sub-blocks (including pauses) so hyper-dense brickwalled audio is
    // detected without yelling fits masquerading as dense calm talk. A pause joins once it turns
    // out short (up to 2 s: a breath, a gap between phrases): a paused player or a long silent
    // stretch says nothing about how dense the sound is, and would let it come back louder until
    // the history fills again
    if (msToLufs(meanSquare) <= SILENCE_GATE_DB) {
      this.pauseBlocks++;
    } else {
      if (this.pauseBlocks <= DENSE_PAUSE_BLOCKS) {
        for (let i = 0; i < this.pauseBlocks; i++) {
          this.allSubPower[this.allPowerPos] = 0;
          this.allPowerPos = (this.allPowerPos + 1) % SHORT_BLOCKS;
          if (this.allPowerCount < SHORT_BLOCKS) this.allPowerCount++;
        }
      }
      this.pauseBlocks = 0;
      if (!this.inSpike && !this.inRaised && (-this.guardGain - this.beliefExtra) < 1.5 && this.shoutGain > -1.5 &&
        (!this.normalLocked || momentary <= this.normalMomentary + DRIFT_DB)) {
        this.allSubPower[this.allPowerPos] = meanSquare;
        this.allPowerPos = (this.allPowerPos + 1) % SHORT_BLOCKS;
        if (this.allPowerCount < SHORT_BLOCKS) this.allPowerCount++;
      }
    }

    // The stream's usual balance, learned while it talks: for strain, from its speech, and not
    // while a strained voice is raised (at the talking level it learns on, or a wrong usual
    // balance would read as strain and stop its own learning). For harshness, from everything at
    // the talking level: speech or not (rain, a crowd or music that sounds all along is the
    // stream's usual sound), clipped or not, and while the shelf cuts too (a balance that stops
    // learning while it is cut holds itself there for good)
    this.shortBody[this.shortPos] = this.subBody;
    this.shortPres[this.shortPos] = this.subPres;
    if (this.subBody > 0) {
      const talking = this.normalLocked && Math.abs(momentary - this.normalMomentary) <= HARSH_LEARN_DB;
      if (talking && this.speechLike && (this.strain <= STRAIN_ALLOW_DB || !(this.shortOver > 0.5))) {
        const tilt = 10 * Math.log10((this.subPres + 1e-20) / (this.subBody + 1e-20));
        this.tiltHeard += SUB_BLOCK_S;
        const tauT = Math.min(HARSH_LEARN_TAU_S, Math.max(1, this.tiltHeard));
        this.usualTilt += (tilt - this.usualTilt) * (1 - Math.exp(-SUB_BLOCK_S / tauT));
      }
      if (talking) {
        const balance = 10 * Math.log10((this.subEdge + 1e-20) / (this.subBody + 1e-20));
        this.balanceHeard += SUB_BLOCK_S;
        const tau = Math.min(HARSH_LEARN_TAU_S, Math.max(1, this.balanceHeard));
        this.usualBalance += (balance - this.usualBalance) * (1 - Math.exp(-SUB_BLOCK_S / tau));
      }
      this.subBody = 0;
      this.subEdge = 0;
      this.subPres = 0;
    }

    if (momentary > SILENCE_GATE_DB) {
      const slot = this.historyPos % MAX_BLOCKS;
      this.momentaryHistory[slot] = momentary;
      this.momentaryPower[slot] = Math.pow(10, (momentary + 0.691) / 10);
      this.speechHistory[slot] = 0;
      this.calmHistory[slot] = 0;
      stored = slot;
      this.fastPeaks[this.historyPos % SHORT_BLOCKS] = msToLufs(fastPeak);
      this.mediumPeaks[this.historyPos % SHORT_BLOCKS] = msToLufs(mediumPeak);
      this.historyPos = (this.historyPos + 1) % (MAX_BLOCKS * SHORT_BLOCKS);
      if (this.historyCount < MAX_BLOCKS) this.historyCount++;

      if (this.historyCount >= MIN_BLOCKS_FOR_NORMAL) {
        const m = this.gated(SHORT_BLOCKS, true);
        const recentAll = this.usualLevel(this.scratch, m);
        this.fastCrest = clamp(this.usualLevel(this.scratchFast, m) - recentAll, 0, MAX_CREST_DB);
        this.mediumCrest = clamp(this.usualLevel(this.scratchMedium, m) - recentAll, 0, MAX_CREST_DB);
        // Little speech in the window: a normal learned from speech holds (a long pause, a stretch
        // of game or ambience), a provisional one still follows everything
        const recentSpeech = this.speechLevel(SHORT_BLOCKS, SPEECH_NEED_BLOCKS);
        const recent = recentSpeech !== null ? recentSpeech
          : !this.normalLocked || this.provisional ? recentAll : this.normalMomentary;

        const established = this.historyCount >= Math.min(this.longBlocks / 2, ESTABLISHED_BLOCKS);
        if (++this.blocksSinceLong >= LONG_EVERY_BLOCKS) {
          this.blocksSinceLong = 0;
          if (established) {
            const speech = this.speechLevel(this.longBlocks, SPEECH_LONG_BLOCKS);
            if (speech !== null) this.familiar = speech;
            else if (this.provisional) this.familiar = this.usualLevel(this.scratch, this.gated(this.longBlocks, false));
          }
        }
        const familiar = established && this.familiar !== null ? this.familiar : -Infinity;

        // Learned from speech once it is there; before that, after 5 s, provisionally from
        // everything, and the first speech re-seeds it at once
        const seed = this.speechNow && (!this.normalLocked || this.provisional) ? this.seedLevel() : null;
        if (seed !== null || (!this.normalLocked && this.historyCount >= NO_SPEECH_LOCK_BLOCKS)) {
          const level = seed !== null ? seed : recent;
          if (seed !== null && this.normalLocked) this.familiar = null;
          this.provisional = seed === null;
          this.normalMomentary = level;
          this.settled = level;
          this.loudFor = 0;
          this.backFor = 0;
          this.normalLocked = true;
          // A loud start was cut before normal was known: that cut is the steady one, not a spike,
          // and it is let go at once if the stream turns out to be at its normal
          this.steady = Math.max(this.steady, -this.guardGain);
          this.holdLeft = 0;
          this.lockReleaseLeft = Math.round(LOCK_RELEASE_S * this.fs);
          // A raised-voice cut was measured against the old normal too (a quiet intro's): it lets
          // go with the guard's, not over its own release
          if (seed !== null) this.shoutReleaseLeft = this.lockReleaseLeft;
        } else if (this.normalLocked) {
          // Drifts and returns to the familiar level are followed; a jump only after it has
          // lasted: 3 s while the stream is new (its first 20 s of sound) if the jump is big
          // (what came first, a quiet intro, a pause, the end of an ad, isn't a level to defend,
          // but a chime or a 2 s yell isn't the new normal either), 20 s until the familiar
          // level is known (a long quiet intro, then the voice; a yell early on), the preset's
          // memory after that. How new the stream was when the jump began is what counts. A
          // yell-sized jump starts over whenever the stream is back at normal for 2 s, so fits
          // of yelling with calm talk between them never add up; a big one doesn't (the voice's
          // pauses after an intro fall back to the intro's level). Rises are measured from the
          // level normal is defending, not from normal itself: following each step of a slow
          // rise would walk normal up a boom 3 dB at a time.
          const jump = recent > Math.max(this.settled, familiar) + DRIFT_DB;
          const big = recent >= this.settled + NEW_JUMP_DB;
          if (momentary <= this.normalMomentary + DRIFT_DB) {
            // Only speech is the talk coming back (ambience between phrases isn't)
            if (this.speechLike) {
              this.backFor += SUB_BLOCK_S;
              if (this.backFor >= RETURN_S && !big) this.loudFor = 0;
            }
          } else {
            this.backFor = 0;
          }
          let follow = !jump;
          if (!jump) {
            this.loudFor = Math.max(0, this.loudFor - SUB_BLOCK_S);
          } else {
            if (this.loudFor === 0) this.jumpAge = this.historyCount < SHORT_BLOCKS ? 0 : established ? 2 : 1;
            this.loudFor += SUB_BLOCK_S;
            const needed = this.jumpAge === 0 && big ? NEW_MEMORY_S
              : this.jumpAge < 2 ? Math.min(p.guardMemory, YOUNG_MEMORY_S) : p.guardMemory;
            follow = this.loudFor >= needed;
          }
          if (jump && follow) {
            this.normalMomentary = recent;
            this.settled = recent;
            this.loudFor = 0;
            // What was cut while the level arrived was no spike: let it go fast
            if (big && this.jumpAge === 0) this.lockReleaseLeft = Math.round(LOCK_RELEASE_S * this.fs);
          } else if (follow) {
            const defended = Math.max(this.settled, familiar);
            if (recent < this.normalMomentary && this.historyCount >= SHORT_BLOCKS && this.shortOver > -1) {
              // The window says quieter, the last 3 s don't: its lag, not a quieter stream
            } else if (this.historyCount < SHORT_BLOCKS || recent <= defended) {
              this.normalMomentary += (recent - this.normalMomentary) * this.aNormal;
            } else if (this.shortOver > 0 && this.shortOver <= RISE_GATE_DB) {
              // The stream itself is a little louder now, not bursting: a drift, followed slowly
              this.normalMomentary += (recent - this.normalMomentary) * this.aGateRise;
            } else {
              // Louder than the defended level: back up to it, then on over the preset's memory
              if (this.normalMomentary < defended) this.normalMomentary += (defended - this.normalMomentary) * this.aNormal;
              this.normalMomentary += (recent - this.normalMomentary) * this.aSettled;
            }
          }
          // The talk back at the defended level after a quiet stretch: a return, at once
          if (this.speechLike && momentary > this.settled - DRIFT_DB && this.normalMomentary < this.settled - 0.5) {
            this.normalMomentary = Math.min(this.settled, momentary);
            this.lockReleaseLeft = Math.round(LOCK_RELEASE_S * this.fs);
          }
          if (this.normalMomentary < familiar - FLOOR_DB) this.normalMomentary = familiar - FLOOR_DB;
          // The defended level learns freely while the stream is new; after that it rises only
          // with an accepted jump, and sinks to normal over the preset's memory (a quiet stretch
          // is followed at once, but coming back from it is a return, not a rise)
          if (this.historyCount < SHORT_BLOCKS) this.settled = this.normalMomentary;
          else if (this.normalMomentary < this.settled) this.settled += (this.normalMomentary - this.settled) * this.aSettled;
        }
      }
    }

    // A block counts as speech once the blocks around it are known: judged on the 1.5 s centred on it
    this.centerSlots[this.centerPos] = stored;
    this.centerPos = (this.centerPos + 1) % SPEECH_OF_BLOCKS;
    const half = (SPEECH_OF_BLOCKS - 1) >> 1;
    const centerSlot = this.centerSlots[(this.centerPos + SPEECH_OF_BLOCKS - 1 - half) % SPEECH_OF_BLOCKS];
    const centerFlag = this.speechFlags[(this.speechFlagPos + SPEECH_OF_BLOCKS - 1 - half) % SPEECH_OF_BLOCKS];
    if (centerSlot >= 0) {
      this.speechHistory[centerSlot] = centerFlag && speechBlocks >= SPEECH_NEED_BLOCKS ? 1 : 0;
      // Calm speech: speech, with no speech strained lately
      this.calmHistory[centerSlot] = this.speechHistory[centerSlot] && this.sinceStrained >= p.strainMemory ? 1 : 0;
      if (this.speechHistory[centerSlot]) {
        this.longSpeech[this.longSpeechPos] = this.momentaryHistory[centerSlot];
        this.longSpeechPos = (this.longSpeechPos + 1) % MAX_BLOCKS;
        if (this.longSpeechCount < MAX_BLOCKS) this.longSpeechCount++;
      }
    }

    // The last 3 s: their loudness (for a raised voice, below) and strain, the presence (1-4 kHz)
    // over the body (150-600 Hz) against the stream's usual tilt
    this.shortBlocks[this.shortPos] = meanSquare;
    this.shortPos = (this.shortPos + 1) % SHOUT_BLOCKS;
    if (this.shortSeen < SHOUT_BLOCKS) this.shortSeen++;
    let sum = 0, bodySum = 0, presSum = 0, soundBlocks = 0;
    for (let i = 0; i < SHOUT_BLOCKS; i++) {
      sum += this.shortBlocks[i];
      bodySum += this.shortBody[i];
      presSum += this.shortPres[i];
      if (this.shortBlocks[i] > STRAIN_SOUND_MS) soundBlocks++;
    }
    // (the stream's own tilt, with no fixed limit on it: under one, a stream that is bright all
    // along reads as strained whenever it gets lively, and loses the room its speech has)
    this.strain = bodySum > 0 ? 10 * Math.log10((presSum + 1e-20) / bodySum) - this.usualTilt : 0;
    // Speech strained in a raised voice, over the threshold the guard has defended so far (not one
    // this block's belief may raise, when normal has just been learned from a yell): nothing is
    // calm for a while
    if (this.speechLike && soundBlocks >= STRAIN_SOUND_BLOCKS && this.strain >= p.strainedDb &&
      momentary >= this.believed + p.guardHeadroom + p.strainRaisedDb) this.sinceStrained = 0;
    else this.sinceStrained += SUB_BLOCK_S;

    // The normal the guard defends: the stream's own, but louder than where the preset starts only
    // as far as what was heard makes it believable
    if (momentary > SILENCE_GATE_DB) {
      this.soundHeard += SUB_BLOCK_S;
      // After a long while of nothing playing, what was listened to before doesn't carry
      const now = Date.now();
      if (this.lastSoundAt && now - this.lastSoundAt > CARRY_IDLE_MS) this.forgetCarry();
      this.lastSoundAt = now;
    }
    const carry = this.carryLow === null ? Infinity : this.carryLow;
    const start = this.startOf();
    this.startLevel = start;
    if (!this.normalLocked) {
      this.believed = start;
    } else {
      // Calm speech at its own level at once, up to the level listened to lately (until a second
      // of it is in the history, the speech that seeds normal); the rest of a louder normal over time
      const w = 1 - Math.pow(2, -this.soundHeard / BELIEF_HALF_S);
      const slow = start + w * Math.max(0, this.normalMomentary - start);
      let calm = this.speechLevel(SHORT_BLOCKS, CALM_NEED_BLOCKS, this.calmHistory);
      if (calm === null && this.speechNow && this.sinceStrained >= p.strainMemory) calm = this.seedLevel();
      const before = this.believed;
      this.believed = Math.min(this.normalMomentary, Math.max(slow, calm === null ? -Infinity : Math.min(calm, carry)));
      // Believed louder at once: what the guard held is let go as fast as when normal is learned
      if (this.believed > before + DRIFT_DB) this.lockReleaseLeft = Math.round(LOCK_RELEASE_S * this.fs);
    }
    this.beliefExtra = Math.max(0, this.normalMomentary - this.believed);

    // The evener takes the stream down only as far as the guard lets it be loud. Hyper-compressed
    // brickwalled streams (tiny spread between talking peaks and 20 s mean loudness, or heavy
    // clipping) get a small density offset when already louder than the target.
    let densityOffset = 0;
    if (p.levelEnabled && this.normalLocked && this.allPowerCount >= DENSE_MIN_BLOCKS &&
      this.normalMomentary > p.levelTarget) {
      const normalPower = Math.pow(10, (this.normalMomentary + 0.691) / 10);
      let allSum = 0;
      for (let i = 0; i < this.allPowerCount; i++) {
        const v = this.allSubPower[i];
        allSum += v < normalPower ? v : normalPower;
      }
      const gap = this.normalMomentary - msToLufs(allSum / this.allPowerCount);
      const overScale = clamp((this.normalMomentary - p.levelTarget) / 3, 0, 1);
      const denseCut = clamp((DENSE_GAP_DB - gap) * 0.75, 0, DENSE_MAX_CUT_DB);
      const clipCut = p.deharshEnabled && denseCut > 0
        ? clamp((this.clipRate - 5) * 0.08, 0, DENSE_CLIP_CUT_DB)
        : 0;
      densityOffset = overScale * (denseCut + clipCut);
    }
    this.levelTargetGain = p.levelEnabled
      ? clamp((p.levelTarget - densityOffset) - Math.min(this.normalMomentary, this.believed + p.guardHeadroom + this.speechRoom), -p.levelMaxCut, p.levelMaxBoost)
      : 0;

    // A raised voice: the 3 s loudness over normal by more than the allowance comes off
    const shortTerm = msToLufs(sum / this.shortSeen);
    this.shortOver = shortTerm - this.normalMomentary;
    // ...and, so a burst's onset doesn't wait for the 3 s window, the last second over a higher
    // allowance. For the hold, only its blocks with sound in them count (a breath between shouts is
    // no calm talk), and a second of nothing keeps what it said before.
    const activeMs = Math.pow(10, (Math.max(SILENCE_GATE_DB, this.normalMomentary - SHOUT_ACTIVE_DB) + 0.691) / 10);
    let sum1 = 0, n1 = 0, sumAll = 0;
    for (let i = 1; i <= SHOUT_FAST_BLOCKS; i++) {
      const v = this.shortBlocks[(this.shortPos - i + SHOUT_BLOCKS) % SHOUT_BLOCKS];
      sumAll += v;
      if (v > activeMs) { sum1 += v; n1++; }
    }
    // The 3 s loudness still holds a burst for 3 s after it ended: the last second's sound, a
    // little over, says whether it still goes on. The onset reads the whole second, pauses and all
    // (a talker's pauses are part of their level).
    if (n1 > 0) this.fastNow = msToLufs(sum1 / n1) - this.normalMomentary;
    this.fastOver = msToLufs(sumAll / Math.min(SHOUT_FAST_BLOCKS, this.shortSeen)) - this.normalMomentary - SHOUT_FAST_EXTRA_DB;
    const strained = Math.min(STRAIN_CAP_DB, Math.max(0, this.strain - STRAIN_ALLOW_DB));
    const raised = Math.max(Math.min(this.shortOver + strained, this.fastNow + SHOUT_HOLD_DB), this.fastOver);
    this.shoutTarget = p.shoutEnabled && this.normalLocked
      ? -clamp(raised - p.shoutAllow - this.speechRoomLevel, 0, p.shoutMaxCut)
      : 0;
  }

  process(inputs, outputs) {
    const input = inputs[0] || [];
    const hiss = inputs[1] || [];
    const output = outputs[0];
    if (!output || output.length === 0) return true;

    const outChannels = Math.min(output.length, MAX_CHANNELS);
    if (outChannels !== this.channels) this.allocate(outChannels);

    if (silent(input) && silent(hiss)) {
      if (this.silentFor >= this.idleAfter) return this.rest(output);
      this.silentFor += output[0].length;
    } else {
      this.silentFor = 0;
      this.resting = false;
    }

    const p = this.params;
    const frames = output[0].length;
    const channels = this.channels;
    const inChannels = input.length;
    const hissChannels = hiss.length;
    // Read one by one: destructuring the arrays builds an iterator every block, garbage that the
    // audio thread has to collect
    const ks = this.kShelf;
    const kh = this.kHighpass;
    const s0 = ks[0], s1 = ks[1], s2 = ks[2], s3 = ks[3], s4 = ks[4];
    const h0 = kh[0], h1 = kh[1], h2 = kh[2], h3 = kh[3], h4 = kh[4];
    const kState = this.kState;
    const L = this.limDelay;

    // Each channel's source, hiss and output for the block (a missing source or hiss reads as
    // silence). The browser passes them in frozen arrays, which are slow to index sample by
    // sample: picked out once here, the worklet takes about a third less time.
    if (this.silence.length < frames) this.silence = new Float32Array(frames);
    const silence = this.silence;
    const sources = this.sources;
    const noises = this.noises;
    const outs = this.outs;
    for (let ch = 0; ch < channels; ch++) {
      sources[ch] = ch < inChannels ? input[ch] : (inChannels > 0 ? input[inChannels - 1] : silence);
      noises[ch] = ch < hissChannels ? hiss[ch] : (hissChannels > 0 ? hiss[hissChannels - 1] : silence);
      outs[ch] = output[ch];
    }
    // Stereo, which the engine always asks for, gets each channel's arrays and filter state in
    // locals: the same arithmetic in the same order, without a loop over the channels and its
    // lookups for every sample (about a tenth less time)
    const stereo = channels === 2;
    const srcL = sources[0];
    const srcR = stereo ? sources[1] : srcL;
    const noiseL = noises[0];
    const noiseR = stereo ? noises[1] : noiseL;
    const guardL = this.guardBuffers[0];
    const guardR = stereo ? this.guardBuffers[1] : guardL;
    const limL = this.limBuffers[0];
    const limR = stereo ? this.limBuffers[1] : limL;
    const outL = outs[0];
    const outR = stereo ? outs[1] : outL;
    let k0 = kState[0], k1 = kState[1], k2 = kState[2], k3 = kState[3];
    let k4 = kState[4], k5 = kState[5], k6 = kState[6], k7 = kState[7];
    const sph = this.speechHigh, spl = this.speechLow;
    const sp0 = sph[0], sp1 = sph[1], sp2 = sph[2], sp3 = sph[3], sp4 = sph[4];
    const sq0 = spl[0], sq1 = spl[1], sq2 = spl[2], sq3 = spl[3], sq4 = spl[4];
    const sst = this.speechState;
    let pz0 = sst[0], pz1 = sst[1], pz2 = sst[2], pz3 = sst[3];
    const pFrames = this.pulseFrames;
    const pLength = this.pulseLength;
    let pAcc = this.pulseAcc, pCount = this.pulseCount, pPos = this.pulsePos;
    // Only a preset that learns normal (the guard, the comfortable level, a raised voice) listens
    // for speech
    const speechOn = p.guardEnabled || p.levelEnabled || p.shoutEnabled;

    // Harsh sound: the detector reads the incoming sound (the guard's lookahead lets the dynamic
    // stages arrive in time), the filters work on what leaves the guard's delay line, and the
    // de-clipper repairs flat-tops in-place inside the guard delay line. Switched off, the
    // detector still runs until any cut in progress has let go.
    const harshMaxCut = p.deharshEnabled ? p.deharshMaxCut : 0;
    const anyHarshFilterOn = this.shelfOn || this.deessOn || this.boxyOn || this.biteOn;
    // (a raised voice reads its strain from the same bands)
    const harshOn = p.deharshEnabled || anyHarshFilterOn || p.shoutEnabled;
    const deharshExtraOn = p.deharshEnabled || this.deessOn || this.boxyOn || this.biteOn;
    const declipOn = p.deharshEnabled && this.guardDelay >= 128;
    // Loud enough to be harsh: within HARSH_LOUD_DB of the talking level, as mean square. These
    // and the band energies reach updateShelf() in fields: numbers passed to a call that isn't
    // inlined are boxed, garbage the audio thread has to collect.
    this.harshFloor = Math.pow(10, (this.normalMomentary + HARSH_LOUD_DB + 0.691) / 10);
    this.harshMaxCut = harshMaxCut;
    const bb = this.bandBody;
    const ebh = this.bandEdgeHigh;
    const ebl = this.bandEdgeLow;
    const bb0 = bb[0], bb2 = bb[2], bb3 = bb[3], bb4 = bb[4];
    const eh0 = ebh[0], eh1 = ebh[1], eh2 = ebh[2], eh3 = ebh[3], eh4 = ebh[4];
    const el0 = ebl[0], el1 = ebl[1], el2 = ebl[2], el3 = ebl[3], el4 = ebl[4];
    const hs = this.harshState;
    let t0 = hs[0], t1 = hs[1], t2 = hs[2], t3 = hs[3], t4 = hs[4], t5 = hs[5];
    let t6 = hs[6], t7 = hs[7], t8 = hs[8], t9 = hs[9];
    let t10 = hs[10], t11 = hs[11], t12 = hs[12], t13 = hs[13], t14 = hs[14];
    let t15 = hs[15], t16 = hs[16], t17 = hs[17], t18 = hs[18], t19 = hs[19];
    const pbh = this.bandPresHigh;
    const pbl = this.bandPresLow;
    const ph0 = pbh[0], ph1 = pbh[1], ph2 = pbh[2], ph3 = pbh[3], ph4 = pbh[4];
    const pl0 = pbl[0], pl1 = pbl[1], pl2 = pbl[2], pl3 = pbl[3], pl4 = pbl[4];
    const sbh = this.bandSibHigh;
    const sbl = this.bandSibLow;
    const sbh0 = sbh[0], sbh1 = sbh[1], sbh2 = sbh[2], sbh3 = sbh[3], sbh4 = sbh[4];
    const sbl0 = sbl[0], sbl1 = sbl[1], sbl2 = sbl[2], sbl3 = sbl[3], sbl4 = sbl[4];
    const bxb = this.bandBoxy;
    const bx0 = bxb[0], bx2 = bxb[2], bx3 = bxb[3], bx4 = bxb[4];
    const lbh = this.bandLowHigh;
    const lbl = this.bandLowLow;
    const lh0 = lbh[0], lh1 = lbh[1], lh2 = lbh[2], lh3 = lbh[3], lh4 = lbh[4];
    const ll0 = lbl[0], ll1 = lbl[1], ll2 = lbl[2], ll3 = lbl[3], ll4 = lbl[4];
    let accPres = this.harshAccPres;
    let accSib = this.harshAccSib;
    let accBoxy = this.harshAccBoxy;
    let accLow = this.harshAccLow;
    let harshCount = this.harshCount;
    let accBody = this.harshAccBody;
    let accEdge = this.harshAccEdge;
    const shelf = this.shelf;
    let shelfOn = this.shelfOn;
    let sh0 = shelf[0], sh1 = shelf[1], sh2 = shelf[2], sh3 = shelf[3], sh4 = shelf[4];
    const shelfState = this.shelfState;
    let q0 = shelfState[0], q1 = shelfState[1], q2 = shelfState[2], q3 = shelfState[3];
    const deess = this.deess;
    let deessOn = this.deessOn;
    let ds0 = deess[0], ds1 = deess[1], ds2 = deess[2], ds3 = deess[3], ds4 = deess[4];
    const deessState = this.deessState;
    let d0 = deessState[0], d1 = deessState[1], d2 = deessState[2], d3 = deessState[3];
    const boxy = this.boxy;
    let boxyOn = this.boxyOn;
    let by0 = boxy[0], by1 = boxy[1], by2 = boxy[2], by3 = boxy[3], by4 = boxy[4];
    const boxyState = this.boxyState;
    let b0 = boxyState[0], b1 = boxyState[1], b2 = boxyState[2], b3 = boxyState[3];
    const bite = this.bite;
    let biteOn = this.biteOn;
    let bt0 = bite[0], bt1 = bite[1], bt2 = bite[2], bt3 = bite[3], bt4 = bite[4];
    const biteState = this.biteState;
    let r0 = biteState[0], r1 = biteState[1], r2 = biteState[2], r3 = biteState[3];

    // Re-sum the box filter each block so floating-point drift can never accumulate
    let boxSum = 0;
    for (let j = 0; j < L; j++) boxSum += this.boxBuffer[j];

    // Speech's room is for its emphasis: it shrinks away once the sound climbs past where the
    // preset fades it, over the normal the guard defends (the onset of a yell, an alert or a raised
    // voice gets none of it, though speech came before; nor does a stream held because it isn't
    // believed this loud yet, such as one opening mid-yell)
    const climbing = msToLufs(this.medium * Math.pow(10, -this.mediumCrest / 10) + 1e-20) - this.believed;
    const room = this.speechRoom * clamp((p.speechRoomFade + SPEECH_ROOM_FADE_DB - climbing) / SPEECH_ROOM_FADE_DB, 0, 1);
    this.guardRoom = room;
    const threshold = this.believed + p.guardHeadroom + room;
    // Each reading minus the crest it normally has, as a power factor (hits also get their own,
    // smaller headroom)
    const fastScale = Math.pow(10, -(this.fastCrest - Math.max(0, p.guardHeadroom - HIT_HEADROOM_DB)) / 10);
    const mediumScale = Math.pow(10, -this.mediumCrest / 10);
    const kneeHalf = Math.max(0.01, p.guardKnee) / 2;
    const kneeWidth = kneeHalf * 2;
    // Loudness under the knee needs no reduction. Compared as mean square, it skips the per-sample
    // logarithm, the guard's biggest cost, whenever the guard is idle; the bound sits a hair under
    // the knee, so rounding can't make a sample take the other path.
    const kneeStartMs = Math.pow(10, (threshold - kneeHalf + 0.691) / 10) * (1 - KNEE_MARGIN);
    const maxReduction = p.guardMaxReduction;
    const slopeFactor = this.slopeFactor;
    const guardOn = p.guardEnabled;
    const limiterOn = p.limiterEnabled;
    // The ceiling follows the post gain as it is applied, and never goes past 0 dBFS
    const ceilLin = Math.min(1, dbToLin(p.limiterCeiling) * this.postLin);

    for (let i = 0; i < frames; i++) {
      // --- Fast loudness detector (K-weighted, channel-summed mean square) ---
      let ms = 0;
      if (stereo) {
        // Transposed direct form II, two cascaded biquads per channel
        const xl = srcL[i];
        const yl1 = s0 * xl + k0;
        k0 = s1 * xl - s3 * yl1 + k1;
        k1 = s2 * xl - s4 * yl1;
        const yl2 = h0 * yl1 + k2;
        k2 = h1 * yl1 - h3 * yl2 + k3;
        k3 = h2 * yl1 - h4 * yl2;
        const xr = srcR[i];
        const yr1 = s0 * xr + k4;
        k4 = s1 * xr - s3 * yr1 + k5;
        k5 = s2 * xr - s4 * yr1;
        const yr2 = h0 * yr1 + k6;
        k6 = h1 * yr1 - h3 * yr2 + k7;
        k7 = h2 * yr1 - h4 * yr2;
        ms += yl2 * yl2;
        ms += yr2 * yr2;
      } else {
        for (let ch = 0; ch < channels; ch++) {
          const x = sources[ch][i];
          const o = ch * 4;
          const y1 = s0 * x + kState[o];
          kState[o] = s1 * x - s3 * y1 + kState[o + 1];
          kState[o + 1] = s2 * x - s4 * y1;
          const y2 = h0 * y1 + kState[o + 2];
          kState[o + 2] = h1 * y1 - h3 * y2 + kState[o + 3];
          kState[o + 3] = h2 * y1 - h4 * y2;
          ms += y2 * y2;
        }
      }
      this.fast += (ms - this.fast) * (ms > this.fast ? this.aRise : this.aFall);
      this.medium += (ms - this.medium) * this.aMedium;
      this.slow += (ms - this.slow) * this.aSlow;
      this.display += (ms - this.display) * this.aDisplay;
      this.subAccum += ms;
      if (speechOn) {
        const xm = stereo ? (srcL[i] + srcR[i]) * 0.5 : sources[0][i];
        const a1 = sp0 * xm + pz0;
        pz0 = sp1 * xm - sp3 * a1 + pz1;
        pz1 = sp2 * xm - sp4 * a1;
        const a2 = sq0 * a1 + pz2;
        pz2 = sq1 * a1 - sq3 * a2 + pz3;
        pz3 = sq2 * a1 - sq4 * a2;
        pAcc += a2 * a2;
        if (++pCount === pLength) {
          pFrames[pPos] = pAcc;
          pPos = (pPos + 1) & 15;
          pAcc = 0;
          pCount = 0;
        }
      }

      // --- Harsh sound: body, edge, presence, sibilance, boxy and low-body energies ---
      if (harshOn) {
        let x;
        if (stereo) {
          x = (srcL[i] + srcR[i]) * 0.5;
        } else {
          x = 0;
          for (let ch = 0; ch < channels; ch++) x += sources[ch][i];
          x /= channels;
        }
        const body = bb0 * x + t0;
        t0 = -bb3 * body + t1;
        t1 = bb2 * x - bb4 * body;
        const e1 = eh0 * x + t2;
        t2 = eh1 * x - eh3 * e1 + t3;
        t3 = eh2 * x - eh4 * e1;
        const edge = el0 * e1 + t4;
        t4 = el1 * e1 - el3 * edge + t5;
        t5 = el2 * e1 - el4 * edge;
        const p1 = ph0 * x + t6;
        t6 = ph1 * x - ph3 * p1 + t7;
        t7 = ph2 * x - ph4 * p1;
        const pres = pl0 * p1 + t8;
        t8 = pl1 * p1 - pl3 * pres + t9;
        t9 = pl2 * p1 - pl4 * pres;
        accBody += body * body;
        accEdge += edge * edge;
        accPres += pres * pres;
        if (deharshExtraOn) {
          const sb1 = sbh0 * x + t10;
          t10 = sbh1 * x - sbh3 * sb1 + t11;
          t11 = sbh2 * x - sbh4 * sb1;
          const sib = sbl0 * sb1 + t12;
          t12 = sbl1 * sb1 - sbl3 * sib + t13;
          t13 = sbl2 * sb1 - sbl4 * sib;
          const bx = bx0 * x + t14;
          t14 = -bx3 * bx + t15;
          t15 = bx2 * x - bx4 * bx;
          const lo1 = lh0 * x + t16;
          t16 = lh1 * x - lh3 * lo1 + t17;
          t17 = lh2 * x - lh4 * lo1;
          const low = ll0 * lo1 + t18;
          t18 = ll1 * lo1 - ll3 * low + t19;
          t19 = ll2 * lo1 - ll4 * low;
          accSib += sib * sib;
          accBoxy += bx * bx;
          accLow += low * low;
        }
        if (++harshCount === HARSH_EVERY) {
          this.harshAccBody = accBody;
          this.harshAccEdge = accEdge;
          this.harshAccPres = accPres;
          this.harshAccSib = accSib;
          this.harshAccBoxy = accBoxy;
          this.harshAccLow = accLow;
          this.subPres += accPres;
          this.updateShelf();
          harshCount = 0;
          accBody = 0;
          accEdge = 0;
          accPres = 0;
          accSib = 0;
          accBoxy = 0;
          accLow = 0;
          shelfOn = this.shelfOn;
          sh0 = shelf[0]; sh1 = shelf[1]; sh2 = shelf[2]; sh3 = shelf[3]; sh4 = shelf[4];
          deessOn = this.deessOn;
          ds0 = deess[0]; ds1 = deess[1]; ds2 = deess[2]; ds3 = deess[3]; ds4 = deess[4];
          boxyOn = this.boxyOn;
          by0 = boxy[0]; by1 = boxy[1]; by2 = boxy[2]; by3 = boxy[3]; by4 = boxy[4];
          biteOn = this.biteOn;
          bt0 = bite[0]; bt1 = bite[1]; bt2 = bite[2]; bt3 = bite[3]; bt4 = bite[4];
        }
      }
      if (this.fast > this.subFastPeak) this.subFastPeak = this.fast;
      if (this.medium > this.subMediumPeak) this.subMediumPeak = this.medium;
      if (++this.subCount >= this.subBlockLength) {
        this.onSubBlock(this.subAccum / this.subCount, this.subFastPeak, this.subMediumPeak);
        this.subAccum = 0;
        this.subFastPeak = 0;
        this.subMediumPeak = 0;
        this.subCount = 0;
      }

      // --- Comfortable level: turns down within a second (at once while normal has just been
      // learned or the talk has come back to it), lifts slowly ---
      const levelStep = this.levelTargetGain - this.levelGain;
      this.levelGain += levelStep * (levelStep < 0 ? (this.lockReleaseLeft > 0 ? this.aLockRelease : this.aLevelCut) : this.aLevelLift);

      // --- Spike guard gain computer (dB domain) ---
      let target = 0;
      if (guardOn) {
        const hit = this.fast * fastScale;
        const onset = this.medium * mediumScale;
        const loudness = Math.max(hit, onset, this.slow);
        let reduction = 0;
        if (!(loudness > 1e-12 && loudness < kneeStartMs)) {
          const over = msToLufs(loudness) - threshold;
          if (over <= -kneeHalf) {
            reduction = 0;
          } else if (over < kneeHalf) {
            const t = over + kneeHalf;
            reduction = slopeFactor * t * t / (2 * kneeWidth);
          } else {
            reduction = slopeFactor * over;
          }
        }
        target = -(reduction < maxReduction ? reduction : maxReduction);
      }
      if (target < this.guardGain) {
        this.guardGain += (target - this.guardGain) * this.aAttack;
        this.holdLeft = this.holdSamples;
      } else if (this.holdLeft > 0) {
        this.holdLeft--;
      } else {
        this.guardGain += (target - this.guardGain) * (this.lockReleaseLeft > 0 ? this.aLockRelease : this.aRelease);
      }
      if (this.lockReleaseLeft > 0) this.lockReleaseLeft--;

      // Spike bookkeeping for the UI ("caught N spikes"), against the cut that's steady
      const reductionNow = -this.guardGain;
      this.heard += (reductionNow - this.heard) * this.aHeard;
      this.steady += (reductionNow - this.steady) * (this.inSpike ? this.aSteadyInSpike : this.aSteady);
      // What the guard cuts because the stream isn't believed this loud yet is no spike
      const steadyCut = Math.max(this.steady, this.beliefExtra);
      const aboveSteady = this.heard - steadyCut;
      if (!this.inSpike && this.normalLocked && reductionNow - steadyCut > SPIKE_START_DB) {
        this.inSpike = true;
        this.spikePeak = aboveSteady;
        this.spikes++;
        this.lastSpikeAt = currentTime;
      } else if (this.inSpike) {
        if (aboveSteady > this.spikePeak) this.spikePeak = aboveSteady;
        if (reductionNow - steadyCut < SPIKE_END_DB) {
          this.inSpike = false;
          this.lastSpikeDb = this.spikePeak;
          if (this.spikePeak > this.maxSpikeDb) this.maxSpikeDb = this.spikePeak;
        }
      }

      // A raised voice and the guard each say how much comes off: the larger cut wins, they never add
      this.shoutGain += (this.shoutTarget - this.shoutGain) * (this.shoutTarget < this.shoutGain ? this.aShoutAttack
        : this.shoutReleaseLeft > 0 ? this.aLockRelease : this.aShoutRelease);
      if (this.shoutReleaseLeft > 0) this.shoutReleaseLeft--;
      // A raised voice is caught too once its cut passes what a spike needs, until it is back under
      // 1 dB; not again if it began while the guard was catching a spike (the same yell)
      const raisedNow = -this.shoutGain;
      if (!this.inRaised) {
        if (raisedNow > SPIKE_START_DB) {
          this.inRaised = true;
          this.raisedCounted = !this.inSpike;
          if (this.raisedCounted) this.raisedVoices++;
          this.raisedPeak = raisedNow;
        }
      } else {
        if (raisedNow > this.raisedPeak) this.raisedPeak = raisedNow;
        if (raisedNow < SPIKE_END_DB) this.endRaised();
      }
      const stage1Gain = dbToLin((this.shoutGain < this.guardGain ? this.shoutGain : this.guardGain) + this.levelGain);
      this.postLin += (this.postTarget - this.postLin) * this.aPost;
      const post = this.postLin;

      // --- Guard delay line (with in-place de-clipping), dynamic harshness filters, hiss, post gain ---
      const gw = this.guardWrite;
      let peak = 0;
      let vl = 0;
      let vr = 0;
      if (declipOn && this.declipPrimed < 160) this.declipPrimed++;
      if (stereo) {
        let dl = guardL[gw];
        guardL[gw] = srcL[i];
        let dr = guardR[gw];
        guardR[gw] = srcR[i];
        if (declipOn && this.declipPrimed >= 160) {
          this.declipStep(guardL, 0, gw);
          this.declipStep(guardR, 1, gw);
        }
        if (shelfOn) {
          // Transposed direct form II
          const wl = sh0 * dl + q0;
          q0 = sh1 * dl - sh3 * wl + q1;
          q1 = sh2 * dl - sh4 * wl;
          dl = wl;
          const wr = sh0 * dr + q2;
          q2 = sh1 * dr - sh3 * wr + q3;
          q3 = sh2 * dr - sh4 * wr;
          dr = wr;
        }
        if (deessOn) {
          const wl = ds0 * dl + d0;
          d0 = ds1 * dl - ds3 * wl + d1;
          d1 = ds2 * dl - ds4 * wl;
          dl = wl;
          const wr = ds0 * dr + d2;
          d2 = ds1 * dr - ds3 * wr + d3;
          d3 = ds2 * dr - ds4 * wr;
          dr = wr;
        }
        if (boxyOn) {
          const wl = by0 * dl + b0;
          b0 = by1 * dl - by3 * wl + b1;
          b1 = by2 * dl - by4 * wl;
          dl = wl;
          const wr = by0 * dr + b2;
          b2 = by1 * dr - by3 * wr + b3;
          b3 = by2 * dr - by4 * wr;
          dr = wr;
        }
        if (biteOn) {
          const wl = bt0 * dl + r0;
          r0 = bt1 * dl - bt3 * wl + r1;
          r1 = bt2 * dl - bt4 * wl;
          dl = wl;
          const wr = bt0 * dr + r2;
          r2 = bt1 * dr - bt3 * wr + r3;
          r3 = bt2 * dr - bt4 * wr;
          dr = wr;
        }
        vl = (dl * stage1Gain + noiseL[i]) * post;
        const al = vl < 0 ? -vl : vl;
        if (al > peak) peak = al;
        vr = (dr * stage1Gain + noiseR[i]) * post;
        const ar = vr < 0 ? -vr : vr;
        if (ar > peak) peak = ar;
      } else {
        for (let ch = 0; ch < channels; ch++) {
          const buf = this.guardBuffers[ch];
          let delayed = buf[gw];
          buf[gw] = sources[ch][i];
          if (declipOn && this.declipPrimed >= 160) this.declipStep(buf, ch, gw);
          if (shelfOn) {
            const o = ch * 2;
            const w = sh0 * delayed + shelfState[o];
            shelfState[o] = sh1 * delayed - sh3 * w + shelfState[o + 1];
            shelfState[o + 1] = sh2 * delayed - sh4 * w;
            delayed = w;
          }
          if (deessOn) {
            const o = ch * 2;
            const w = ds0 * delayed + deessState[o];
            deessState[o] = ds1 * delayed - ds3 * w + deessState[o + 1];
            deessState[o + 1] = ds2 * delayed - ds4 * w;
            delayed = w;
          }
          if (boxyOn) {
            const o = ch * 2;
            const w = by0 * delayed + boxyState[o];
            boxyState[o] = by1 * delayed - by3 * w + boxyState[o + 1];
            boxyState[o + 1] = by2 * delayed - by4 * w;
            delayed = w;
          }
          if (biteOn) {
            const o = ch * 2;
            const w = bt0 * delayed + biteState[o];
            biteState[o] = bt1 * delayed - bt3 * w + biteState[o + 1];
            biteState[o + 1] = bt2 * delayed - bt4 * w;
            delayed = w;
          }
          const v = (delayed * stage1Gain + noises[ch][i]) * post;
          this.stage1[ch] = v;
          const a = v < 0 ? -v : v;
          if (a > peak) peak = a;
        }
      }
      this.guardWrite = gw + 1 === this.guardDelay ? 0 : gw + 1;

      // --- Brickwall limiter: required gain -> sliding min -> release -> box smoothing ---
      const required = limiterOn && peak > ceilLin ? ceilLin / peak : 1;
      const n = this.sampleIndex++;
      while (this.dqTail !== this.dqHead) {
        const back = this.dqTail === 0 ? this.dqCap - 1 : this.dqTail - 1;
        if (this.dqValue[back] >= required) this.dqTail = back;
        else break;
      }
      this.dqValue[this.dqTail] = required;
      this.dqIndex[this.dqTail] = n;
      this.dqTail = this.dqTail + 1 === this.dqCap ? 0 : this.dqTail + 1;
      while (this.dqIndex[this.dqHead] < n - L) {
        this.dqHead = this.dqHead + 1 === this.dqCap ? 0 : this.dqHead + 1;
      }
      const held = this.dqValue[this.dqHead];
      const released = this.limHold + (1 - this.limHold) * this.aLimRelease;
      this.limHold = held < released ? held : released;
      boxSum += this.limHold - this.boxBuffer[this.boxPos];
      this.boxBuffer[this.boxPos] = this.limHold;
      this.boxPos = this.boxPos + 1 === L ? 0 : this.boxPos + 1;
      const limGain = boxSum / L;
      if (limGain < this.limMin) this.limMin = limGain;

      // --- Limiter delay line -> output ---
      const lw = this.limWrite;
      if (stereo) {
        const ol = limL[lw] * limGain;
        limL[lw] = vl;
        outL[i] = ol;
        const al = ol < 0 ? -ol : ol;
        if (al > this.peakOut) this.peakOut = al;
        const or = limR[lw] * limGain;
        limR[lw] = vr;
        outR[i] = or;
        const ar = or < 0 ? -or : or;
        if (ar > this.peakOut) this.peakOut = ar;
      } else {
        for (let ch = 0; ch < channels; ch++) {
          const buf = this.limBuffers[ch];
          const outSample = buf[lw] * limGain;
          buf[lw] = this.stage1[ch];
          outs[ch][i] = outSample;
          const a = outSample < 0 ? -outSample : outSample;
          if (a > this.peakOut) this.peakOut = a;
        }
      }
      this.limWrite = lw + 1 === L ? 0 : lw + 1;
    }
    if (stereo) {
      kState[0] = k0; kState[1] = k1; kState[2] = k2; kState[3] = k3;
      kState[4] = k4; kState[5] = k5; kState[6] = k6; kState[7] = k7;
      shelfState[0] = q0; shelfState[1] = q1; shelfState[2] = q2; shelfState[3] = q3;
      deessState[0] = d0; deessState[1] = d1; deessState[2] = d2; deessState[3] = d3;
      boxyState[0] = b0; boxyState[1] = b1; boxyState[2] = b2; boxyState[3] = b3;
      biteState[0] = r0; biteState[1] = r1; biteState[2] = r2; biteState[3] = r3;
    }
    sst[0] = pz0; sst[1] = pz1; sst[2] = pz2; sst[3] = pz3;
    this.pulseAcc = pAcc;
    this.pulseCount = pCount;
    this.pulsePos = pPos;
    hs[0] = t0; hs[1] = t1; hs[2] = t2; hs[3] = t3; hs[4] = t4; hs[5] = t5;
    hs[6] = t6; hs[7] = t7; hs[8] = t8; hs[9] = t9;
    hs[10] = t10; hs[11] = t11; hs[12] = t12; hs[13] = t13; hs[14] = t14;
    hs[15] = t15; hs[16] = t16; hs[17] = t17; hs[18] = t18; hs[19] = t19;
    this.harshAccPres = accPres;
    this.harshAccSib = accSib;
    this.harshAccBoxy = accBoxy;
    this.harshAccLow = accLow;
    this.harshCount = harshCount;
    this.harshAccBody = accBody;
    this.harshAccEdge = accEdge;

    // Any extra output channels beyond MAX_CHANNELS stay silent
    for (let ch = channels; ch < output.length; ch++) output[ch].fill(0);

    this.postMeters(frames);
    return true;
  }

  // Per-sample scale-invariant de-clipper running in-place on guardBuffers[ch], DECLIP_SCAN_LAG
  // samples behind gw (so exit slopes are already written while playback is >900 samples away).
  declipStep(buf, ch, gw) {
    const D = this.guardDelay;
    let p = gw - DECLIP_SCAN_LAG;
    if (p < 0) p += D;
    const pPrev = p === 0 ? D - 1 : p - 1;
    const v = buf[p];
    const vPrev = buf[pPrev];

    let rms2 = this.declipRms2[ch];
    rms2 += (v * v - rms2) * this.aDeclipRms;
    this.declipRms2[ch] = rms2;

    let rp = this.declipRunPos[ch] * this.declipPeakDecay;
    if (v > rp) rp = v;
    this.declipRunPos[ch] = rp;
    let rn = this.declipRunNeg[ch] * this.declipPeakDecay;
    if (-v > rn) rn = -v;
    this.declipRunNeg[ch] = rn;

    const skip = this.declipSkip[ch];
    if (skip > 0) {
      this.declipSkip[ch] = skip - 1;
      return;
    }

    const flatLen = this.declipFlatLen[ch];
    let dv = v - vPrev;
    if (dv < 0) dv = -dv;

    if (flatLen === 0) {
      const av = v < 0 ? -v : v;
      const runMax = v >= 0 ? rp : rn;
      if (av > 0.015 && av * av > 3.24 * rms2 && av >= 0.72 * runMax && dv < 0.028 * av) {
        const sign = v > 0 ? 1 : -1;
        this.declipFlatSign[ch] = sign;
        this.declipFlatRef[ch] = av;
        this.declipFlatLen[ch] = 2;
        this.declipFlatSum[ch] = sign * (vPrev + v);
        this.declipFlatDiff[ch] = dv;
      }
      return;
    }

    const sign = this.declipFlatSign[ch];
    const ref = this.declipFlatRef[ch];
    const sv = sign * v;
    if (sv > 0.93 * ref && sv < 1.07 * ref && dv < 0.034 * ref && flatLen < this.declipMaxSmp) {
      this.declipFlatLen[ch] = flatLen + 1;
      this.declipFlatSum[ch] += sv;
      this.declipFlatDiff[ch] += dv;
      return;
    }

    this.declipFlatLen[ch] = 0;
    if (flatLen < this.declipMinSmp) return;

    const meanLvl = this.declipFlatSum[ch] / flatLen;
    const innerDiff = this.declipFlatDiff[ch] / (flatLen - 1);
    const runMax = sign > 0 ? rp : rn;
    if (meanLvl < 0.76 * runMax) return;

    // Step past Opus corner ringing onto clean entry/exit slopes
    let aOff = flatLen;
    for (let s = 0; s < 6; s++) {
      let idx = p - aOff;
      if (idx < 0) idx += D;
      if (sign * buf[idx] <= 0.88 * meanLvl) break;
      aOff++;
    }
    let bOff = -1;
    for (let s = 0; s < 6; s++) {
      let idx = p + bOff;
      if (idx < 0) idx += D;
      else if (idx >= D) idx -= D;
      if (sign * buf[idx] <= 0.88 * meanLvl) break;
      bOff++;
    }

    let iA = p - aOff;
    if (iA < 0) iA += D;
    let iA4 = iA - 4;
    if (iA4 < 0) iA4 += D;
    let iB = p + bOff;
    if (iB < 0) iB += D;
    else if (iB >= D) iB -= D;
    let iB4 = iB + 4;
    if (iB4 >= D) iB4 -= D;

    const y0 = buf[iA];
    const y1 = buf[iB];
    const m0 = (y0 - buf[iA4]) * 0.25;
    const m1 = (buf[iB4] - y1) * 0.25;
    const slopeIn = sign * m0;
    const slopeOut = sign * m1;
    const minSide = slopeIn < -slopeOut ? slopeIn : -slopeOut;
    const cornerSlope = 0.5 * (slopeIn - slopeOut);
    // Both entry and exit corners must be steep relative to plateau flatness, rejecting both
    // smooth sine/vowel crests and asymmetric sawtooth waves
    if (!(slopeIn > 0.020 * meanLvl && slopeOut < -0.020 * meanLvl &&
      minSide > 2.2 * (innerDiff + 1e-6) && cornerSlope > 3.5 * (innerDiff + 1e-6))) return;

    // A clipped top has corners: at each end, most of the slope it arrives or leaves with turns
    // within two samples. A rounded crest (a held vowel, a sung note, the peak of any peaky wave
    // that was never clipped) passes the test above too, but turns gradually, and is left alone.
    let q = p - flatLen - 3;
    if (q < 0) q += D;
    let w0 = sign * buf[q];
    let d0 = 0;
    let d1 = 0;
    let slopeUp = 0;
    let slopeDown = 0;
    let turnIn = 0;
    let turnOut = 0;
    for (let k = 0, last = flatLen + 5; k <= last; k++) {
      if (++q >= D) q -= D;
      const w1 = sign * buf[q];
      const d = w1 - w0;
      w0 = w1;
      if (k < 2) {
        slopeUp += d;
      } else {
        const turn = d0 - d;
        if (2 * k <= flatLen + 7) {
          if (turn > turnIn) turnIn = turn;
        } else if (turn > turnOut) {
          turnOut = turn;
        }
        if (k === flatLen + 3 || k === flatLen + 4) slopeDown -= d;
      }
      d0 = d1;
      d1 = d;
    }
    if (!(slopeUp > 0 && slopeDown > 0 && turnIn >= DECLIP_CORNER * slopeUp && turnOut >= DECLIP_CORNER * slopeDown)) return;

    // Track per-polarity clip ceiling and require recurring tightly-clustered flat-tops
    let ceil = sign > 0 ? this.declipCeilPos[ch] : this.declipCeilNeg[ch];
    let conf = sign > 0 ? this.declipConfPos[ch] : this.declipConfNeg[ch];
    if (conf < 1.5) {
      ceil = meanLvl;
      conf += 1;
    } else if (Math.abs(meanLvl - ceil) < 0.09 * ceil) {
      ceil = ceil * 0.92 + meanLvl * 0.08;
      conf = conf < 30 ? conf + 1 : 30;
    } else if (meanLvl > ceil * 1.09) {
      ceil = ceil * 0.7 + meanLvl * 0.3;
      conf = conf * 0.6;
    }
    if (sign > 0) {
      this.declipCeilPos[ch] = ceil;
      this.declipConfPos[ch] = conf;
    } else {
      this.declipCeilNeg[ch] = ceil;
      this.declipConfNeg[ch] = conf;
    }

    if (conf < DECLIP_MIN_CONF || Math.abs(meanLvl - ceil) >= 0.11 * ceil) return;

    // Constrained cubic Hermite arch reconstruction + smooth tanh peak ceiling
    const L = aOff + bOff + 1;
    if (L < 3) return;
    const span = L - 1;
    const maxSl = 0.12 * meanLvl;
    const cm0 = clamp(m0, -maxSl, maxSl) * span;
    const cm1 = clamp(m1, -maxSl, maxSl) * span;
    const knee = 1.55 * meanLvl;
    const headroom = 0.35 * meanLvl;
    for (let k = 1; k < span; k++) {
      const t = k / span;
      const t2 = t * t;
      const t3 = t2 * t;
      let val = (2 * t3 - 3 * t2 + 1) * y0 + (t3 - 2 * t2 + t) * cm0 + (-2 * t3 + 3 * t2) * y1 + (t3 - t2) * cm1;
      const over = sign * val - knee;
      if (over > 0) val = sign * (knee + headroom * Math.tanh(over / headroom));
      let idx = iA + k;
      if (idx >= D) idx -= D;
      // A repair only ever raises a sample: where the arch would pass under the sound, the sound stays
      if (sign * val > sign * buf[idx]) buf[idx] = val;
    }
    this.clipEventsSub++;
    if (bOff >= 0) this.declipSkip[ch] = bOff + 1;
  }

  // Every HARSH_EVERY samples: update the dynamic harshness shelf, the lookahead de-esser,
  // the boxy guard and the clipping-grit tamer
  updateShelf() {
    const body = this.harshAccBody;
    const edge = this.harshAccEdge;
    const pres = this.harshAccPres;
    const sib = this.harshAccSib;
    const bx = this.harshAccBoxy;
    const lo = this.harshAccLow;
    const maxCut = this.harshMaxCut;
    const bNow = body / HARSH_EVERY;
    const eNow = edge / HARSH_EVERY;
    const pNow = pres / HARSH_EVERY;
    const sNow = sib / HARSH_EVERY;
    const xNow = bx / HARSH_EVERY;
    const lNow = lo / HARSH_EVERY;

    // Calm talk that nothing is holding down: there the edge reading falls fast and the shelf lets
    // go fast, so a bright consonant doesn't dull the vowel after it. In a yell or a raised voice
    // both stay slow: a shelf that let go between two syllables would have to catch each one again.
    const calm = this.speechLike && this.shortOver < HARSH_CALM_OVER_DB && this.strain < this.params.strainedDb;
    const calmFree = calm && this.guardGain > -1 && this.shoutGain > -1;

    this.harshBody += (bNow - this.harshBody) * this.aHarsh;
    this.harshEdge += (eNow - this.harshEdge) * (eNow > this.harshEdge ? this.aHarshRise : calmFree ? this.aHarshFall : this.aHarsh);
    this.harshPres += (pNow - this.harshPres) * this.aHarsh;
    this.lastingBody += (bNow - this.lastingBody) * this.aHarshLasts;
    this.lastingEdge += (eNow - this.lastingEdge) * this.aHarshLasts;
    this.subBody += body;
    this.subEdge += edge;

    const wNow = bNow + pNow;
    this.sibEnv += (sNow - this.sibEnv) * (sNow > this.sibEnv ? this.aSibAtt : this.aSibRel);
    this.wideEnv += (wNow - this.wideEnv) * (wNow > this.wideEnv ? this.aWideAtt : this.aWideRel);
    this.boxyEnv += (xNow - this.boxyEnv) * this.aBoxyEnv;
    this.lowEnv += (lNow - this.lowEnv) * this.aBoxyEnv;

    let shelfTarget = 0;
    let deessTarget = 0;
    let boxyTarget = 0;
    let biteTarget = 0;

    if (maxCut > 0 && this.normalLocked) {
      // 1) Fast lookahead split-band de-esser (5.5-11 kHz -> 7.2 kHz bell):
      //    catches stabbing sibilants without waiting for the 200 ms slow meter or 1 s lasting gate.
      //    Requires BOTH sibilant spectral prominence (sib > wide + 4 dB) AND loudness relative to
      //    the stream's talking level (normalMomentary), so quiet sounds and polite sibilants pass.
      const sibDb = 10 * Math.log10(this.sibEnv + 1e-20);
      const wideDb = 10 * Math.log10(this.wideEnv + 1e-20);
      const sibLufs = -0.691 + 10 * Math.log10(2 * this.sibEnv + 1e-20);
      const overWide = sibDb - wideDb - DEESS_OVER_WIDE_DB;
      const overNorm = sibLufs - this.normalMomentary - DEESS_OVER_NORM_DB;
      if (overWide > 0 && overNorm > 0) {
        const wCut = overWide * DEESS_WIDE_RATIO;
        const nCut = overNorm * DEESS_NORM_RATIO;
        deessTarget = Math.min(maxCut, wCut < nCut ? wCut : nCut);
      }

      // 2) Broadband edge harshness (2-8 kHz high-shelf), against the stream's own usual balance:
      //    a stream that is bright all along keeps its tone (no absolute limit: that dulled a bright
      //    streamer's normal talk, and a tone to change is the equalizer's). When calm speech that
      //    nothing is holding down has a pure high-band sibilant (most of its 2-8 kHz edge is
      //    5.5-11 kHz), let the fast lookahead de-esser handle it cleanly instead of dragging the
      //    broadband 2 kHz shelf onto the next vowel. A shout that comes in on an "s" still reads
      //    as calm for a moment (its last 3 s were), but the guard holds it: there the shelf acts.
      if (this.slow >= this.harshFloor) {
        const anchor = this.usualBalance;
        const balance = 10 * Math.log10((this.harshEdge + 1e-20) / (this.harshBody + 1e-20));
        const lasting = 10 * Math.log10((this.lastingEdge + 1e-20) / (this.lastingBody + 1e-20));
        const excess = balance - anchor - HARSH_ALLOW_DB;
        const pureSib = calmFree && (deessTarget > 0.5 || this.deessCut > 0.5) && this.sibEnv > 0.45 * this.harshEdge;
        if (!pureSib && excess > 0 && (!calm || lasting - anchor - HARSH_ALLOW_DB >= HARSH_LASTS_DB ||
          excess >= HARSH_AT_ONCE_DB)) {
          shelfTarget = Math.min(maxCut, excess * HARSH_RATIO);
        }

        // 3) Boxy proximity-mud guard (~500 Hz): only engages on a genuine 400-650 Hz resonant
        //    hump towering above BOTH 120-280 Hz low body AND 1-4 kHz presence
        const boxyDb = 10 * Math.log10(this.boxyEnv + 1e-20);
        const lowDb = 10 * Math.log10(this.lowEnv + 1e-20);
        const presDb = 10 * Math.log10(this.harshPres + 1e-20);
        const overLow = boxyDb - lowDb - BOXY_OVER_LOW_DB;
        const overPres = boxyDb - presDb - BOXY_OVER_PRES_DB;
        if (overLow > 0 && overPres > 0) {
          const boxyCap = Math.min(BOXY_MAX_CAP_DB, maxCut * 0.5);
          boxyTarget = Math.min(boxyCap, Math.min(overLow * 1.6, overPres * 0.9));
        }

        // 4) Clipping-grit tamer (~2.8 kHz): gently smooths the midrange buzz of active clipping
        if (this.clipRate >= 6) biteTarget = Math.min(BITE_CLIP_MAX_DB, maxCut * 0.3, (this.clipRate - 6) * 0.08);
      }
    }

    // Shelf smoothing: in calm talk it lets go fast, so a bright consonant never muffles the vowel
    // that follows it
    const shelfRel = calmFree && shelfTarget === 0 ? this.aShelfSpeechRelease : this.aShelfRelease;
    this.shelfCut += (shelfTarget - this.shelfCut) * (shelfTarget > this.shelfCut ? this.aShelfAttack : shelfRel);
    if (shelfTarget === 0 && this.shelfCut < HARSH_ON_DB) this.shelfCut = 0;
    if (Math.abs(this.shelfCut - this.shelfCutApplied) > HARSH_ON_DB ||
      (this.shelfCut === 0 && this.shelfCutApplied !== 0)) {
      this.shelfCutApplied = this.shelfCut;
      if (this.shelfCut === 0) {
        this.shelf.fill(0);
        this.shelf[0] = 1;
      } else {
        highShelf(SHELF_HZ, SHELF_SLOPE, -this.shelfCut, this.fs, this.shelf);
      }
      this.shelfOn = true;
    } else if (this.shelfCutApplied === 0) {
      this.shelfOn = false;
    }

    // Together the cuts take off no more than the listener's "Most it may soften": the de-esser
    // and the grit tamer sit inside the shelf's band, so they get what the shelf leaves of it
    const room = maxCut > this.shelfCut ? maxCut - this.shelfCut : 0;

    // De-esser smoothing
    this.deessCut += (deessTarget - this.deessCut) * (deessTarget > this.deessCut ? this.aDeessAtt : this.aDeessRel);
    if (this.deessCut > room) this.deessCut = room;
    if (deessTarget === 0 && this.deessCut < HARSH_ON_DB) this.deessCut = 0;
    if (Math.abs(this.deessCut - this.deessCutApplied) > HARSH_ON_DB ||
      (this.deessCut === 0 && this.deessCutApplied !== 0)) {
      this.deessCutApplied = this.deessCut;
      if (this.deessCut === 0) {
        this.deess.fill(0);
        this.deess[0] = 1;
      } else {
        peaking(Math.min(DEESS_HZ, this.fs * 0.45), DEESS_Q, -this.deessCut, this.fs, this.deess);
      }
      this.deessOn = true;
    } else if (this.deessCutApplied === 0) {
      this.deessOn = false;
    }

    // Boxy-hump guard smoothing
    this.boxyCut += (boxyTarget - this.boxyCut) * (boxyTarget > this.boxyCut ? this.aBoxyAtt : this.aBoxyRel);
    if (boxyTarget === 0 && this.boxyCut < HARSH_ON_DB) this.boxyCut = 0;
    if (Math.abs(this.boxyCut - this.boxyCutApplied) > HARSH_ON_DB ||
      (this.boxyCut === 0 && this.boxyCutApplied !== 0)) {
      this.boxyCutApplied = this.boxyCut;
      if (this.boxyCut === 0) {
        this.boxy.fill(0);
        this.boxy[0] = 1;
      } else {
        peaking(BOXY_HZ, BOXY_Q, -this.boxyCut, this.fs, this.boxy);
      }
      this.boxyOn = true;
    } else if (this.boxyCutApplied === 0) {
      this.boxyOn = false;
    }

    // Clipping-grit tamer smoothing
    this.biteCut += (biteTarget - this.biteCut) * (biteTarget > this.biteCut ? this.aBiteAtt : this.aBiteRel);
    if (this.biteCut > room) this.biteCut = room;
    if (biteTarget === 0 && this.biteCut < HARSH_ON_DB) this.biteCut = 0;
    if (Math.abs(this.biteCut - this.biteCutApplied) > HARSH_ON_DB ||
      (this.biteCut === 0 && this.biteCutApplied !== 0)) {
      this.biteCutApplied = this.biteCut;
      if (this.biteCut === 0) {
        this.bite.fill(0);
        this.bite[0] = 1;
      } else {
        peaking(BITE_HZ, BITE_Q, -this.biteCut, this.fs, this.bite);
      }
      this.biteOn = true;
    } else if (this.biteCutApplied === 0) {
      this.biteOn = false;
    }
  }

  // Silence for a while: the state is what silence settles it to, so a block outputs silence and
  // only keeps the clocks running (the sub-blocks, so a preset changed meanwhile still reaches the
  // comfortable level, and the meters)
  rest(output) {
    const frames = output[0].length;
    if (!this.resting) {
      this.resting = true;
      this.settle();
    }
    for (let ch = 0; ch < output.length; ch++) output[ch].fill(0);
    this.subCount += frames;
    while (this.subCount >= this.subBlockLength) {
      this.subCount -= this.subBlockLength;
      this.onSubBlock(0, 0, 0);
    }
    // A comfortable level or volume changed meanwhile still glides there, as sample by sample
    const levelStep = this.levelTargetGain - this.levelGain;
    this.levelGain = this.levelTargetGain -
      levelStep * Math.pow(1 - (levelStep < 0 ? this.aLevelCut : this.aLevelLift), frames);
    this.postLin = this.postTarget - (this.postTarget - this.postLin) * Math.pow(1 - this.aPost, frames);
    this.sampleIndex += frames;
    this.dqIndex[this.dqHead] = this.sampleIndex - 1;
    this.postMeters(frames);
    return true;
  }

  // A raised voice's cut back under 1 dB: the deepest it went is kept for "the biggest" if it counted
  endRaised() {
    this.inRaised = false;
    if (this.raisedCounted && this.raisedPeak > this.maxRaisedDb) this.maxRaisedDb = this.raisedPeak;
  }

  // Where silence takes everything: filters and delay lines empty, every gain released (a spike
  // still being counted ends here, as it would)
  settle() {
    this.kState.fill(0);
    this.fast = 0;
    this.medium = 0;
    this.slow = 0;
    this.display = 0;
    this.subAccum = 0;
    this.subFastPeak = 0;
    this.subMediumPeak = 0;
    this.subBlocks.fill(0);
    this.shortBlocks.fill(0);
    this.shortSeen = 0;
    this.shoutTarget = 0;
    this.shoutGain = 0;
    this.shoutReleaseLeft = 0;
    this.fastNow = -Infinity;
    this.fastOver = -Infinity;
    this.guardGain = 0;
    this.holdLeft = 0;
    this.heard = 0;
    this.steady = 0;
    if (this.inSpike) {
      this.inSpike = false;
      this.lastSpikeDb = this.spikePeak;
      if (this.spikePeak > this.maxSpikeDb) this.maxSpikeDb = this.spikePeak;
    }
    if (this.inRaised) this.endRaised();
    for (let ch = 0; ch < this.channels; ch++) {
      this.guardBuffers[ch].fill(0);
      this.limBuffers[ch].fill(0);
    }
    this.stage1.fill(0);
    this.speechState.fill(0);
    this.pulseFrames.fill(0);
    this.pulseAcc = 0;
    this.pulseCount = 0;
    this.harshState.fill(0);
    this.shelfState.fill(0);
    this.shelf.fill(0);
    this.shelf[0] = 1;
    this.shelfCut = 0;
    this.shelfCutApplied = 0;
    this.shelfOn = false;
    this.deessState.fill(0);
    this.deess.fill(0);
    this.deess[0] = 1;
    this.deessCut = 0;
    this.deessCutApplied = 0;
    this.deessOn = false;
    this.boxyState.fill(0);
    this.boxy.fill(0);
    this.boxy[0] = 1;
    this.boxyCut = 0;
    this.boxyCutApplied = 0;
    this.boxyOn = false;
    this.biteState.fill(0);
    this.bite.fill(0);
    this.bite[0] = 1;
    this.biteCut = 0;
    this.biteCutApplied = 0;
    this.biteOn = false;
    this.harshBody = 0;
    this.harshEdge = 0;
    this.harshPres = 0;
    this.lastingBody = 0;
    this.lastingEdge = 0;
    this.sibEnv = 0;
    this.wideEnv = 0;
    this.boxyEnv = 0;
    this.lowEnv = 0;
    this.harshCount = 0;
    this.harshAccBody = 0;
    this.harshAccEdge = 0;
    this.harshAccSib = 0;
    this.harshAccBoxy = 0;
    this.harshAccLow = 0;
    this.subBody = 0;
    this.subEdge = 0;
    this.subPres = 0;
    this.harshAccPres = 0;
    this.shortBody.fill(0);
    this.shortPres.fill(0);
    this.resetDeclipState();
    this.dqHead = 0;
    this.dqTail = 1;
    this.dqValue[0] = 1;
    this.dqIndex[0] = this.sampleIndex - 1;
    this.limHold = 1;
    this.boxBuffer.fill(1);
  }

  // The meters, every METER_INTERVAL_S. While resting they stay the same until the listener changes
  // something (a preset, the volume, a reset), so only a change is sent: a paused tab doesn't keep
  // waking the page.
  postMeters(frames) {
    this.meterCountdown -= frames;
    if (this.meterCountdown > 0) return;
    this.meterCountdown = this.meterInterval;
    const p = this.params;
    const inDb = msToLufs(this.display);
    const limiterDb = linToDb(this.limMin);
    const postDb = linToDb(this.postLin);
    // In what-you-hear terms, like the trace: after the evener and the volume
    const outDb = inDb + this.levelGain + Math.min(this.guardGain, this.shoutGain) + limiterDb + postDb;
    // Where the guard starts cutting: the foot of its knee, with the room it is giving right now
    const thresholdDb = p.guardEnabled
      ? this.believed + this.levelGain + p.guardHeadroom + this.guardRoom - Math.max(0.01, p.guardKnee) / 2 + postDb
      : null;
    const peakOutDb = linToDb(this.peakOut);
    const lastSpikeDb = this.inSpike ? this.spikePeak : this.lastSpikeDb;
    const maxSpikeDb = this.inSpike ? Math.max(this.maxSpikeDb, this.spikePeak) : this.maxSpikeDb;
    const maxRaisedDb = this.inRaised && this.raisedCounted ? Math.max(this.maxRaisedDb, this.raisedPeak) : this.maxRaisedDb;
    this.limMin = 1;
    this.peakOut = 0;
    const last = this.lastMeters;
    if (this.resting && last && last.outDb === outDb && last.thresholdDb === thresholdDb &&
      last.levelDb === this.levelGain && last.baselineDb === this.normalMomentary &&
      last.spikes === this.spikes && last.lastSpikeDb === lastSpikeDb && last.maxSpikeDb === maxSpikeDb &&
      last.raisedVoices === this.raisedVoices && last.maxRaisedDb === maxRaisedDb) return;
    this.lastMeters = {
      type: 'meters',
      inDb,
      outDb,
      guardDb: this.guardGain,
      shoutDb: this.shoutGain,
      // The most the harsh-sound stage takes off at any one frequency: the shelf plus the deeper
      // of the two bells inside its band, or the 500 Hz bell
      harshDb: -Math.max(this.shelfCut + Math.max(this.deessCut, this.biteCut), this.boxyCut),
      clipRate: this.clipRate,
      limiterDb,
      levelDb: this.levelGain,
      baselineDb: this.normalMomentary,
      believedDb: this.believed,
      startDb: this.startLevel,
      thresholdDb,
      peakOutDb,
      spikes: this.spikes,
      lastSpikeDb,
      maxSpikeDb,
      lastSpikeAt: this.lastSpikeAt,
      raisedVoices: this.raisedVoices,
      maxRaisedDb,
      time: currentTime
    };
    this.port.postMessage(this.lastMeters);
  }
}

registerProcessor('limitr-dsp-processor', LimitrDspProcessor);
