# Prompty teleprompter — design

## Why
A teleprompter app the owner tried was paywalled. Prompty is a free teleprompter for
content creators, for everyone, on any phone. Not a transcription app: voice-to-text only
drives the script.

## Goals
- Paste a script; it scrolls over the live front camera while recording. Script is never in the video.
- Pick a format before/while framing: 9:16 (Reels/TikTok/Shorts), 16:9 (YouTube), 1:1, 4:5.
  The recording is cropped to that shape.
- Pick camera quality: 720p / 1080p / 4K and 30 / 60 fps, limited to what the device supports.
- Two scroll modes:
  - **Manual speed**: a horizontal, volume-style slider (slow → fast) at the top.
  - **Follow my voice** (karaoke): speech recognition finds the word being said, highlights it,
    and scrolls so it sits on the reading line. Pauses when the speaker pauses; tolerates
    skipped / ad-libbed words.
- After recording: preview, save or share. Record again.

## Non-goals
- Transcripts or captions as output. Accounts, servers, cloud storage, paid tiers.

## Anti-goals
- Anything that costs the user money or needs sign-up.
- The script showing up in the recorded video.

## Constraints
- Static web page, free to host, must be served over https (camera).
- Web Speech API: Chrome sends audio to Google; iOS Safari uses Apple's service and running it
  alongside mic recording may be unreliable. Voice mode is best-effort; manual mode always works.
  If recognition is unavailable, the switch says so and manual mode stays.

## Approaches
1. **Single static web page, extending the owner's draft** (picked): free hosting, any phone,
   no install. Cropping via canvas `captureStream`, speech via Web Speech API.
2. Native iOS/Android apps: best camera + on-device speech, but app-store fees, two codebases.
3. Web page with on-device speech model (Whisper/Vosk WASM): private, but large download and
   slow on phones. Possible later upgrade for voice mode.

## Layout (camera screen)
- Top: speed slider + 🎤 Follow-my-voice switch (slider hidden while voice mode is on).
- Middle: script over a gradient, reading line, current word highlighted in voice mode.
- Bottom (thumb row): swipeable format chips, quality chip, record button, text-size control.
- 3-second countdown; recording starts before countdown so nothing is clipped (from draft).

## Left to the builder
Exact matching algorithm for voice follow, styling details, file structure.
