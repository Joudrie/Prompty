# Prompty

A free teleprompter for content creators. No account, no subscription, nothing uploaded.

1. Paste your script.
2. Open the camera and pick your format at the bottom of the screen:
   **9:16** Reels, TikTok and Shorts · **16:9** YouTube · **1:1** Square · **4:5** Feed.
3. Pick your quality with the chip next to the record button (720p, 1080p or 4K at 30 or 60 fps; only what your camera can do is offered).
4. Choose how the script moves:
   - **Speed bar** at the top: drag from 🐢 to 🐇. Scrolling starts after the 3-2-1 countdown.
   - **🎤 Follow my voice**: the word you're saying lights up and the script keeps pace with you. Slow down, pause for effect, skip a word or ad-lib, and it waits for you.
5. Record, then save or share the video. The script is never in the video.

## Put it online for free (GitHub Pages)

The camera only works on an `https://` page, and GitHub Pages gives you one for free:

1. On GitHub, open the repo → **Settings** → **Pages**.
2. Under **Build and deployment**, choose **Deploy from a branch**, pick the branch, folder **/ (root)**, and **Save**.
3. After a minute the page is live at `https://<your-username>.github.io/Prompty/`. Open it on your phone. On iPhone you can tap Share → **Add to Home Screen** so it opens like an app.

Any static host works too (Netlify, Cloudflare Pages, Vercel): there is no build step, just upload the folder.

## About voice follow

Voice follow uses the speech recognition built into your browser, so it's free, but the browser sends what it hears to its speech service (Google in Chrome, Apple in Safari). It works best in Chrome on Android and Safari on iPhone. Firefox doesn't support it, and the switch is greyed out there.

On some iPhones, listening and recording the microphone at the same time can be unreliable. If the highlight stops moving while you record, switch voice follow off and use the speed bar. Manual mode always works.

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
