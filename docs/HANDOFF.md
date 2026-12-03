# Handoff, 2026-10-30

## Since then: 2.5.0 (2026-11-16)

- **Turkish captions moved from ufak to QiTV ASR's Turkish Moonshine small**
  (`lib/turkish-moonshine.js`, read as `lib/turkish-reading.js` says). The ufak bullets below
  describe 2.4.
- **Why small, and how it's read:** `variants/qitv-asr/README.md`. It has the comparison with
  ufak and with QiTV ASR's streaming conformer, and the measurements behind the reading. The
  conformer build is kept on the local branch `qitv-asr-turkish-conformer`.
- **The listener's pick:** small with the 0.6 budget, after trying both in Firefox. On a slow
  core most of a sentence then appears at once, which they found easy to read.
- **Captions start on Detect automatically** in every browser.
- **2.5.1 (2026-11-17): Off ends captions** in every tab (`stopAllCaptions` in `background.js`),
  and On leaves them off. The captions tests reuse their browser profile to keep the models, and
  Chromium then keeps running the cached `background.js` from the last run. After changing it,
  run them on a fresh profile (`--fresh`, or a new `TMPDIR`).
- **2.5.2 (2026-11-29): the small model's re-quantized files** (HF revision 32b7dbe8, SmoothQuant
  scales; level with a4dea612 on every held-out set, closer to full precision), and a model file
  of another revision is deleted from the cache once the pinned ones are in (`pruneStale`).
- **2.6.0 (2026-11-30): batched 4-path beam search + fused Turkish LSTM LM** (HF revision
  `9f30ce1c`: `a4dea612` encoder/decoder + dynamic-batch `lm/lm.int8.onnx`, 200 MB total). Drops
  WER by 1.6–3.7 pp across all held-out Turkish sets (FLEURS 13.6→10.7, CV 13.1→9.7, MediaSpeech
  13.4→11.7, YT talk 28.7→25.0, Drama A 14.5→12.2, Drama B 17.3→15.0, Drama C 22.0→19.5), runs at
  0.27× real-time (2 threads) / 0.43× (1 thread) on the 2017 i7-7820HQ via batched `B=4` decoder +
  LM steps with an LRU prefix state cache, and cuts live `changedPer100` by >2×. `pruneStale`
  prunes older revisions against `REPO_URL` (`onnx/*` + `lm/*`).
- **2.7.0 (2026-12-03): real-time de-clipper, multi-band dynamic harshness & density-aware comfort**
  in `lib/dsp-worklet.js` (zero added latency, 25 ms total; bit-exact bypass when off):
  - In-place scale-invariant de-clipper inside `guardBuffers` (`DECLIP_SCAN_LAG = 16`) using
    symmetric corner-slope vs plateau-flatness detection and constrained cubic Hermite arch
    reconstruction + `tanh` peak ceiling (identical detection at 0 dB and −6 dB site volume).
  - Fast lookahead split-band de-esser (`7.2 kHz`, Q=1.1, 1.5 ms attack / 38 ms release) gated on
    both spectral prominence (`5.5–11 kHz` over `150–4000 Hz`) and `normalMomentary`, with a
    `pureSib` guard preventing calm-speech sibilants from double-triggering the 2 kHz broadband shelf.
  - Targeted `500 Hz` boxy proximity-mud guard and `2.8 kHz` midrange bite / clipping-grit tamer,
    plus absolute ceilings (`HARSH_ABS_CEIL_DB = -6.5`, `STRAIN_ABS_CEIL_DB = -2.5`) and clean-talk
    learning guards, meant to keep a mic that is bright or clipped all along from becoming its own
    baseline (dropped in 2.7.1, below: they dulled a bright streamer's talk and steady noise).
  - Asymmetric edge smoothing (`HARSH_RISE_S = 0.09`, `HARSH_FALL_S = 0.022`) + fast speech shelf
    release (`0.06 s`). NatGeo's talk balance: `0.0 dB` Stream / `−0.6 dB` Sleep on 22 Oct and
    `−0.4 / −1.6 dB` on 23 Oct, against `−0.1 / −0.8` and `−0.5 / −1.5 dB` in 2.6 (the
    `−1.5 / −2.0 dB` first written here for 2.6 was not what 2.6 measures).
  - Density-aware comfortable level (`allSubPower`, excluding spikes/raised voices and `beliefExtra`):
    eases brickwalled streams above `levelTarget` by up to `1.5 dB` (+ `1.2 dB` when clipping).
  - Verified: 0 failures across Chromium + Firefox engine suites (including new de-clipper,
    de-esser and density-comfort checks, and one that a stream bright all along stays softened,
    which 2.7.1 replaced by its opposite), Chrome E2E suite, and 24-recording dataset eval
    (`tools/eval-dataset.js`). A/B renders added to `variants/ab.html`.
- **2.7.1 (released 2026-12-03: the "Limitr 2.7.1" commit, tag `v2.7.1`, both dists and zips,
  GitHub release with the zips): fixes to 2.7.0's harsh-sound stage** after a review against 2.6 with the
  same evals. In `lib/dsp-worklet.js`:
  - **Tone:** the usual balance is learned as in 2.6 (everything at the talking level, speech or
    not, clipped or not, also while the shelf cuts). `HARSH_ABS_CEIL_DB`, `STRAIN_ABS_CEIL_DB`
    and the fixed 1–4 kHz rule (`BITE_ABS_TILT_DB`) are gone: they dulled steady noise by up to
    9.5 dB and mpw9gysz's talk by 5 dB, and read its lively talk as strained.
  - **Cap:** the shelf, the de-esser and the 2.8 kHz bell share `deharshMaxCut`. The `harshDb`
    meter is the shelf plus the deeper bell (or the 500 Hz bell); `clipRate` is a meter too.
  - **De-clipper:** a flat top also needs a sharp corner at both ends (`DECLIP_CORNER`: 60% of
    the slope beside it turns within two samples), and a repair only raises a sample. Held
    vowels and sung notes: 130–260 repairs/s before, none now. The hot clip keeps 83% of its
    repairs on Stream, 57% on Sleep (whose tone filters sit before the worklet and smooth the tops).
  - **Timing:** the fast edge fall, the 60 ms shelf release and the pure-sibilant bypass
    (`pureSib`: the shelf leaves an "s" to the de-esser) apply only in calm talk that neither
    the guard nor the raised-voice stage holds down by 1 dB (`calmFree`); in a yell the first two
    are slow again, so the cut holds between syllables, and a shout that comes in on a sibilant
    gets the shelf from its start (its last 3 s still read as calm; mpw9gysz's second loud part
    came out +2.8 dB at its loudest on Stream without this, +0.4 with it, 2.6: +0.7).
  - **Density:** a pause joins the 20 s history only if it lasts up to 2 s
    (`DENSE_PAUSE_BLOCKS`), and `settle()` keeps the history.
  - **Measured** (Stream / Sleep; 2.6 → 2.7.0 → 2.7.1): NatGeo talk balance 22 Oct
    −0.1/−0.8 → 0.0/−0.6 → 0.0/−0.7, 23 Oct −0.5/−1.5 → −0.4/−1.6 → −0.3/−1.4 (0.1 dB of that
    is the 500 Hz bell lowering the body); ten clips' mean −0.2/−0.9 → −0.6/−1.4 → 0.0/−0.8;
    seven sessions' −0.2/−1.0 → −0.5/−1.2 → −0.2/−0.9; loud parts at their loudest
    6.2/5.9 → 6.8/6.2 → 6.0/5.6, their first 2 s 7.0/6.5 → 7.7/7.0 → 6.8/6.3; harsh parts
    brighter than the talk 3.8/3.6 → 4.1/4.0 → 3.7/3.6 (k434e 1.8/1.7 → 2.4/2.3 → 1.9/1.7);
    mpw9gysz talk balance −0.2/−1.2 → −5.1/−5.6 → −0.1/−1.1, its loud parts at their loudest
    2.4/2.5 → 7.2/6.5 → 2.1/2.2; the hot clip's sibilants against the voice
    −2.7/−4.3 → −0.1/−2.8 → −2.4/−3.6 dB. The clips, both NatGeo recordings, L6S9 and the hot
    clip's sibilants were measured on the final build; the other six sessions on the build
    before the `pureSib` change, which moved nothing but mpw9gysz on the clips and nothing on
    L6S9. The 96-minute session was scored on 2.7.1 only, not against 2.6 and 2.7.0.
  - **Tests:** new checks in `tests/run-engine-tests.js` for the cap, held vowels, a harsh
    yell's syllables, a bright stream's tone and its lively talk, a shout that comes in on a
    hiss (`sibilantShout`), steady white and pink noise, and a 12 s pause; the de-clipper check now
    uses a clipped voice measured against the hot clip (`pulsedVoice`) and counts flat tops
    against one height. On the final source: Chromium 262 passed, Firefox 251 passed (the 11 it
    lacks are the ones the suite runs in Chromium only: a louder video after a quieter one,
    moving the volume, the dropped player and the debug harness), extension tests 94 passed,
    none failed. `sibilantShout` got its name after those runs. At the release, on the bumped
    and built tree: Chromium engine suite 262 passed, extension tests 94 passed, none failed;
    `web-ext lint` 0 errors (12 warnings). The Firefox engine suite was not run again after
    the rename (its 251 passed on the same `lib/`). Not rerun: the CPU bench,
    `npm run test:captions` and `npm run test:firefox` (the built add-on). Run the suites one at a time: several at once
    pushed the Mac into 13 GB of swap, and swap rose from 4.4 to 13.5 GB again while the Firefox
    engine suite ran alone (another session was testing too; this suite's share is unknown).
  - **The listener's calls** (released as it stood; none of the three was changed) (A/B: `node variants/ab.js`, first round, 2.6, 2.7.0
    and 2.7.1 on the hot clip, NatGeo 23 Oct and mpw9gysz; the 2.7.1 files are from the final
    build):
    1. Dropping the fixed brightness limit and the strain ceiling (as decided in October for
       the first; the second is the same idea on the raised-voice side).
    2. The 2.8 kHz clipping-grit bell, kept: on a clipped stream it takes about 1 dB off
       2–8 kHz against 2.6 (L6S9's talk −0.8/−0.4 dB; without it +0.1/+0.3), and sits at
       2.2 dB on hard-limited music on Stream. The hot clip has a version without it.
    3. The 500 Hz bell, kept: a fixed-threshold tone rule like the two that went. It is over
       0.5 dB on 8–11% of NatGeo's talk (up to 2.3 dB), takes 0.3–0.7 dB off the level of
       t5tkhfzr, jfns3dvx and the hot clip, and never muffles: on NatGeo 23 Oct it lowers
       150–600 Hz by 0.15 dB and leaves 2–8 kHz where it was. The hot clip and NatGeo each have
       a version without it.
  - **Open:** Sleep's de-clipper works behind the tone filters; hard-limited music on Stream
    is taken for a clipped mic (about 40 repairs/s, the 2.8 kHz cut at 2.2 dB all along);
    jfns3dvx's harsh parts on Sleep stay 5.5 dB brighter than the talk (2.6: 5.1); CPU was +47%
    (Stream) and +25% (Sleep) in 2.7.0 and has not been measured again; "a repair only raises a
    sample" has no check of its own; the hot clip after a pause comes back 0.56 dB up at 3 s on
    Stream (2.7.0: 1.2 dB) and is level by 10 s.
  - **Found by the listener on 2026-12-03, open (nothing of it in `lib/`, no test yet):** fry at
    0:38.7–0:38.9 of the hot clip on every 2.7 version; and, after comparing the tracks, "I feel
    like 2.7.0 is still the winner maybe it's my ears".
    - **That comparison was unfair to 2.7.1.** The hot clip's 2.6 and 2.7.0 tracks were rendered
      from the Opus decode, which passes full scale (peak 1.18; 23,094 samples over 1.0 in the
      45 s), the 2.7.1 tracks from `hot-clip-*-0-input.wav`, a 16-bit copy that clamps it
      (49,107 samples at full scale). 2.6 and 2.7.0 rendered from the decode reproduce their
      A/B files bit for bit, on Stream and (2.7.0) on Sleep. The hot clip's 2.7.1 tracks are now
      rendered from the decode as well (`ffmpeg -t 45 -vn -ar 48000 -ac 2 -f f32le`, wrapped as
      a float wav). The listener compared again: "hotclipstream 271 feels better now". **Render
      listening tracks from the decode, never from a `0-input.wav`.** Of the 2.7.1 groups only the hot clip's input
      touches full scale. The unclamped decode is what the engine gets in page mode: a media
      element feeding `createMediaElementSource` delivers 6 s of the clip with peak 1.088 and
      8,192 samples over 1.0, exactly as ffmpeg decodes it, in Chromium and in Firefox (scaled
      by the element's volume; resampled and still unclamped in a 44.1 kHz context, which is
      what the listener's machine runs). Whole-tab mode (tab capture) is not checked.
    - **Like for like, Stream:** clipped tops rebuilt (runs of 4 or more samples over 0.95 in
      the decode; rebuilt when the output rises 0.04 over the decode's own peak): 2.7.0 82% of
      the samples, 2.7.1 78%; at 0:31–0:32 65% and 64%; at 0:38.66–0:38.90 53% each. Meter:
      50.0 and 41.7 repairs/s on Stream, 30.4 and 17.4 on Sleep; the gap is the corner rule.
      Statements made in this session that the corner rule costs 20 points at 0:31 compared
      across the two inputs and were wrong.
    - **Tone:** 2.7.0 leaves this clip's top end alone: sibilants 0.1 dB down against the voice
      (2.7.1: 2.4, 2.6: 2.7), 0.4 dB more at 2–8 kHz and 0.8 dB more at 5.5–11 kHz than 2.7.1.
      The cause is one line: 2.7.0 stops learning the usual balance while `clipRate` ≥ 8, so on
      a stream that clips all the time it stays at the −10 dB it starts with and nothing reads
      as over it (2.7.1 learns −15.3 here, and tames the sibilants as 2.6 did). 2.7.1 with that
      gate put back has 2.7.0's tone to 0.05 dB and 2.7.1's repairs (a test render, deleted
      since). After the fair comparison the listener said only that 2.7.1 feels better now,
      not which of the two is first; the learning stays as 2.7.1 has it unless they say 2.7.0
      still wins.
    - **The fry is still there, and its cause is not known.** What was tried: the de-clipper's
      first shape test (2.7.0's) reads the slope beside a flat top on the four samples beyond
      the point where the sound has fallen to 88% of the ceiling, at most six samples out. A
      crest clipped in two pieces has a shallow dip between them that never falls that far, so
      the slope is read across the dip and both pieces are left flat. A prototype rebuilt them
      (where that test fails on a side whose slope is under 2% a sample, and the top is at
      least 8 samples long, flat to 0.6% of its level a step and at 95% of the running peak or
      more, the flank is read from the top's edge to the lowest of the six samples beside it):
      on the decode 78% → 81% of the clipped samples rebuilt, 53% → 75% at 0:38.66–0:38.90,
      no change on the 19 unclipped sources of the stage survey. Asked blind on
      `variants/fry.html` (a 1.6 s loop at 0:38.8, A = the prototype, B = 2.7.1), the listener
      answered in chat, not through the page: "no difference to A-ish, i am not sure,
      difference is less, if i had to pick one a, but both has fry". Above 3 kHz at the
      clipped tops the prototype sits 0.1 dB under 2.7.1. **Parked**: the flat tops it adds
      are not what the listener hears as fry. Earlier statements here and in the session that
      the fry was traced to those peaks went too far. Without the three limits the prototype
      made false repairs on square and saw waves on Sleep (a chiptune: 0.2 → 3.8 a second);
      the limits were set on a clamped copy of the clip and would need setting again on the
      decode, where a clipped top ripples (mean step inside 0.8% of its level at the median).
    - **Asked next:** the same loop on `variants/fry.html`, blind by coin: A = 2.7.1, B = 2.7.1
      without the 2.8 kHz cut (they differ by about 1 dB above 3 kHz at that spot). The answer,
      in chat: "I am not sure this time sometimes b does not fry sometimes a, but sometimes
      both fry but i did not understand why". So the cut does not decide the fry either. My reading of the
      answer: the fry came and went for them between repeats of the same samples. Checked that the page adds
      none: every 2.7 track peaks at −9.3 dBFS (sample and true peak alike), the page's boost
      of 8 dB leaves 1.3 dB of headroom, the output does not sit at a ceiling (9 samples within
      0.2 dB of the peak in 0:08–0:40), and the installed extension only attaches to media
      elements, not to the page's buffer playback. What is left is the listening itself (a
      faint effect at the edge of hearing on a short loop) or the playback (not shown to have glitched; swap was 4.6 GB
      and load 3.5 when measured afterwards, with this session's own process in it). **Stopped here:** three
      attempts (two de-clipper prototypes, the 2.8 kHz cut) gave nothing the listener could
      hear reliably; the fry at 0:38.8 is a known limit, cause not found. Established: the
      recording is clipped at that spot before Limitr touches it, and 2.7.1 does not clip its
      own output there. Nobody asked the listener whether 2.7.1 has less fry than 2.6 at that
      spot (their "obviously all 2.7's are better than 2.6" was about the versions overall).
    - The listener finds the A/B page too complicated for single questions: ask them one at a
      time on a page like `variants/fry.html` (served by `node variants/ab.js` at `/fry.html`,
      answers go to `variants/results/ab-picks.jsonl`; they may answer in chat instead).

## Current state

Squashed onto master on 2026-10-30 as one commit, which keeps the mihu prototype out of master's
history; master is pushed. Branch `turkish-streaming-stt` keeps the commits below, locally only.
Released as 2.4.0 the same day (tag v2.4.0): source, both dists and both zips read 2.4.0.

| commits | what |
|---|---|
| 8bb1569, fced070 | prototypes: mihu (streaming), then ufak next to it |
| a276525, 9be22e4 | Turkish captions from ufak AI's ufakzeka-kulak (Apache-2.0); token times |
| e9f6e29, 36483c5 | LocalAgreement, whole-dB volume steps, one known stream in the capture check; live lines whose shown words stay |
| 9d120ab, 943209c | `variants/` and this handoff; seq2.js and split.js fixes |
| 9d17670, c46019f, 1d9b501 | the loud-start fix in `lib/`; the variant tooling and the A/B player; task 4's blind round |
| b8e4a89 | task 4 in `lib/`: the harsh-sound stage leaves calm talk bright |
| the one after b8e4a89 | the taming threshold: a new video's first 100 ms, the speech room while held, the trace's line |

**Built in `lib/`, and tested:**
- **Turkish captions** decode from just before the last agreed word and commit what two decodes agree on.
- **A word still in doubt** shows only when ufak is at least 90% sure of it.
- **A line ends** at a full stop, at a 0.3 s pause once it has run 4 s, or at 8 s.
- **Whisper cuts the sentences** when it does the Turkish.
- **The loud-start fix** (since 2026-10-24): `w-calm10u3t-m30-g3.js`, the listener's pick. See "Built into lib" below.
  - **A new stream starts** at the comfortable level (`guardStartUnder`: 3 dB under it on Sleep), or at the level listened to lately if lower (the Stream carry).
  - **Calm talk is believed at once,** up to the level listened to lately; the rest of a louder normal halfway after 10 s of sound.
  - **Strain only counts in a raised voice** (`strainedDb` 6, `strainRaisedDb` 3, `strainMemory` 30 s). All four are settings, with no slider.
- **Task 4** (since 2026-10-24): the harsh-sound stage cuts calm talk only while its brightness lasts a second; a raised or strained voice, a crowd and anything that isn't speech are cut at once, as before. See "Task 4" below.
- **The taming threshold** (since 2026-10-30): a new video's first 100 ms are tamed from where the preset starts; a stream held because it isn't believed yet gets no speech room; the trace's "Taming starts here" is where the guard starts cutting. See "The taming threshold" below.
- **`dist/chrome` and `dist/firefox`** are rebuilt from master, with the taming threshold fix, for the listener's real use. Both read 2.4.0, from the source.

## Decisions so far, and why

- **ufak over mihu.** mihu's license is too limiting to distribute; ufak is Apache-2.0 (NOTICE).
- **Steady captions over fast ones.** Words changing after they show felt wrong. The captions test allows at most 10 changed in every 100 shown; it measures 2.
- **Don't trust a stream's first second.** A loud opening used to become normal, so the guard idled and the talk was then held down. At or under the starting level, normal moves as today. The first speech still re-seeds, capped at the starting level.
- **The upward carry is set aside.** It gave a clip opening mid-yell the earlier clips' level, and didn't help short clips.
- **The downward carry, as built, never engages.** NatGeo's long-term level is -23.3; Sleep starts at -33.5 and Stream at -23.0, already at or under it.
- **Carry (answer):** one scored try of the version that engages on Stream; drop it if it doesn't help.
  - **Scored** as `w-b5u3t.js` (see "The Stream-engaging carry" below). It helps a music ad by 1.6 dB and the voice-over ad by 0.2 dB. After a quiet video, it fades a regular stream in from up to 13 dB down.
  - **The listener keeps it,** having heard both Stream renders, though it was recommended dropped. The fade-in after a quiet documentary is fine for them. So Stream's "normal talk untouched" rule has an exception: the first seconds after a quieter video.
- **Belief speed (answer, after listening):** one speed can't serve every clip.
  - **The listener's picks:** today on NatGeo alone (the hold is audible on the narration), 5 s on NatGeo-ad-NatGeo, 10 s on vp05.
  - **So the speed depends on what's playing.** Calm speech (it pulses, and it isn't strained) is believed fast, like today. Sound that doesn't pulse or is strained (yells, music) is believed at 10 s. This uses the existing pulse and strain measures.
  - **Built as `w-calm10u3t.js`,** described in "The calm-speech belief" below. The listener compares its renders with today's and their picks in `node variants/ab.js`.
  - **They also asked for a check** that the voice-over ad doesn't lose its protection by reading as calm speech. It does read as calm, but it stays protected (see below).
- **Second listen, of calm speech against today and their picks:**
  - **NatGeo alone:** today "feels total bright", but calm's entrance "is great". From 1 s on the two renders are bit-identical (`compare.js`). In the first second, before normal is known, calm is 5 dB quieter and 4 dB duller, since the guard's fast gain cuts consonants hardest.
  - **NatGeo, ad, NatGeo:** "the original is bright and warm"; 5 s and calm are on par, 5 s a bit better, today worst. Measured, calm's ad is 0.5-0.8 dB quieter than 5 s's, and 5 s keeps NatGeo 1.3 dB quieter for 20 s after the ad.
  - **vp05:** 10 s tamed the yells best. Calm's later yells came out at today's level: the 10 s strain memory had run out, so the talk was believed at its own level. Hence `w-calm10u3t-m30.js`, with a 30 s memory (below).
  - **Brightness against the original:** every Sleep version is about 2 dB duller than the input. That's Sleep's tone (a -4 dB high shelf at 6 kHz, a 60 Hz low cut) plus the harsh-sound stage: task 4, and possibly the tone's shelf, which is the listener's call.
- **Density (answer):** yes, an integrated-loudness comfortable level as a follow-up, after the harsh-sound work.
- **Third listen (2026-10-24), with blind picks in the player:**
  - **Sleep's 6 kHz shelf stays at -4 dB.** The listener picked today's shelf blind on all three groups (NatGeo 23 Oct, rqyr58kg, k434e), over -1.5 dB and none.
  - **The strain memory is 30 s,** and **strain only counts when raised** (`-g3`).
  - **Build it into `lib/`** with the Stream carry, the strain thresholds as settings; then task 4, judged by the listener's blind picks.

## Scorecard and the listener's preferences

- **NatGeo is what the listener sleeps to.** A slightly quieter or flatter start is fine; what matters is whether it sounds wrong.
- **Muffled sound is a dealbreaker,** worse than a slightly louder moment. Report brightness (the eval's "talk balance") for every variant.

The yardsticks are `tools/eval-dataset.js`, the engine suite and the `variants/` scripts. The clips:
- NatGeo 23 Oct;
- vp05dspr, which opens mid-yell;
- the talk clips jfns3dvx and 4cbdjvb8.

| | today | 10 s | 5 s |
|---|---|---|---|
| vp05dspr yells over its talk, Sleep / Stream (mean of 5) | +13.0 / +11.8 | +5.8 / +8.6 | +8.5 / +11.2 |
| NatGeo 23 Oct, Sleep: time cut, range, held | 23%, 11.4 LU, none | 40%, 9.0 LU, 43 s | 29%, 10.7 LU, 17.5 s |
| NatGeo brightness, Sleep / Stream | -2.5 / -1.5 dB | same | same |
| Music ad over NatGeo, Sleep (its onset) | +4.7 (+7.4) | +2.9 (+2.6) | +2.4 (+1.8) |
| Voice-over ad over NatGeo, Sleep (its onset) | +3.3 (+8.8) | +3.6 (+5.4) | +2.9 (+4.8) |
| Ads over NatGeo, Stream (music / voice) | +6.1 / +5.1 | +6.0 / +4.4 | +6.0 / +4.8 |
| NatGeo re-held after the ad, Sleep | no | 48 s | 18 s |
| Engine checks failing | 0 | 24 | 15 |

- **vp05dspr after the two short clips (Sleep):** at 5 s, its first yell comes out 6.6 dB quieter than today and the next two 3–4 dB louder.
- **The 16 s clips** are held for their whole length on Sleep, at about today's level.
- **The burst tone's bursts stay about +20 dB over the talk after 12 s** in every variant. That's the burst-edge problem.

### The Stream-engaging carry (`w-b5u3t.js`, scored 2026-10-23)

A new video's believed normal starts no higher than the long-term speech level minus the preset's
headroom, so its threshold starts at that level. The worklet carries -22.1 from NatGeo 23 Oct on
Stream, so the ad starts from -25.1 instead of -23.0.

| Stream | today | 5 s | 5 s + carry |
|---|---|---|---|
| Music ad over NatGeo (its first 3 s) | +6.1 (+6.2) | +6.0 (+6.3) | +4.4 (+4.3) |
| Voice-over ad over NatGeo (its first 3 s) | +5.1 (+6.8) | +4.8 (+6.8) | +4.6 (+5.9) |
| NatGeo after the music ad, its first 10 s against its first play | -0.1 | -0.1 | -0.5 |
| A regular stream after NatGeo, 0-3 / 3-10 s against today | 0 / 0 | 0.0 / -0.7 | -1.8 / -0.7 |
| The same stream after NatGeo 10 dB down, 0-3 / 3-10 / 10-30 s | 0 / 0 / 0 | 0.0 / -0.7 / -0.2 | -12.7 / -5.6 / -0.8 |

- **The 10 s version** is alike on the ads (+4.2 / +4.3). After the quiet NatGeo it fades the stream in slower: -12.8 / -8.6 / -3.7.
- **On Sleep it engages only after quiet content.** That needs a long-term level under -31, as the quiet NatGeo has. The stream's first 3 s then come out -8.0 against today, where 5 s alone gives -7.2. Everything else on Sleep is unchanged.
- **The short clips then vp05dspr are unchanged,** on both presets. Neither short clip has 10 s of speech, so there's no long-term level to carry.
- **The eval scores it the same as 5 s, clip for clip,** because every clip starts fresh. That includes NatGeo's brightness: -2.5 dB on Sleep, -1.5 on Stream.
- **Why it was recommended dropped.** The real gain is on the music-only ad, and real ads mostly talk. The cost breaks Stream's rule that normal talk isn't touched: a regular stream after a quieter video is held under where it settles for about 10 s. The listener kept it anyway (see the decisions).

### The calm-speech belief (`w-calm10u3t.js`, 2026-10-23)

Built on `w-b10u3t.js`, so it has the carry and Sleep's start 3 dB under its comfortable level. The
believed normal is min(measured normal, max(slow, calm)).
- **slow:** the start, plus the rest of the measured normal believed halfway after 10 s of any sound. In the earlier variants only speech counted.
- **calm:** the level of the calm speech of the last 20 s, as soon as 1 s of it is there. Until then it's the speech that seeds normal, so calm speech comes in as fast as today learns normal. It's capped at the level listened to lately (the carry's long-term level), when there is one.
- **Calm speech:** a block that counts as speech for normal, with no speech-like block in the last 10 s whose 3 s strain was 6 dB or more. Strain is only read once the 3 s window holds 1 s of sound.
- **A jump in belief over 3 dB** lets the guard's hold go as fast as when normal is first learned.

**Why these choices.** Measured with `cue-stats.js`:
- **The cues alone don't separate the clips.** vp05's yells pulse like talk (pulse 20-50 dB). After its first 3 s, its long opening yell reads *less* strained than NatGeo's narration (3 s strain median 1.7 against 2.6-3.1). The usual tilt is learned from the yell, since normal locks onto it.
- **What does stand out is the yell's first 3 s,** at a strain of 6-11 dB. NatGeo's narration never reaches 5, so a strained moment is remembered for 10 s.
- **Calm speech is believed at its own level, not at the measured normal.** vp05's normal is inflated by the yell, and believing it fast brought back today's failure.
- **The voice-over ad reads as calm speech** (strain under 6, pulses). What keeps it down after NatGeo is the cap: it's believed at NatGeo's level (-22.1) until the slow belief passes it, at about 12 s.
- **Three bugs fixed along the way:**
  - calm blocks were judged on the second before them, missing a stream's opening phrase;
  - the strain read from the block before paired room noise's strain with a voice's first block;
  - one bright first block (jfns3dvx, 6.3 dB) set off the 10 s memory.

| Sleep unless marked | today | 5 s | 10 s | calm speech |
|---|---|---|---|---|
| NatGeo 23 Oct: held, cut on the talk, brightness | none, 1.08 dB, -2.0 | 17.5 s | 43 s | first 1.0 s only, 1.14 dB, -2.0 |
| Voice-over ad over NatGeo (its first 3 s) | +3.3 (+8.8) | +2.9 (+4.8) | +3.6 (+5.4) | +1.8 (+3.7) |
| NatGeo re-held after the ad | no | 18 s | 48 s | 1.0 s |
| Music ad over NatGeo (its first 3 s) | +4.7 (+7.4) | +2.4 (+1.8) | +2.9 (+2.6) | +3.7 (+1.3) |
| Ads over NatGeo, Stream (music / voice), with the carry | +6.1 / +5.1 | +4.4 / +4.6 | +4.2 / +4.3 | +5.6 / +4.2 |
| vp05 alone, yells over its talk (eval, mean of 5) | +13.0 | +8.5 | +5.8 | +5.7 |
| vp05 after the short clips (seq2, mean of 5) | +14.1 | +11.3 | +8.6 | +9.3 |
| jfns3dvx, time cut (eval) | 4% | 91% | 100% | 4.5% |
| Engine checks failing (Chromium) | 0 | 15 | 24 | 0 of 224 |

- **Brightness is today's on every clip, both presets,** with two exceptions:
  - 4cbdjvb8 on Sleep comes out -2.9 dB against -1.5 (as with 10 s). Its talk comes out 3.9 dB louder than today's, so the harsh-sound shelf catches more of it (task 4).
  - vp05 on Sleep reads +5.9. That's the eval's talk selection after the levels shift: a direct render's brightness matches 10 s's everywhere.
- **The music ad is less protected than with 5 or 10 s.** Music is now believed at 10 s instead of never, as the listener specified.
- **9fmyzw9n's yells** (a clip with an early yell) come out +0.2 dB over today on average, where 10 s gives -0.6.
- **Every belief variant still holds the first second** before normal is known. NatGeo's opening second comes out about 4 dB under today's.

**With a 30 s strain memory (`w-calm10u3t-m30.js`).** NatGeo, the ads, jfns3dvx and the synthetic voice are unchanged, since they never strain.
- **vp05 after the short clips:** its yells come out +5.9 +7.5 +10.3 +7.4 +8.3 over its talk (mean +7.9). Calm had +11.3 and +11.4 on the last two; 10 s has +5.7 +11.3 +10.5 +7.3 +8.4 (mean +8.6).
- **Clips that strain are held longer on Sleep.** t5tkhfzr is cut 63% of the time (calm 39%, today 30%), 9fmyzw9n 84% (79%). 9fmyzw9n's yells come out +7.9 (calm +8.6, today +8.4, 10 s +7.8).
- **On Stream,** k434e and 5eak67hd come out 0.3 dB louder than with calm.
- **Every Chromium engine check passes** (224).

Renders for the listener, Sleep, in `variants/listen/`, all in the player (`node variants/ab.js`):
`natgeo-23oct-sleep-calm10u3t.wav`, `natgeo-voicead-natgeo-sleep-calm10u3t.wav`,
`clips-vp05-sleep-calm10u3t.wav`, `clips-vp05-sleep-calm10u3t-m30.wav`, next to the `-today` renders and
their picks (`-b5u3d`, `-b10u3`).

### Before building: Firefox, the strain memory across the dataset, Sleep's shelf (2026-10-23)

Asked by the listener after the second listen. In the player: t5tkhfzr and 9fmyzw9n with every
calm version, and Sleep's shelf on NatGeo, rqyr58kg and k434e. Blind mode records picks to
`variants/results/ab-picks.jsonl`.

**The engine suites pass in full** with every calm version: Chromium 224/224 and Firefox 219/219, for `w-calm10u3t`, `-m30`, `-g3` and `-m30-g3`.

**The 6 dB strain memory goes off on calm talk often** (`strain-scan.js`, Sleep, whole local dataset):
- **157 episodes fall outside the marked parts, 7 inside.** Of those outside:
  - 21 are 6 dB or more over normal, and 5 are 3-6 dB over;
  - 68 are at talk level (-6 to +3 dB);
  - 60 are well under the talk;
  - 3 happen before normal is known.
- **Calm talk and quiet bright sounds read as strained** against a usual tilt learned from the talk, or not learned yet.
- **Every session has episodes at talk level, as do the starts of t5tkhfzr and 4cbdjvb8.** NatGeo, rqyr58kg and jfns3dvx have none.
- **In a long session it barely matters,** since the slow belief has caught up after about a minute. At a video's start it holds calm talk like 10 s.
- **t5tkhfzr's misfire:** a quiet bright sound at 0:01 (-30 LUFS), before its own tilt was learned. With the 30 s memory, its talk is held for the whole clip.

**`-g3`: strain starts the memory only in a raised voice,** 3 dB over the guard's threshold (believed normal + headroom).
- **A first version measured from the measured normal + 3 dB.** It missed vp05's opening yell whenever normal locked onto the yell first, as it did after the short clips.
- **What's left:** 23 unmarked episodes, all 5.5 dB or more over normal except one session's loud start. All the marked yells that set off the memory are still caught (vp05's two, k434e, 5eak67hd), apart from two:
  - mpw9gysz's second marked part, which sits 2.9 dB under its talk;
  - 9fmyzw9n's opening strained moment, marked harsh. It's quieter than Sleep's comfortable level when its strain registers.
- **vp05, the ads and NatGeo are bit-identical** to the ungated versions. t5tkhfzr comes out as today after its first second.
- **With the gate, 10 s and 30 s differ only on real raised strain:** on vp05, 30 s tames the two later yells (+7.4 and +8.3 against +11.3 and +11.4).

| Sleep: loud parts over the talk / time cut | today | 10 s | calm | 30 s memory | raised only (10 or 30 s) |
|---|---|---|---|---|---|
| vp05 (eval) | +13.0 / 5% | +5.8 / 80% | +5.7 / 74% | +5.9 / 75% | +5.7 / 74% (30 s: +5.9 / 75%) |
| t5tkhfzr | +7.4 / 30% | +5.8 / 85% | +6.7 / 39% | +6.4 / 63% | +7.8 / 38% |
| 9fmyzw9n | +8.4 / 53% | +7.8 / 85% | +8.6 / 79% | +7.9 / 84% | +8.3 / 57% |

**Sleep's 6 kHz shelf** (`bands.js` on today's engine, the tone against the input on the talk, relative to the body):

| NatGeo 23 Oct, Sleep | 2-4 kHz | 4-8 kHz | 8-16 kHz air |
|---|---|---|---|
| shelf -4 dB (today) | -2.1 | -4.3 | -5.6 |
| shelf -1.5 dB | -1.9 | -3.5 | -3.9 |
| no shelf | -1.8 | -2.9 | -2.7 |

- **rqyr58kg's air:** -4.3 / -2.3 / -1.0 dB. **k434e's:** -9.6 / -7.7 / -6.7.
- **The rest is the harsh-sound stage.** On NatGeo that's about 2-3 dB with no shelf; on k434e, most of it.
- **The eval's talk balance** (2-8 kHz) on NatGeo reads -2.5 / -2.1 / -1.8. Harsh parts against the talk stay put: +3.3 / +3.4 / +3.5.

### Built into lib (2026-10-24)

`lib/dsp-worklet.js` is `w-calm10u3t-m30-g3.js`, its constants turned into settings:
`guardStartUnder` (Sleep 3, others 0; it replaces the variant's "memory of 300 s means Sleep" test),
`strainedDb` 6, `strainRaisedDb` 3, `strainMemory` 30. They're in `DEFAULTS`, `RANGES` and
`DSP_PARAM_KEYS`, with no slider (like `guardMemory`). 2.3 settings take them from the preset they
were on, so Sleep stays shown as Sleep. The meters also carry `believedDb` and `startDb`, and the
trace's "Taming starts here" follows the believed normal.

**One change from the variant: strain is checked before the belief.**
- **The bug, found by a new engine check:** a stream opening on a strained, pulsing yell.
  - Normal was learned from the yell in its first second, and in that same block the calm belief, with no strain remembered yet, believed it at once.
  - The raised-voice gate then measured from that new belief, so the yell was never "raised" and never held.
- **Now strain is measured against the threshold defended until that block.** The synthetic yell is held: on Sleep, its first 3 s come out +2.3 dB over the talk's level (today +5.7).
- **Every dataset recording comes out bit-identical to the variant,** Sleep and Stream (`variants/results/same-lib-vs-m30g3.txt`). In real clips, normal and the strain register in different blocks.

**Other differences, none of them heard in the renders:**
- **A preset change** forgets the carry when the config arrives, not at the next block.
- **The site's volume moving** shifts the believed normal and the carried level along with normal.
- **The level listened to lately** is stored as Float32 like the momentary history (the values were already Float32).

**New engine checks** (`bench.opening`, `bench.louderAfter`), Stream and Sleep:

| | today (36483c5) | lib |
|---|---|---|
| Calm talk opening at -14: its first seconds against where it settles, Stream / Sleep | -0.1 / -0.3 | same |
| A strained yell opening (+10 dB): its first 3 s over the talk's level, Sleep | +5.7 | +2.3 |
| The talk after that yell, its first seconds against where it settles, Stream / Sleep | -10.0 / -7.9 | -3.3 / -1.6 |
| The talk after a quiet bright sound (-30), Sleep (without the raised gate: -2.0) | -0.4 | +0.2 |
| A video 10 dB louder after one at -34, its first 3 s over it, Stream / Sleep | +9.2 / +4.1 | +4.5 / +3.1 |

- **The bench's resets now land where they're sent:** the render waits 100 ms while suspended, so the worklet reads the message. Without the wait, an offline render never got it. Firefox can't suspend an offline render, so those two checks run in Chromium only, like the volume-steps check.
- **Also new:** the 2.3 settings upgrade check.
- **Engine suite:** Chromium 239/239, Firefox 230/230.

**The full dataset scorecard** (`tools/eval-dataset.js`, all four presets, 24 recordings, 27 marked loud parts; `variants/results/eval3-lib.txt` against `eval3-today.txt`, today being 36483c5's worklet):

| | today | lib |
|---|---|---|
| Sleep: loud parts over the talk, at their loudest / first 2 s / whole | +7.3 / +7.8 / +5.0 | +6.1 / +6.7 / +4.0 |
| Sleep: 1-4 kHz of loud parts over the talk's | +7.7 | +4.8 |
| Sleep: cutting the talk, range, harsh parts over the talk, talk balance | 20.8%, 10.8 LU, +3.3, -1.01 dB | 24.5%, 10.5 LU, +2.3, -0.78 dB |
| Stream: loud parts at their loudest / first 2 s | +7.5 / +8.0 | +7.0 / +7.5 |
| Stream: cutting the talk, harsh parts, talk balance | 12.2%, +3.5, -0.42 | 13.0%, +3.5, -0.42 |
| Gentle: loud parts at their loudest, cutting the talk | +9.3, 5.3% | +9.6, 4.8% |
| Movie: loud parts at their loudest, cutting the talk | +8.4, 12.0% | +8.4, 12.0% |

- **Most of the gain is vp05dspr:** Sleep +13.0 to +5.9, Stream +11.8 to +8.9. Its talk is held 74.5% of the time on Sleep (4.6% today), most of the rise in "cutting the talk". Its talk balance reads +5.9, the known artifact of the eval's talk selection.
- **Small costs:** t5tkhfzr on Sleep +7.4 to +7.8 (cut 30% to 38%); 5eak67hd +3.5 to +4.2 on Sleep, +3.7 to +4.3 on Stream; 4cbdjvb8's talk balance on Sleep -1.5 to -2.9 (its talk comes out louder, so the harsh-sound shelf catches more: task 4).
- **k434e on Gentle reads +5.8 to +7.3, but its loud parts come out identical** (Chromium and Node renders agree). Its last 1.5 s, marked harsh, are cut 3.5-4 dB more: on Gentle, which never reads strain, the belief follows the last 20 s of talk down faster than normal does. The eval counts that moment as talk, so the talk level drops 1.5 dB.
- **wssp571g on Gentle:** its talk is cut 11.9% of the time instead of 24.5%.

### Task 4: the harsh-sound stage and calm speech (started 2026-10-24)

**Where the stage cuts calm talk** (`harsh-scan.js` on lib, Sleep). Its shelf cut adds up to 7785 dB·s on the talk outside the marked parts and 348 inside the marked harsh parts; NatGeo 23 Oct's narration takes 107.5. It answers sibilants and bright syllables: a 100 ms balance passing the usual one by 3 dB.

**Skipping speech by its strain doesn't separate them.** The marked harsh parts' speech reads a median 3 s strain of 1.2 dB, the talk's 0.8. Skipping speech under 3 dB of strain takes 58% of the cut off the talk and 34% off the harsh parts (9fmyzw9n keeps 29% of its cut).

**How long the brightness lasts does** (`harsh-rules.js`, what each rule aims for, as % of today's):

| rule (Sleep) | talk | NatGeo's talk | marked harsh |
|---|---|---|---|
| a 0.6 s balance also 1 dB past the allowance | 64% | 44% | 84% |
| the same, on speech only (alerts, crowds cut at once) | 68% | 53% | 88% |
| a 1 s balance also 1 dB past it | 55% | 33% | 82% |
| the same, on speech only | 60% | 43% | 86% |
| skip speech under 3 dB of strain | 50% | 49% | 73% |

- **The candidates are the speech-only ones:** `w-hl0.6s1sp.js` and `w-hl1s1sp.js`. Only speech the speech gate recognises has to stay bright for the shelf to cut. Measured with the shelf's attack and release (`harsh-scan.js`), the talk keeps 62% and 53% of today's cut, NatGeo 23 Oct 60% and 45%, the marked harsh parts 88% and 83%.

**Renders against their input** (`bands.js`, tone relative to the body; lib / 0.6 s / 1 s):

| | 4-8 kHz | 8-16 kHz air |
|---|---|---|
| NatGeo 23 Oct, Sleep (with the -4 dB shelf) | -4.5 / -3.2 / -2.8 | -5.7 / -4.6 / -4.3 |
| NatGeo 23 Oct, Stream | -3.0 / -1.4 / -1.0 | -2.4 / -1.1 / -0.8 |
| k434e's harsh part (0:14.9-0:26.8), Sleep | -5.5 / -5.3 / -5.2 | -7.5 / -7.4 / -7.3 |
| 5eak67hd's long harsh part (0:23.4-0:35.2), Sleep | -6.6 / -6.5 / -6.5 | -9.7 / -9.6 / -9.6 |
| 9fmyzw9n's harsh stretch (0:03.5-0:13.2), Sleep | -2.6 / -1.7 / -1.0 | -2.5 / -1.5 / -1.4 |
| rqyr58kg's strained voice (0:24.2-0:36), Sleep | -1.8 / -1.3 / -1.3 | -3.6 / -3.1 / -3.1 |
| mpw9gysz's harsh part (0:07.5-0:10.8), Sleep | -10.6, all three | -11.3, all three |

- **9fmyzw9n loses about 1 dB of softening** in its harsh stretch, and rqyr58kg 0.5 dB. The shelf took little of rqyr58kg's strained voice even now (a mean 0.42 dB over it; 0.10 with either candidate): the raised-voice stage holds it.
- **Engine suite (Chromium):** 0.6 s passes 239/239. 1 s fails 3: the bench's crowd and cymbal hits pulse like speech, so its second harsh part (3 s) comes out only 2.3 dB softer at the edge, against at least 4. It would need that fixed before it could ship.
- **In the player** (`node variants/ab.js`), first round, "Harsh sound leaves calm talk alone": NatGeo on Sleep and Stream, k434e, 5eak67hd, 9fmyzw9n, rqyr58kg and mpw9gysz, each as lib, 0.6 s and 1 s.

**The listener's blind picks** (`variants/results/ab-picks.jsonl`):
- **1 s** on NatGeo (Sleep and Stream), 9fmyzw9n and mpw9gysz;
- **0.6 s** on k434e;
- **lib** on 5eak67hd and rqyr58kg. Both were picked inside a raised, harsh voice (0:30.1 and 0:29.4).

Their verdict: "keep calm talk bright (the 1 s rule), and soften raised or strained voices quickly, like lib." No more rounds; they judge the result in real use.

**Built into lib: the hybrid (`w-hl1s1calm13.js`).**
- **Calm talk keeps its brightness.** Speech that pulses, isn't raised (its last 3 s under 1 dB over normal) and isn't strained (under `strainedDb`) is only cut while a 1 s balance is also 1 dB past the allowance.
- **Everything else is cut at once, as lib did:** a raised or strained voice, anything that isn't speech, and calm talk 13 dB or more past the allowance.
- **Why the 13 dB.** The bench's crowd and cymbal hits (noise above 3 kHz) pulse like syllables, so they passed as calm talk. That's how the 1 s versions failed three checks (their second 3 s part only 2.3 dB softer).
  - With the 13 dB limit they come out 6.2-7.0 dB softer, against lib's 6.7-7.2 (the check needs 4).
  - 10 dB also passed, but held 9fmyzw9n's 0:03.5-0:13.2 stretch back from the 1 s version (30.5 against 28.2 dB·s).
- **The raised condition is the one the lib picks need:** without it, 5eak67hd's harsh moments after 0:36 get 8.2 dB·s instead of 20.4, and rqyr58kg's strained voice 1.2 instead of 4.5.

**Shelf cut per clip** (Sleep, dB·s, Node; less is brighter; `variants/results/t4-cuts-by-clip.txt`):

| | lib 9d17670 | 0.6 s | 1 s | hybrid |
|---|---|---|---|---|
| NatGeo 23 Oct | 86.3 | 51.8 | 39.6 | 39.8 |
| NatGeo 22 Oct | 44.4 | 16.8 | 13.9 | 15.7 |
| 9fmyzw9n (0:03.5-0:13.2) | 42.7 (32.6) | 34.1 (28.6) | 33.7 (28.2) | 34.7 (28.2) |
| mpw9gysz | 69.4 | 60.0 | 56.9 | 57.0 |
| k434e (harsh part 0:14.9-0:26.8) | 83.6 (56.0) | 76.8 (55.0) | 72.9 (54.1) | 83.3 (55.8) |
| 5eak67hd (harsh moments 0:36-0:52) | 116.2 (22.4) | 102.4 (12.4) | 94.6 (6.2) | 109.4 (20.4) |
| rqyr58kg (strained voice 0:24.2-0:36) | 32.3 (5.0) | 11.2 (1.2) | 5.3 (1.2) | 8.6 (4.5) |

- **It matches the picks.** NatGeo, 9fmyzw9n and mpw9gysz come out as the 1 s version. k434e, 5eak67hd's harsh moments and rqyr58kg's strained voice come out as lib.
- **Two small departures,** both following the rule the listener stated:
  - 9fmyzw9n's last marked loud part (0:30.9-0:33.3) is a raised voice, softened like lib: 1.0 dB·s, about 0.5 dB of air.
  - rqyr58kg's calm talk before the strained voice (0:18-0:24.2) is as bright as the 1 s version: 4.1 dB·s against lib's 14.8.

**Every suite passes:**
- engine: Chromium 239/239, Firefox 230/230;
- extension end to end: Chromium 94/94, Firefox 21/21.

**The full scorecard** (`variants/results/eval4-t4.txt` against `eval3-lib.txt`; Gentle and Movie have no harsh-sound stage and are unchanged):

| | lib 9d17670 | hybrid |
|---|---|---|
| Sleep: talk balance / harsh parts over the talk | -0.78 / +2.3 dB | -0.55 / +2.5 dB |
| Sleep: loud parts at their loudest / first 2 s | +6.1 / +6.7 | +5.9 / +6.5 |
| Stream: talk balance / harsh parts over the talk | -0.42 / +3.5 dB | -0.20 / +3.8 dB |
| Stream: loud parts at their loudest / first 2 s | +7.0 / +7.5 | +6.8 / +7.3 |
| NatGeo 23 Oct's talk balance, Stream / Sleep | -1.5 / -2.5 dB | -0.5 / -1.5 dB |
| NatGeo 22 Oct's talk balance, Stream / Sleep | -0.3 / -0.9 dB | -0.1 / -0.8 dB |

- **What's left of NatGeo's dulling on Sleep is mostly the -4 dB shelf,** which the listener kept.

### The taming threshold (2026-10-30)

The listener asked for the flaw in the taming threshold. Three, all fixed:

**1. A new video's first 100 ms were tamed from -23 LUFS, whatever the preset.**
- **Why:** a reset set the believed normal to the engine's default, -23. The preset's start (the comfortable level, `guardStartUnder` under it, or the carry if lower) was only applied at the first 100 ms block.
- **How much:** on Sleep the threshold sat at -20.5 instead of -31. On Stream after a quieter video it sat at -20 instead of the carried level.
- **When it showed:**
  - the engine's first video;
  - the next video after a paused tab's audio was suspended (10 s);
  - a reset while sound plays.
- **When it didn't:** silence processed after a reset already applies the start (`rest()` keeps running the blocks), so a gap between videos hid it.
- **Why the checks missed it:** -23 is exactly Stream's start (-20 - 3), and the opening checks average over 1-3 s.
- **The fix:** `startOf()`, used by `resetAnalysis()` as well as every block.
- **New engine checks** (`bench.firstMoments`): the loudest 50 ms of a loud opening's first 120 ms against the loudest of what follows until its normal is known (0.15-0.9 s). The "after a quieter video" case runs in Chromium only, like the other reset checks.

| loudest 50 ms of the first 120 ms, over what follows | before | after |
|---|---|---|
| Stream, a -14 LUFS opening | 0 | 0 |
| Sleep, a -14 LUFS opening | +10.0 | +0.2 |
| Stream, the same after a video at -34 (reset as its sound arrives) | +12.1 | 0 |
| Sleep, the same | +11.5 | +0.2 |

**2. A stream held because it isn't believed yet kept the speech room.**
- **Why:** the room's fade measured the climb over the *measured* normal, while the threshold sits on the *believed* one. A stream that opens mid-yell has the yell as its measured normal, so the yell never climbed and kept the full 3 dB.
- **On Sleep:** that cancelled `guardStartUnder`. vp05's held yell came out at the comfortable level, not 3 dB under it.
- **The fix:** the fade now measures from the believed normal. Nothing changes while the two agree, which is almost always for calm talk.
- **Dataset scorecard** (`variants/results/eval5-fix.txt` against `eval5-base.txt`, base being b8e4a89):
  - Stream: loud parts at their loudest / first 2 s / whole +6.8 / +7.3 / +4.7 → +6.7 / +7.2 / +4.5.
  - Sleep: +5.9 / +6.5 / +3.8 → +6.0 / +6.5 / +3.9.
  - Gentle and Movie are unchanged (no speech room).
- **vp05dspr:**
  - Sleep: its worst 3 s come out +6.3 → +4.7. Its loud parts are unchanged in absolute level.
  - Its talk between the yells comes out 1 dB quieter (held 77.3% of the time against 74.5%).
  - Stream: worst 3 s +7.7 → +6.5; its third loud part +3.8 → +1.2.
- **The cut elsewhere** (guard or raised voice, Sleep, dB·s): NatGeo 23 Oct +0.3 over 70 s, rqyr58kg +1.0 over 36 s, k434e +0.4 over 33 s.
- **Brightness is unchanged.** The harsh-sound shelf cuts exactly the same on vp05, NatGeo 23 Oct, rqyr58kg and k434e (Sleep), and the guard is broadband. NatGeo 23 Oct's talk balance stays -1.5 (Sleep) / -0.5 (Stream).
- **The summary's Sleep brightness rows all move with vp05 alone:**
  - talk balance -0.55 → -0.88 (-0.86 → -0.86 without vp05);
  - harsh parts over the talk +2.5 → +3.6;
  - loud parts' 1-4 kHz +4.6 → +7.0.
  - vp05's talk is measured 1 dB lower, so its known +5.9 talk-balance artifact is gone (now -1.2). Its harsh parts read 11.8 over the talk, as on the other presets, where they read 4.7 before.

**3. The trace's "Taming starts here" sat too high.** It included the full speech room even when the guard had faded it, and it marked the centre of the guard's 4 dB knee, 2 dB over where cutting starts.
- **Now:** the line is the foot of the knee, with the room the guard is giving at that moment.
- **Jitter:** on NatGeo 23 Oct (Sleep) the line moves over 2 dB between meter ticks 0.3% of the time (0.1% before); on k434e 2.4%, where the yells take the room away.
- **Not on the line:** the raised-voice stage judges the last 3 s against the talk, so it can still cut under the line.

**Every suite passes:**
- engine: Chromium 243/243, Firefox 232/232;
- extension end to end: Chromium 94/94, Firefox 21/21.

## Measurement gotchas

- **Meters tick 20 times a second:** seconds are the count divided by 20.
- **Reset at exact sample positions.** In offline renders, a reset sent from the page lands late, or never. `seq2.js` builds the resets into the worklet copy. Late resets once showed an ad +8.8 dB over NatGeo in every variant, which was wrong. The engine bench suspends the render, sends the reset and waits 100 ms before resuming; then it lands in the gap.
- **Compare ads in integrated loudness** (BS.1770, gated), not talk medians: a dense ad's median sits at its upper quartile, a documentary's 6 dB under.
- **"Held" means** the believed normal is more than the preset's headroom under the measured one.
- **The eval skips** the first 10 s of reference recordings (3 s of clips), so it hides part of a hold.
- **The music-only ad never counts as speech,** so it never gets believed. Use the voice-over ad.
- **NatGeo 23 Oct is only 70.3 s.**
- **Sleep's tone EQ runs outside the worklet,** so heard levels need the bench page, not Node.
- **Before captions tests,** clear the reused profile's service-worker ScriptCache and Database.
- **Test browsers** always run silent and GPU-free.
- **A monitor switch can crash the machine,** and the reboot wipes `/private/tmp`. Keep work in the repo.

## Next tasks, in order

1. **The Stream-engaging carry:** done, kept by the listener.
2. **The listener's picks:** done. A 30 s strain memory, strain only when raised, Sleep's shelf kept at -4 dB (blind, three of three).
3. **Built into `lib/`:** done (see "Built into lib"). `dist/firefox` is rebuilt for real use.
4. **The harsh-sound stage leaves calm talk bright:** done (see "Task 4"). The listener judges it in real use. Sleep's 6 kHz shelf stays at -4 dB and the 60 Hz cut stays.
5. **The burst-edge fix:** a burst's abrupt edges pulse like syllables, count as speech, and hold normal halfway (-14 dB).
6. **The integrated-loudness comfortable level** (density).
7. **Squash onto master:** done 2026-10-30, with the taming threshold fix, and released as 2.4.0 (tag v2.4.0, zips in `dist/`). Uploading to the stores is the listener's.

Parked: the guard's speech room dropping at once on a +10 dB jump; a parametric EQ.
