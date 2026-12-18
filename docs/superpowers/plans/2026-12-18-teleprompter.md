# Prompty Teleprompter Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A free, static web-page teleprompter that records the front camera in a chosen social format and quality, with a manual speed slider or a karaoke "follow my voice" mode.

**Architecture:** Static site, no build step, no server. Pure logic (format/crop math, voice-follow matching) lives in small ES modules tested with Node's built-in runner. `src/app.js` wires the UI: camera → `<canvas>` (cropped to the format) → `canvas.captureStream()` + mic audio → `MediaRecorder`. The canvas is also the on-screen preview, so what you see is what records; the script is a DOM overlay and never touches the canvas.

**Tech Stack:** HTML/CSS, vanilla JS ES modules, Web Speech API (`SpeechRecognition` / `webkitSpeechRecognition`), MediaRecorder, `node --test`, Playwright (pre-installed) for the browser check.

**Spec:** `docs/superpowers/specs/2026-12-18-teleprompter-design.md`. The owner's draft page (pasted in conversation) is the starting point for look, countdown, save/share and wake-lock behavior.

## Global Constraints

- Free, no accounts, no server, no npm dependencies at runtime. Must work when served as static files over https.
- Formats: 9:16 "Reels · TikTok · Shorts", 16:9 "YouTube", 1:1 "Square", 4:5 "Feed".
- Qualities: 720p, 1080p, 4K (short side 720 / 1080 / 2160), 30 or 60 fps, limited to what the camera reports.
- The script is never drawn into the recording.
- Recording starts before the 3-second countdown (as in the draft) so the start is never clipped.
- Voice mode is best-effort; manual mode must always work.

## Review Focus

1. Browser without speech recognition (Firefox, some in-app browsers): the 🎤 switch is disabled with a short reason; manual slider keeps working. — Task 4 e2e.
2. Chrome's recognizer stops by itself after silence: while voice mode is on, it must restart automatically, not silently freeze the script. — Task 4 e2e (fake recognizer fires `end`).
3. Speaker repeats a phrase that appears earlier in the script, or ad-libs: the highlight never jumps backwards and does not leap far ahead. — Task 2 tests.
4. Camera can't do the chosen 4K/60: unsupported chips are disabled; request uses `ideal` not `exact` so the camera still opens. — Task 1 tests (`supportedQualities`) + Task 3 e2e.
5. Empty script on "Open camera": show "Paste your script first" instead of opening an empty prompter. — Task 3 e2e.

---

### Task 1: Scaffold + format math

**Files:**
- Create: `package.json` (`"type": "module"`, `"scripts": {"test": "node --test tests/", "serve": "python3 -m http.server 8000"}`), `.gitignore` (`node_modules/`)
- Create: `src/formats.js`
- Test: `tests/formats.test.js`

**Interfaces:**
- Produces:
  - `FORMATS: {id: 'vertical'|'youtube'|'square'|'feed', label: string, ratio: number}[]` with ratios `9/16, 16/9, 1, 4/5`, in that order.
  - `QUALITIES: {id: '720p'|'1080p'|'4k', short: number}[]` = 720, 1080, 2160.
  - `cropRect(srcW, srcH, ratio) -> {sx, sy, sw, sh}`: largest centered crop of the source with width/height = ratio; `sw`,`sh` = `Math.round`, `sx`/`sy` = `Math.round((src - s) / 2)`.
  - `outputSize(short, ratio, maxW, maxH) -> {width, height}`: short side = `short`, long side = `short / min(ratio, 1/ratio)` (ratio<1 → width=short; ratio≥1 → height=short). Then scale down uniformly (never up) to fit `maxW×maxH`; round both to even integers.
  - `supportedQualities(caps) -> string[]`: `caps` is `track.getCapabilities()`-shaped (`{width:{max}, height:{max}}`) or `{}`; a quality is supported when `max(width.max,height.max) >= short*16/9 * 0.95`. Empty/unknown caps → `['720p','1080p']`.
  - `supportsFps(caps, fps) -> boolean`: `caps.frameRate?.max >= fps`; unknown → `fps === 30`.

- [ ] **Step 1: Write failing tests** in `tests/formats.test.js` (`node:test`, `node:assert/strict`):
  - `cropRect(1920,1080,9/16)` → `{sx:656, sy:0, sw:608, sh:1080}`
  - `cropRect(1080,1920,16/9)` → `{sx:0, sy:656, sw:1080, sh:608}`
  - `cropRect(1920,1080,1)` → `{sx:420, sy:0, sw:1080, sh:1080}`
  - `outputSize(1080, 9/16, 4000, 4000)` → `{width:1080, height:1920}`; `outputSize(1080,16/9,4000,4000)` → `{width:1920,height:1080}`; `outputSize(2160, 4/5, 4000, 4000)` → `{width:2160, height:2700}`
  - no upscaling: `outputSize(1080, 9/16, 608, 1080)` → `{width:608, height:1080}`
  - `supportedQualities({width:{max:1920},height:{max:1080}})` → `['720p','1080p']`; with `3840×2160` → all three; `{}` → `['720p','1080p']`
  - `supportsFps({frameRate:{max:60}},60)` true; `supportsFps({},60)` false; `supportsFps({},30)` true
- [ ] **Step 2:** `npm test` → FAIL (module not found).
- [ ] **Step 3:** Implement `src/formats.js` per the interfaces.
- [ ] **Step 4:** `npm test` → all pass.
- [ ] **Step 5:** Commit `package.json .gitignore src/formats.js tests/formats.test.js` — "Add format and quality math".

### Task 2: Voice-follow matcher

**Files:**
- Create: `src/follow.js`
- Test: `tests/follow.test.js`

**Interfaces:**
- Produces:
  - `normalize(word: string) -> string`: lowercase, strip apostrophes, strip everything except letters/digits (Unicode `\p{L}\p{N}`). `"Don't,"` → `"dont"`.
  - `tokenize(script: string) -> {text: string, norm: string}[]`: split on whitespace; tokens whose `norm` is empty are kept (so DOM indexes match) but never matched.
  - `createFollower(tokens, {lookahead = 12} = {}) -> {feed(spoken: string) -> number, reset(), get pos(): number}`. `pos` starts at `-1` (nothing read). `feed` takes the recognizer's transcript for the current utterance (interim or final, may repeat earlier words) and returns the new `pos`.

- [ ] **Step 1: Write failing tests:**
  - in-order reading: script `"Hello there my friends"`; `feed("hello")`→0, `feed("hello there my")`→2, `feed("hello there my friends")`→3
  - case/punctuation: script `"Don't stop, BELIEVING!"`; `feed("dont stop believing")`→2
  - skipped word: script `"hello big bad world"`; `feed("hello")`→0; `feed("hello big world")`→3
  - ad-lib ignored: script `"we ship today"`; `feed("we")`→0; `feed("we um basically")`→0
  - never backwards: script `"go team go team win now"`; after `feed("go team go team")`→3, `feed("go")`→3
  - no far jump: script of 30 words `w0 … w29` plus `"target"` at index 25; from pos 0, `feed("target")` → 0 (beyond lookahead 12)
  - short common word alone doesn't jump: script `"a cat sat on the mat and the dog ran"`; `feed("a cat")`→1; `feed("the")`→1; `feed("a cat sat on the")`→4
  - `reset()` returns `pos` to -1
- [ ] **Step 2:** `npm test` → follow tests FAIL.
- [ ] **Step 3: Implement.** Algorithm (not determined by the tests alone):
  ```
  feed(spoken):
    words = spoken.split(/\s+/).map(normalize).filter(Boolean)
    for i in 0..words.length-1:            # walk the utterance; forward-only so repeats are harmless
      w = words[i]; prev = words[i-1]
      for j in pos+1 .. min(pos+lookahead, tokens.length-1):
        if tokens[j].norm != w: continue
        nearStart = (j == pos+1)
        prevMatches = prev && any tokens[k].norm == prev for k in [max(0,j-3), j-1]
        if nearStart or prevMatches or (w.length >= 4 and w occurs once in window):
          pos = j; break
    return pos
  ```
- [ ] **Step 4:** `npm test` → all pass.
- [ ] **Step 5:** Commit — "Add voice-follow word matcher".

### Task 3: Teleprompter page (manual mode, formats, quality, recording)

**Files:**
- Create: `index.html` (markup + CSS; start from the owner's draft look), `src/app.js` (`<script type="module">`)
- Test: `tests/e2e.mjs` (Playwright; not picked up by `node --test tests/` — run it directly)

**Interfaces:**
- Consumes: `FORMATS, QUALITIES, cropRect, outputSize, supportedQualities, supportsFps` (Task 1); `tokenize` (Task 2).
- Produces (used by Task 4): script rendered as `<span class="w" data-i="N">` per token in `#text`; `scrollToWord(i)` and `setManual(on)` in `app.js`; `state.recording: boolean`.

Screens (keep draft IDs where they exist: `#setup #script #go #err #stage #count #rec #close #timer #done #play #info #save #again`):
- **Setup:** title, one-line description, textarea (saved to `localStorage` `tp-script`), "Open camera". Empty/whitespace script → `#err` = "Paste your script first." and stay.
- **Stage:**
  - `<canvas id="view">` fills the screen with `object-fit: contain`, mirrored with CSS only (`scaleX(-1)`); hidden `<video id="cam">` is the source. A draw loop (`requestAnimationFrame`) copies `cropRect(...)` of the video into the canvas at `outputSize(...)`.
  - Top bar: `<input type="range" id="speed" min="0" max="100">` styled as a volume bar with 🐢 / 🐇 icons (maps linearly to 15–200 px/s, saved `tp-speed`), and `<button id="voice" role="switch">🎤 Follow my voice</button>` to its right.
  - Script overlay `#prompt` with reading line, as in the draft.
  - Bottom thumb row: horizontally scrollable (`overflow-x:auto; scroll-snap-type:x mandatory`) chips `#formats` from `FORMATS`, a `#quality` chip that cycles supported `QUALITIES` × fps (label like "1080p · 30"), `#rec` in the middle, `A−/A+` text size.
  - Format/quality chips are disabled while `state.recording`.
  - Changing quality re-calls `getUserMedia` with `{width:{ideal}, height:{ideal}, frameRate:{ideal}}` (landscape ideal = `short*16/9 × short`), facingMode `user`, audio as in draft. Saved: `tp-format`, `tp-quality`, `tp-fps`, `tp-size`.
- **Record:** as draft (mime pick, `recorder.start(1000)` before 3-2-1 countdown, timer, wake lock), but record `new MediaStream([...canvas.captureStream(fps).getVideoTracks(), ...stream.getAudioTracks()])`. Bitrate: 8e6 for 720p/1080p, 20e6 for 4K.
- **Done:** as draft; `#info` shows `${w}x${h} · ${MB} MB · .${ext}` using canvas size.

- [ ] **Step 1: Write `tests/e2e.mjs`:** launch chromium with `--use-fake-device-for-media-stream --use-fake-ui-for-media-stream`; serve repo with `python3 -m http.server 8123` (spawned by the script, killed at end); open `http://localhost:8123/`. Assertions:
  - clicking `#go` with empty textarea → `#err` contains "Paste your script first"; `#stage` hidden
  - fill script, click `#go` → `#stage` visible, `#text .w` count equals word count
  - click the YouTube chip, record, wait 4.5 s, stop → `#done` visible, `#play` `videoWidth/videoHeight` ratio ≈ 16/9 (±0.02)
  - "Record again" → stage, pick vertical chip, record/stop → ratio ≈ 9/16
  - while recording, format chips have `disabled`
  - print `PASS` and exit 0, else exit 1
- [ ] **Step 2:** `node tests/e2e.mjs` → FAIL (no page).
- [ ] **Step 3:** Build `index.html` + `src/app.js` as above.
- [ ] **Step 4:** `node tests/e2e.mjs` → PASS; `npm test` still passes. Take one screenshot of the stage (390×844, scale 1) and look at it: chips reachable at the bottom, slider and 🎤 at top, script readable.
- [ ] **Step 5:** Commit — "Build teleprompter page with formats, quality and manual scroll".

### Task 4: Follow-my-voice mode + README

**Files:**
- Modify: `src/app.js`, `index.html` (highlight CSS)
- Modify: `tests/e2e.mjs`
- Create: `README.md` (replace)

**Interfaces:**
- Consumes: `createFollower` (Task 2); `scrollToWord(i)`, `setManual(on)`, `.w[data-i]` spans (Task 3).

Behavior:
- `const SR = window.SpeechRecognition || window.webkitSpeechRecognition`. If missing: `#voice` disabled, `title`/small caption "Voice follow isn't supported in this browser".
- Voice on: hide `#speed`, stop manual scrolling, create recognizer (`continuous = true`, `interimResults = true`, `lang = navigator.language`). On each `result`, feed the current result's transcript (`e.results[e.results.length-1][0].transcript`) to the follower; when `pos` changes, mark spans `< pos` `.said`, span `pos` `.now` (highlight color, e.g. `#ffd84d`), and `scrollToWord(pos)` with a smooth ease (lerp toward target each frame).
- On recognizer `end` or `error` other than `not-allowed`, restart after 250 ms while voice mode is still on. `not-allowed` → turn voice off, show reason in caption.
- Voice mode starts listening when the stage opens (so you can rehearse) and keeps going during recording; follower `reset()` when a new recording starts. Save `tp-voice`.
- Voice off: show slider, resume manual mode.

- [ ] **Step 1: Extend `tests/e2e.mjs`:** before page scripts run (`page.addInitScript`), define a fake `window.SpeechRecognition` class that records instances on `window.__sr`, and exposes `window.__say(text)` dispatching a `result` event shaped like the real one, and `window.__end()` firing `end`. Assertions with script `"hello there my good friends"`:
  - toggle `#voice` → `#speed` hidden
  - `__say("hello there")` → `.w.now` has `data-i="1"`, `.w.said` count 1
  - `__end()`; after 400 ms a new recognizer instance exists (`__sr.length === 2`)
  - `__say("hello there my good")` → `.now` index 3
  - second run with no `SpeechRecognition` defined (delete both globals in init script) → `#voice` is disabled
- [ ] **Step 2:** `node tests/e2e.mjs` → FAIL on voice assertions.
- [ ] **Step 3:** Implement voice mode as above.
- [ ] **Step 4:** `node tests/e2e.mjs` → PASS; `npm test` → PASS.
- [ ] **Step 5:** Write `README.md`: what it is (free teleprompter, no account, video stays on your phone), how to use, how to host free on GitHub Pages (Settings → Pages → deploy from branch, root), local dev (`npm run serve`, `npm test`, `node tests/e2e.mjs`), and the voice-mode note (uses the browser's speech service; may be unreliable on iPhone while recording — manual mode always works).
- [ ] **Step 6:** Commit — "Add follow-my-voice mode and README"; push branch.
