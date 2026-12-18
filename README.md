# Prompty

A free teleprompter for content creators. No account, no subscription, nothing uploaded.

1. Paste your script.
2. Open the camera and pick your format at the bottom of the screen:
   **9:16** Reels, TikTok and Shorts · **16:9** YouTube · **1:1** Square · **4:5** Feed.
3. Pick your quality with the chip next to the record button (720p, 1080p or 4K at 30 or 60 fps; only what your camera can do is offered).
4. Choose how the script moves:
   - **Speed bar** at the top: drag from slow to fast. Scrolling starts after the 3-2-1 countdown. Tap the script to pause, tap again to carry on.
   - **Voice**: the word you're saying lights up and the script keeps pace with you. Slow down, pause for effect, skip a word or ad-lib, and it waits for you.
5. Pinch the script (or use the small and big **A** buttons) to change the text size. Go small to see more of what's coming.
6. Record, then save or share the video. The script is never in the video.

## Put it online for free (GitHub Pages)

The camera only works on an `https://` page, and GitHub Pages gives you one for free. This repo already deploys itself:

1. On GitHub, open the repo, then **Settings** → **Pages**.
2. Under **Build and deployment** → **Source**, choose **GitHub Actions** (one time only).
3. Every push to `main` runs the tests and publishes the site at `https://<owner>.github.io/Prompty/` within a minute or two.

Open it on your phone. On iPhone, tap Share → **Add to Home Screen** and it opens like an app, with its own icon.

## About voice follow

Voice follow uses the speech recognition built into your browser, so it's free, but the browser sends what it hears to its speech service (Google in Chrome, Apple in Safari). It works best in Chrome on Android and Safari on iPhone. Firefox doesn't support it, and the switch is greyed out there.

On some phones, listening and recording the microphone at the same time can be unreliable: the highlight may stop moving, or the take's sound may go quiet. Prompty shows a warning if the microphone goes quiet during a take. Android may also play a short beep each time voice follow restarts after a pause, and that beep can end up in the video. If either happens, switch voice follow off and use the speed bar. Manual mode always works.

Pick your format and hold the phone the way you'll film before you hit record. Rotating the phone mid-take keeps the video's shape and size, but the picture can turn soft.

## Develop

```sh
npm run serve          # http://localhost:8000 (localhost counts as secure, so the camera works)
npm test               # unit tests: format math and voice matching
node tests/e2e.mjs     # browser test with a fake camera and a fake speech recognizer (needs Playwright)
```

Files:

- `index.html`: layout and styles
- `src/app.js`: camera, recording, scrolling, voice follow
- `src/formats.js`: formats, quality options and crop math
- `src/follow.js`: matches what you say to the script
- `src/text.js`: word count, read time and clock text
- `logo.svg`, `logo-*.png`, `manifest.webmanifest`: app icon and Add to Home Screen settings
