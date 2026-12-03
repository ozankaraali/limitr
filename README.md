<p align="center">
  <img src="docs/store/promo-marquee-1400x560.png" alt="Limitr: tames sudden loud spikes. Alerts, blerps and sudden yelling are pulled back the moment they jump. Normal talking stays untouched." width="100%">
</p>

<p align="center">
  A browser extension for Chrome and Firefox that tames sudden loud spikes (alerts, blerps,
  yelling streamers, explosions) so you can watch at night, or fall asleep to a stream, without
  being jolted awake. Normal audio passes through untouched.
</p>

<table align="center">
  <tr>
    <td valign="top"><img src="docs/assets/popup-main-night.png" alt="Limitr at night, catching an alert and a yell" width="250"></td>
    <td valign="top"><img src="docs/assets/popup-main-day.png" alt="The same screen in the day theme" width="250"></td>
    <td valign="top"><img src="docs/assets/popup-finetune-night.png" alt="Fine-tune with the live loudness strip" width="250"></td>
  </tr>
</table>

## What it does

Limitr learns how loud the stream normally is and pulls anything that jumps well above that back
down within milliseconds, before the loud part reaches your ears. A yelling fit stays tamed for as
long as it lasts. A stream that is louder than the preset's comfortable level is turned down to it,
smoothly. Quieter sound, like a streamer who starts whispering, is left alone. Set the volume once,
where quiet talking is easy to hear, and leave it running.

The popup shows a live loudness trace: purple is what you hear, gold is what Limitr shaved off, and
the dashed line is where taming starts. Limitr works whether the popup is open or not; the trace
opens on the last 10 seconds, so you can see what just happened. It counts the spikes it caught and how hard it cut the
biggest one. The toolbar icon tells you the state at a glance: gray when Limitr is off, purple when
it's on, gold while it's working on the tab, and red when sound is playing unprotected and Limitr
needs you (the popup says what to do).

| Preset | What it does |
|--------|--------------|
| Off | Audio plays exactly as the site sends it |
| Gentle | Steps in only when something is far louder than the talking around it; only very loud streams are turned down |
| Stream | Pulls alerts, blerps and sudden yelling back to a few dB above normal talking and softens their shrill edge; a voice raised or strained for seconds comes back to the talk; loud streams come down to one comfortable level |
| Sleep | Quiet and even: spikes barely rise above normal and lose their shrill edge, a raised voice stays at the talk, louder streams come down to one low level (quieter ones are left as they are), softer highs |
| Movie | Tames explosions and music stings, leaves dialog alone |
| 90s TV | Narrow, warm broadcast sound with a little tape hiss (pair it with the CRT look) |

You can save your own presets on the Fine-tune screen.

**Extras**

- **Live captions, on your computer:** detect the language automatically, or pick it: Moonshine
  for live English, QiTV ASR's
  [Turkish Moonshine](https://huggingface.co/ozankaraali/qitv-asr-tr-moonshine-small) with its
  Turkish language model for live Turkish (200 MB), Whisper for 14 other languages. Chrome and Edge can translate them
  with their on-device translator. For the other languages you can pick a faster, less accurate
  model (Whisper tiny, about twice as fast) or, on Chrome and Edge, a larger one that runs on the
  graphics card (410 MB). Save the transcript as a text file from the Captions screen.
- **Remove background noise:** RNNoise, running locally
- **Fine-tune:** spike guard, comfortable level, harsh sound, raised voice, peak limiter, tone (low/high cut
  and a 5-band EQ), a classic compressor, tape hiss, a mono fix and a CRT video look

## Results

**On real streams.** `tests/run-engine-tests.js` also plays two recordings from Kick through the
engine (when they're present locally): 5 minutes of a regular streamer who doesn't yell, with a
game bed between phrases, and a 33 s clip of a streamer who yells for more than half of it, with
calm talk between the yells, opened fresh. "Talking" is the stream's talking level, measured the
way BS.1770 does.

| Preset | Regular streamer: Limitr cutting | Talking −18.9 LUFS comes out at | Yelling clip: Limitr cutting | Calm talk −14.5 LUFS comes out at | Yells above the calm talk |
|--------|---:|---:|---:|---:|---:|
| Gentle | 0.7% of the time | −18.9 (untouched) | 64% | −16.1 | +7.4 → +3.9 dB |
| Stream | 2.1% | −20.8 (its −20 level) | 79% | −20.1 (its −20 level) | +7.4 → −0.4 dB |
| Movie | 1.4% | −19.3 | 81% | −17.8 (its −18 level) | +7.4 → +2.9 dB |
| Sleep | 4.1% | −28.9 (its −28 level) | 92% | −29.8 (its −28 level) | +7.4 → +1.0 dB |

Most of what remains on the regular stream falls in its first minute, while Limitr learns it. 2.1.2
cut the same regular stream 43–82% of the time and turned its talking down 10–18 dB. On the
yelling clip, Limitr is busy because the yells are most of it; 2.1.3 took the yelling for
normal within seconds and left the yells 7.3–7.9 dB over the calm talk.

**Harsh sound.** `node tools/eval-dataset.js` scores a dataset of 24 recordings (hour-long
sessions and clips from five Kick and YouTube streamers, and two recordings of a Turkish-dubbed
documentary channel as the calm reference) where a listener marked 39 moments as harsh. The
Stream preset takes them from 5.3 dB brighter than the streamer's usual talk to 3.5 dB on average
(a yelling clip's from 4.7 to 1.8 dB). In the engine test, a crowd or cymbals as loud as the talk
lose about 7 dB above 2 kHz while the talk around them keeps its tone to within 0.01 dB. On whole
sessions the talk's balance moves 0.4 dB on average, mostly from unmarked yelling and music, and
the documentary's 0.3 and 1.5 dB. In Stream and Sleep, the yells on the clip above come out about
1 dB softer than without it.

**On a synthetic stream.** The test also renders a synthetic stream through the real engine
in Chromium and Firefox: talking with a sudden yell, an alert chime and a clap, and a 20 s yelling
fit. Both browsers give the same numbers, except for 90s TV, whose compressor is the browser's
own (these are Chromium's). Spike figures are loudness above normal talking, for a stream at
−24 LUFS. In Stream, Movie and Sleep they stay within a few tenths of a dB of these at every
source level from −36 LUFS (a quiet podcast) to −10 LUFS (a loud Twitch stream). Gentle holds the
yell and the alert up to 3 dB lower from −18 LUFS up, and 90s TV's yell ranges from +8.1 dB on
the quietest stream to +6.1 dB on the loudest.

| Preset | Yell | Alert | Clap | 20 s yelling fit, 8 s in | Output peak |
|--------|-----:|------:|-----:|-------------------------:|------------:|
| Off | +13.4 dB | +16.6 dB | +8.0 dB | +10.5 dB | as sent |
| Gentle | +9.4 dB | +7.5 dB | +4.4 dB | +6.1 dB | −5.0 dBFS |
| Stream | +5.9 dB | +3.7 dB | −0.7 dB | +1.6 dB | −6.8 dBFS |
| Movie | +6.8 dB | +5.5 dB | +2.8 dB | +4.7 dB | −6.8 dBFS |
| 90s TV | +6.9 dB | +7.0 dB | +3.2 dB | | −11.7 dBFS |
| Sleep | +5.0 dB | +2.7 dB | −0.7 dB | −0.2 dB | −11.5 dBFS |

Where normal talking ends up, by how loud the stream is:

| Preset | Comfortable level | Quiet stream (−30 LUFS) | −24 LUFS | Loud stream (−10 LUFS) |
|--------|------------------:|------------------------:|---------:|-----------------------:|
| Gentle | −14 LUFS | unchanged | unchanged | −14.5 LUFS |
| Stream | −20 LUFS | unchanged | unchanged | −20.5 LUFS |
| Movie | −18 LUFS | unchanged | unchanged | −18.5 LUFS |
| Sleep | −28 LUFS | unchanged | −28.5 LUFS | −28.5 LUFS |

90s TV is −20 LUFS too, but its own tone and compressor shape the sound on purpose. While the
stream plays normally, the guard and the raised-voice stage stay idle: they don't touch plain
talking at any level. The tests also play about a minute of recorded speech (macOS `say`) through
every preset at −30 and −14 LUFS: Limitr cuts it by at most 0.1 dB (0.4 dB in Sleep).

The guard lets go 0.4 to 2.6 seconds after a spike ends, depending on the preset. Turning the
Limitr volume up or down changes how loud everything is and nothing else: the tests check that
the slider moves normal talking by exactly the same number of dB, and that spikes are tamed the
same at −12 dB (and at +6 dB in Stream and Sleep). Near full scale the limiter only ever makes
spikes smaller. With Limitr turned off, the audio is bit-for-bit what the site sent. The Off
preset adds only a constant 25 ms delay.

## How it works

```
source → [mono fix] → [noise removal] → [low cut → EQ → high cut] → [compressor]
       → spike guard + raised voice + harsh sound + comfortable level (20 ms lookahead)
       → [tape hiss] → volume
       → brickwall limiter (5 ms lookahead) → output
```

Stages in brackets are optional. Gains (the volume and the compressor's makeup) come after the
guard, so it always judges the stream itself: spikes are tamed the same at every volume, and the
slider only changes how loud it all is. The tape hiss joins after the guard so it's never mistaken
for the stream. The limiter's ceiling moves with the volume and never goes past 0 dBFS.

**Spike guard** (an AudioWorklet, `lib/dsp-worklet.js`):

1. Measures loudness the way broadcast meters do (K-weighted), three ways at once: a fast reading
   for hits, a 50 ms one for the start of a sustained sound, and a 400 ms one for what the ear
   hears. Each is compared after taking off the crest it normally has on this stream, so all
   three speak the same LUFS as the threshold.
2. Takes "normal" to be the talking level of the last 20 seconds, learned from speech only:
   speech pulses with its syllables (on 300 Hz–3 kHz), where ambience, a music bed or game sound
   barely do, so a documentary's quiet stretches between phrases don't drag normal down and then
   cut the narrator when they speak again. Until there is speech, a stream's first 5 s of sound
   stand in, and the first speech replaces them at once. As BS.1770 does when measuring
   a programme's loudness, anything more than 10 dB under the window's mean doesn't count: pauses,
   and the game or music bed between phrases (on a real stream that bed fills almost half the
   time, 27 dB under the voice). Of what's left, normal is where the talking usually sits (its
   upper quartile). Normal follows drifts of up to 3 dB around the level it is defending. A jump
   of more than 3 dB above that level, even one that builds over a few seconds (a mic or the
   music turned up on purpose), only becomes the new normal after it has lasted the preset's
   memory (15 s for Gentle, 30 s for Movie, 60 s for Stream, 5 minutes for Sleep; 20 s
   at most while Limitr is still learning a new stream), so a yelling fit stays a spike. A rise
   the size of a yell starts over whenever the stream is back at normal for 2 s, so a streamer
   who keeps yelling never teaches Limitr that yelling is normal. Only a rise of 12 dB or more in
   a stream's first 20 s, the voice arriving after an intro or a pause, is taken within 3 s.
   Coming back to the stream's familiar level is always allowed, so a quiet BRB screen doesn't
   leave the voice ducked. Sound quieter than −50 LUFS (an empty room, a muted mic while the
   streamer sets up) is never learned, normal is first learned from a second of sound, and
   whatever was cut before that is let go at once.
3. Doesn't trust a stream's first seconds, since a video can open mid-yell. A new stream starts at
   the preset's comfortable level (3 dB under it in Sleep), or at the level you've been listening
   to lately if that's lower, so an ad after a quiet documentary doesn't jump in. Calm talk, speech
   that pulses and isn't strained, is believed at its own level at once; anything louder that
   isn't calm talk (a yell, music) is believed halfway after 10 seconds. A strained voice (its
   1–4 kHz 6 dB brighter than this stream's usual talk) raised 3 dB over the believed normal plus
   the preset's headroom keeps anything from counting as calm for 30 seconds.
4. Anything louder than the normal it believes plus the preset's headroom (2.5 to 7 dB) is pulled
   back down. In Stream and Sleep, natural speech gets 3 dB more room for its own emphasis, fading
   out as the sound climbs past 6 dB over the normal it believes (3 dB in Sleep, where the onset of
   a yell or a raised voice is what wakes you), so a stream it doesn't believe yet gets none;
   sudden hits get at most 5 dB over their usual crest in every preset, the least that still
   leaves a real talker's consonants alone. The 20 ms lookahead lets the gain drop before the
   jump reaches the output.
5. The comfortable level turns the stream's normal loudness down to the preset's level within
   about a second when it's louder, and leaves quieter streams alone. Hyper-compressed, brickwalled
   streams (little spread between talking peaks and 20 s average loudness, or heavy clipping) are
   eased slightly lower to match natural speech comfort. A new video starts fresh, and the site's
   own volume slider acts like a plain gain.
6. Harsh sound (on in Stream and Sleep): handles four distinct kinds of harshness inside the same
   20 ms lookahead, with zero added latency:
   - **Real-time de-clipper:** detects recurring flat-top hard clipping at any playback volume
     (scale-invariant, so site volume normalization doesn't hide clipped mics) and reconstructs
     the clipped arches smoothly with cubic Hermite interpolation before EQ and limiting.
   - **Fast lookahead de-esser:** tracks 5.5–11 kHz sibilance against wideband speech and the
     talking level, catching sharp s/ş/ç spikes with a 7.2 kHz peaking cut (1.5 ms attack, 38 ms
     release) without dulling the vowel that follows.
   - **Broadband edge shelf & midrange / boxy guards:** learns the stream's usual balance while
     speaking cleanly, anchored by absolute ceilings so constantly shrill or clipped mics can't
     adapt away their own harshness. Softens sustained 2–8 kHz harshness (releasing quickly when
     clean speech returns so trailing vowels stay bright), eases resonant 500 Hz megaphone/proximity
     boxiness, and smooths piercing 2.8 kHz bite and clipping grit.
7. Raised voice (on in Stream and Sleep): a voice raised for seconds, or a strained one that's
   dense rather than loud, isn't a spike the guard can catch, so this stage watches the last 3 seconds.
   When they sit more than 1.5 dB over normal (0.5 dB in Sleep; 3 dB more while it's natural
   speech), the excess comes off within about a second, up to 10 dB, and a strained voice
   (brighter on 1–4 kHz against 150–600 Hz than this stream's usual talk) counts up to 3 dB
   louder. The last second starts the cut early and holds it while the burst goes on. It and the
   guard never add up: the larger cut wins.
8. A brickwall limiter at the end, also with lookahead, makes sure no sample goes over the ceiling.

**Compressor without the hidden boost:** Web Audio's `DynamicsCompressorNode` applies automatic
makeup gain that can't be turned off: +15.3 dB at −30 dB / 12:1. Limitr cancels it exactly, to
within 0.001 dB in both Chromium and Firefox, so the compressor never makes quiet audio louder.

**How Limitr listens:**

- **Inside the page** (default, every browser): each `<video>`/`<audio>` element, including players
  inside iframes, goes through the engine, and fullscreen keeps working. Limitr only takes over a
  player when the result is sure to be audible. Cross-origin media without CORS, DRM video and
  WebRTC calls are left alone, and the popup tells you when that happens.
- **Whole tab** (Chrome and Chromium): captures the tab's entire output, including protected video
  and Web Audio games. Chrome only allows this after you open the extension on the tab, so capture
  starts when you open the popup there. Fullscreen video stays inside the window while a tab is
  captured, and each captured tab gets its own volume.

## What's new in 2.7

Harsh sound taming in Stream and Sleep now handles hot, gain-maxxed, clipped and shrill microphones
as well as sudden alerts and yelling, with zero added latency (still 25 ms total):

- **Scale-invariant real-time de-clipper:** runs in place inside the 20 ms guard lookahead to
  detect recurring hard-clipped flat-tops at any volume scale (including YouTube's loudness
  normalization) and reconstruct the clipped arches smoothly. On a heavily clipped gain-maxxed
  voice recording (−8.3 LUFS, 2.8 LU loudness range), it restores ~5 dB of crest factor and smooths
  out clipping crunch before it hits EQ or the limiter.
- **Fast lookahead split-band de-esser:** catches sharp 6–8 kHz sibilant spikes in 1.5 ms and
  releases in 38 ms without dragging down the broadband 2 kHz shelf onto the vowel that follows.
- **Multi-band dynamic harshness & absolute anchors:** adds targeted 500 Hz boxy/proximity-mud and
  2.8 kHz midrange bite/clipping-grit guards alongside the 2 kHz edge shelf, and anchors baseline
  learning with absolute ceilings plus clean-speech gating so constantly shrill streams (such as
  `soner-mpw9gysz`, now −5.1 dB talk balance instead of adapting away) stay comfortable throughout.
- **Brighter clean speech:** asymmetric edge-detector release and fast speech-shelf release fix
  trailing-vowel dulling after bright consonants. On the clean NatGeo reference recordings, Stream
  talk balance improves to +0.0 dB (22 Oct) and −0.4 dB (23 Oct, up from −1.5 dB).
- **Density-aware comfortable level:** hyper-compressed, brickwalled streams above the comfortable
  level are eased slightly lower (up to 1.5 dB for density, plus up to 1.2 dB when actively
  clipping) to match natural speech fatigue, while quiet streams stay untouched.

## What's new in 2.6

Turkish captions now use a batched 4-path beam search with QiTV ASR's fused Turkish LSTM language
model (`lm/lm.int8.onnx`, 56 MB, added to `qitv-asr-tr-moonshine-small` at revision `9f30ce1c`
alongside the `a4dea612` encoder and decoder). On the model's held-out benchmarks, word error rate
drops by 1.6 to 3.7 percentage points everywhere (FLEURS 13.6 → 10.7%, Common Voice 13.1 → 9.7%,
MediaSpeech 13.4 → 11.7%, YouTube talk 28.7 → 25.0%, Drama A 14.5 → 12.2%, Drama B 17.3 → 15.0%,
Drama C 22.0 → 19.5%), matching or beating the twice-as-large medium model's plain decoding on
every public Turkish test set. Batching all four beams into a single decoder and LM call per step
with cached LM prefix states keeps it fast in the browser (0.27× real-time on 2 threads in Chrome,
0.43× on 1 thread in Firefox on a 2017 laptop) and cuts live word flicker by more than half. The
new files download once (200 MB), and earlier revisions are pruned from the browser's cache once
they are in.

## What's new in 2.5

Turkish captions now come from QiTV ASR's Turkish Moonshine small (144 MB, downloaded the first
time), trained further on Turkish TV dialogue. On five ten-minute stretches of hand-subtitled
Turkish (conversation, drama, film, a talk, a presenter) it gets 22.8% of words wrong live,
against 23.2% for ufak, and 18.7% against 22.1% sentence by sentence. It needs more of the
computer than ufak did: on one core of a 2017 laptop in Firefox, about 40% on a drama and 65% on
fast conversation. To keep up, each reading of the line being spoken goes on from the words the
last two readings agreed on, and a finished sentence reuses what its line already heard; a busy
computer refreshes the line less often, so a sentence then tends to appear whole. Captions now
start on Detect automatically in every browser (before, an English browser started on English); a
language you picked is kept. ONNX Runtime Web is updated to 1.31.1.

2.5.1: turning Limitr off now ends captions in every tab. Before, they kept transcribing while
Limitr was off, and since the captions switch is greyed out then, the only way to stop them was to
turn Limitr back on first. Turning Limitr back on leaves captions off.

2.5.2: Turkish captions read the re-quantized files of QiTV ASR's Turkish Moonshine small
(revision 32b7dbe8, 2026-11-29): the same size and speed, the 8-bit weights closer to the
full-precision model. They download once (144 MB), and the earlier files are deleted from the
browser's storage once they are in.

## What's new in 2.4

Turkish captions now come from ufak AI's ufakzeka-kulak, live, about a second behind the words in
clean speech. A word shows once two readings of the line agree on it, or once ufak is at least 90%
sure of it, so the words you've read almost never change. Limitr also no longer trusts a video's
first seconds: a clip that opened mid-yell used to have the yell taken for its normal level, and
its yells came out 13 dB over the talk in Sleep, now 6.3. A new video starts at the comfortable
level (3 dB under it in Sleep) from its first moment, and calm talk is believed at its own level at
once. The harsh-sound stage leaves calm talk's brightness alone, so a documentary's narration comes
out 1 dB brighter in Stream and Sleep. The volume slider moves in whole dB.

## What's new in 2.3

A calm documentary now comes out as it went in. 2.2 could take a documentary's opening ambience
for normal and then cut every narration phrase after it: on a Turkish-dubbed NatGeo night
recording it cut the narration by 5.2 dB in Stream, where 2.3 cuts it by 0.6 dB. Normal is now
learned from speech, and natural speech gets 3 dB more room before the guard steps in
(Fine-tune → Spike guard). Stream and Sleep also bring a voice raised for seconds, or a strained
one, back near the talk (Fine-tune → Raised voice): a streamer's long yells come out at
most 1.4 dB over their talk in Stream, against 2.6–4.5 dB. After a quiet intro or a long setup the
voice is cut for about a second instead of up to 24 s, and Sleep no longer lifts quiet streams.

2.3.1: the popup counts a raised voice it turned down as caught, as its trace already showed, and
when nothing has been caught but Limitr is evening the sound out, it says so instead of "Nothing
too loud yet".

## What's new in 2.2

Stream and Sleep now take the shrill edge off a yell into the mic, a piercing alert or a cheering
crowd while it lasts, measured against how the stream usually sounds, so normal talk keeps its
tone (Fine-tune → Harsh sound). Limitr's processing takes about a third less CPU, and a paused
tab costs nothing extra after 10 seconds: before, it kept the browser's real-time audio running at
5–8% of a core. A stream that opens on room noise while the streamer sets up no longer has its
voice cut for the rest of the clip, and the popup's trace opens on the last 10 seconds, kept while
the popup was closed.

## What's new in 2.1

An independent audit of the maths and a review of the chain design, both measured on streams from
−36 to −10 LUFS, found the 2.0 guard working against itself on louder streams. YouTube plays
around −14 LUFS, and there 2.0 turned normal talking down 5–7 dB and rode it constantly. 2.1
replaces the guard's fixed ceiling with a comfortable level per preset, and holds a yelling fit
down instead of accepting it after 6–8 s. On louder streams the guard now stays idle on normal
talking. Tape hiss and compressor makeup no longer fight the guard, and the spike counter and
"biggest cut" now report what you heard.

## What's new in 2.0

2.0 rebuilds Limitr around one job: tame sudden loud spikes without touching everything else. In
1.x, the presets were mostly making things worse.

**What was fixed**

- **Quiet audio got louder.** Every 1.x compressor preset carried the browser's hidden makeup gain,
  so normal talking was boosted while the meter showed heavy reduction. 2.0 cancels that boost.
- **Auto-gain fought the compressor.** It boosted straight back whatever the compressor took off,
  so the 1.x Anti-Scream preset only reduced a scream by about 0.5 dB. 2.0 has no auto-gain;
  the spike guard decides from the stream's own normal level instead.
- **Makeup gain clipped loud sources.** 2.0 has no makeup boost, and a lookahead limiter holds
  the ceiling.
- **Exclusive mode never started on its own.** Chrome only lets an extension capture a tab after
  you open it there. Whole tab now starts when you open the popup, and Inside the page covers
  everything else.
- **Some players went silent.** Routing cross-origin or DRM media through Web Audio mutes it. 2.0
  leaves those players alone, and the icon turns red so you know.
- **Firefox works.** 2.0 runs on Firefox 140 and newer and is tested in real Firefox.
- **12 overlapping presets became 6.** Each one is checked against measured targets on every test
  run (the Results table above).

**New design**

- A new mark: one period of a sine wave on a line that runs past it, a signal held in bounds.
- Night and day themes that follow your system: cool graphite with purple at night, warm paper by
  day. Type is IBM Plex Sans.
- A live loudness trace and a caught-spike counter on the main screen. Fine-tune, captions and
  "How Limitr listens" each get a screen of their own.
- Toolbar icon states: gray, purple, gold and red.

**Faster.** Medians from the benchmarks in `tests/bench/`, before → after this release's
performance pass:

| What | Before | After |
|------|-------:|------:|
| Service worker CPU per page load (page with 20 iframes, nothing playing) | 196 ms | 13 ms |
| Toolbar icon calls per ordinary page load | 22 | 0 |
| Popup: live meters on screen after opening | 111 ms | 58 ms |
| Popup: main-thread time while open (main screen) | 23 ms/s | 13.5 ms/s |
| Whisper, one 8 s sentence (Chrome, 4 threads) | 4.9 s | 2.3 s |
| Moonshine, one 8 s sentence (Chrome) | 1.07 s | 0.66 s |
| First caption with "Detect automatically" (captions test) | 24 s | 12–14 s |

Firefox can't share memory between threads in extension pages, so Whisper stays single-threaded
there, at about 5 s per sentence.

## Installation

### From a release

Download the zip for your browser from [Releases](https://github.com/ozankaraali/limitr/releases).

- **Chrome, Edge and other Chromium browsers:** unzip `limitr-<version>-chrome.zip`, open
  `chrome://extensions/`, turn on Developer mode, click **Load unpacked** and pick the unzipped folder.
- **Firefox 140 or newer:** open `about:debugging#/runtime/this-firefox`, click **Load Temporary
  Add-on** and pick `limitr-<version>-firefox.zip`. Temporary add-ons are removed when Firefox
  restarts; permanent installs need the add-on to be signed by Mozilla.

### From source

- **Chrome:** load this folder with **Load unpacked**, or run `npm run build:chrome` and load
  `dist/chrome`.
- **Firefox:** run `npm run build:firefox` and load `dist/firefox/manifest.json` as a temporary
  add-on.

## Development

```
npm install
npx playwright install chromium firefox
npm test                 # engine checks in Chromium + Firefox, and Chromium end-to-end
npm run test:firefox     # end-to-end in your installed Firefox
npm run test:captions    # live captions with the real speech models (macOS, uses `say`)
npm run lint:firefox
npm run build:chrome     # dist/chrome
npm run build:firefox    # dist/firefox
npm run release          # both, zipped into dist/ for a release
npm run icons            # toolbar and app icons from icons/mark.svg
npm run store-art        # README screenshots and store artwork in docs/store/
```

- Test browsers run headless, silent (no audio device is opened) and off the GPU.
- `node tests/run-asset-tests.js` checks the icons and artwork, and checks that each package holds
  everything the add-on loads and nothing else.
- **Debug harness:** right-click the toolbar icon and choose Debug Harness to play any recording
  through the engine, watch the trace and compare all presets offline.
- **Benchmarks** in `tests/bench/` measure page-load cost, popup speed and caption latency. Pass
  `--ext=DIR` more than once to compare copies of the extension.
- **Limiting cost** on real recordings (set `LIMITR_RECORDINGS`, or pass `--file=` any recording):
  `node tests/bench/worklet-bench.js` times the worklet in Node per preset (`--profile` for its
  hot lines, `--exact` to check that a speed fix leaves every output sample unchanged);
  `node tests/bench/engine-cpu-bench.js` renders through the whole engine in Chromium;
  `node tests/bench/engine-realtime-bench.js` measures a playing, paused and switched-off page in
  real time. Pass `--worklet=FILE` more than once to compare copies of `lib/dsp-worklet.js`.

## Privacy

Limitr doesn't collect or send anything. Audio is processed in your browser. Captions run on your
computer; the speech models are downloaded once from Hugging Face. See the
[privacy policy](docs/PRIVACY.md).

## License

[MIT](LICENSE). Ozan Karaali
