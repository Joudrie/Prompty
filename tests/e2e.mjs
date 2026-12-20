// Browser check with a fake camera. Run: node tests/e2e.mjs
import { createRequire } from 'node:module';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const PORT = 8123;
const URL = `http://localhost:${PORT}/`;

let failures = 0;
function check(name, ok, detail = '') {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${ok ? '' : ' — ' + detail}`);
  if (!ok) failures++;
}
const sleep = ms => new Promise(r => setTimeout(r, ms));

const server = spawn('python3', ['-m', 'http.server', String(PORT)], { cwd: root, stdio: 'ignore' });
await sleep(800);
const browser = await chromium.launch({
  args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', '--autoplay-policy=no-user-gesture-required', '--js-flags=--expose-gc'],
});

async function newPage(initScript, viewport = { width: 390, height: 844 }) {
  const ctx = await browser.newContext({ viewport, permissions: ['camera', 'microphone'] });
  const page = await ctx.newPage();
  page.on('pageerror', e => check('no page errors', false, e.message));
  if (initScript) await page.addInitScript(initScript);
  await page.goto(URL);
  return page;
}

async function recordFor(page, ms) {
  await page.click('#rec');
  await sleep(ms);
  await page.click('#rec');
  await page.waitForSelector('#done', { state: 'visible', timeout: 10000 });
  await page.waitForFunction(() => document.getElementById('play').videoWidth > 0, null, { timeout: 10000 });
  return page.evaluate(() => { const v = document.getElementById('play'); return v.videoWidth / v.videoHeight; });
}

async function manualFlow() {
  const page = await newPage();

  await page.click('#go');
  check('empty script shows a message', (await page.textContent('#err')).includes('Paste your script first'));
  check('empty script keeps the camera closed', !(await page.isVisible('#stage')));

  const script = 'This is my test script for the free teleprompter';
  await page.fill('#script', script);
  await page.click('#go');
  await page.waitForSelector('#stage', { state: 'visible' });
  check('stage opens', true);
  check('script is split into word spans', (await page.locator('#text .w').count()) === script.split(' ').length);
  check('speed slider is visible', await page.isVisible('#speed'));
  check('steady scrolling is the default', (await page.getAttribute('#voice', 'aria-checked')) === 'false');
  const speedNow = () => page.evaluate(() => +document.getElementById('speed').value);
  const s0 = await speedNow();
  await page.click('#faster'); await page.click('#faster');
  check('+ speeds the scroll up', (await speedNow()) === s0 + 10, `${s0} -> ${await speedNow()}`);
  await page.click('#slower');
  check('− slows it down', (await speedNow()) === s0 + 5);
  check('the speed is remembered', (await page.evaluate(() => localStorage.getItem('tp-speed'))) === String(s0 + 5));
  for (let i = 0; i < 30; i++) await page.click('#slower');
  check('− stops at the slowest speed', (await speedNow()) === 0);
  await page.evaluate(v => { const s = document.getElementById('speed'); s.value = v; s.dispatchEvent(new Event('input')); }, s0);
  const big = await page.evaluate(() => ['slower', 'faster'].every(id => { const r = document.getElementById(id).getBoundingClientRect(); return r.width >= 36 && r.height >= 36; }));
  check('the − and + buttons are big enough to tap', big);
  await sleep(200);
  const gap = await page.evaluate(() => {
    const w = document.querySelector('#text .w').getBoundingClientRect(), l = document.getElementById('line').getBoundingClientRect();
    return Math.abs((w.top + w.height / 2) - (l.top + l.height / 2));
  });
  check('first word starts on the reading line', gap < 4, `off by ${gap}px`);

  await page.click('#formats [data-id="youtube"]');
  await sleep(300);
  await page.click('#rec');
  await sleep(500);
  check('format chips are disabled while recording', await page.locator('#formats [data-id="vertical"]').isDisabled());
  check('quality chip is disabled while recording', await page.locator('#quality').isDisabled());
  await sleep(4000);
  await page.click('#rec');
  await page.waitForSelector('#done', { state: 'visible', timeout: 10000 });
  await page.waitForFunction(() => document.getElementById('play').videoWidth > 0, null, { timeout: 10000 });
  const wide = await page.evaluate(() => { const v = document.getElementById('play'); return v.videoWidth / v.videoHeight; });
  check('YouTube recording is 16:9', Math.abs(wide - 16 / 9) < 0.02, `ratio ${wide}`);

  await page.click('#again');
  await page.waitForSelector('#stage', { state: 'visible' });
  await page.click('#formats [data-id="vertical"]');
  await sleep(300);
  const tall = await recordFor(page, 4500);
  check('vertical recording is 9:16', Math.abs(tall - 9 / 16) < 0.02, `ratio ${tall}`);

  await page.click('#again');
  await page.waitForSelector('#stage', { state: 'visible' });
  await page.screenshot({ path: path.join(root, '.superpowers', 'stage.png') });
  await page.context().close();
}

// A stand-in for the browser's speech recognizer that the test drives by hand.
const FAKE_SR = () => {
  window.__sr = [];
  class FakeSR {
    constructor() { window.__sr.push(this); this.running = false; }
    start() { this.running = true; }
    stop() { this.running = false; setTimeout(() => this.onend?.(), 0); }
    abort() { this.stop(); }
  }
  window.SpeechRecognition = FakeSR;
  Object.defineProperty(window, 'webkitSpeechRecognition', { value: undefined, configurable: true });
  // Like a real recognizer: every update carries the session's whole transcript so far.
  window.__sayOn = (r, texts) => {
    const results = [].concat(texts).map(t => Object.assign([{ transcript: t, confidence: 0.9 }], { isFinal: false }));
    r.onresult?.({ resultIndex: 0, results });
  };
  window.__say = texts => window.__sayOn(window.__sr[window.__sr.length - 1], texts);
  window.__end = () => { const r = window.__sr[window.__sr.length - 1]; r.running = false; r.onend?.(); };
};
const NO_SR = () => {
  Object.defineProperty(window, 'SpeechRecognition', { value: undefined, configurable: true });
  Object.defineProperty(window, 'webkitSpeechRecognition', { value: undefined, configurable: true });
};

async function openWith(page, script) {
  await page.fill('#script', script);
  await page.click('#go');
  await page.waitForSelector('#stage', { state: 'visible' });
}
const nowIndex = page => page.evaluate(() => document.querySelector('#text .w.now')?.dataset.i ?? null);

async function tapFlow() {
  // Following your voice: tap a word to jump there (singing, or a word that isn't picked up).
  const page = await newPage(FAKE_SR);
  await openWith(page, 'loading dock cameras export search access inside system monitor then the next line begins here');
  await page.click('#voice');
  check('voice mode says words can be tapped', (await page.textContent('#voicenote')) === 'Tap any word to jump to it.');
  await page.evaluate(() => window.__say('loading dock'));
  check('speech clears the tap hint', (await page.textContent('#voicenote')) === '');
  await page.click('#text .w[data-i="8"]');
  check('tapping a word makes it the current word', (await nowIndex(page)) === '8', `now=${await nowIndex(page)}`);
  check('words before the tapped one are marked said', (await page.locator('#text .w.said').count()) === 8);
  await sleep(1200);
  const gap = await page.evaluate(() => {
    const w = document.querySelector('#text .w.now').getBoundingClientRect(), l = document.getElementById('line').getBoundingClientRect();
    return Math.abs((w.top + w.height / 2) - (l.top + l.height / 2));
  });
  check('the tapped word scrolls to the reading line', gap < 6, `off by ${gap}px`);
  await page.evaluate(() => window.__say('loading dock then the next'));
  check('listening carries on from the tapped word', (await nowIndex(page)) === '11', `now=${await nowIndex(page)}`);

  // A tap just beside a word (in the gap between lines) still picks the nearest word.
  const near = await page.evaluate(() => { const r = document.querySelector('#text .w[data-i="2"]').getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.bottom + 3 }; });
  await page.mouse.click(near.x, near.y);
  const picked = await nowIndex(page);
  check('a near miss picks the nearest word (and can go back)', picked !== null && +picked <= 6, `now=${picked}`);

  // Taps work during a take too.
  await page.click('#rec');
  await sleep(3400);
  await page.click('#text .w[data-i="1"]');
  check('tapping works while recording', (await nowIndex(page)) === '1', `now=${await nowIndex(page)}`);
  check('tapping a word does not stop the take', await page.evaluate(() => document.getElementById('rec').classList.contains('on')));
  await page.click('#rec');
  await page.waitForSelector('#done', { state: 'visible', timeout: 10000 });
  await page.close();

  // With the speed slider, a tap still pauses and resumes as before.
  const manual = await newPage();
  await openWith(manual, LONG);
  await manual.click('#rec');
  await sleep(3400);
  const mid = await manual.evaluate(() => { const r = document.getElementById('prompt').getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; });
  await manual.mouse.click(mid.x, mid.y);   // the words are moving, so tap a spot, not a word
  check('speed mode: a tap still pauses', await manual.isVisible('#paused'));
  check('speed mode: tapping does not highlight a word', (await nowIndex(manual)) === null);
  await manual.click('#rec');
  await manual.close();
}

async function voiceFlow() {
  const page = await newPage(FAKE_SR);
  await openWith(page, 'hello there my good friends');
  await page.click('#voice');
  check('voice switch turns on', (await page.getAttribute('#voice', 'aria-checked')) === 'true');
  check('speed slider hides in voice mode', !(await page.isVisible('#speed')));
  check('a recognizer is listening', await page.evaluate(() => window.__sr.length === 1 && window.__sr[0].running));

  await page.evaluate(() => window.__say('hello there'));
  check('spoken word is highlighted', (await nowIndex(page)) === '1', `now=${await nowIndex(page)}`);
  check('earlier words are marked said', (await page.locator('#text .w.said').count()) === 1);

  await page.evaluate(() => window.__end());
  await sleep(400);
  check('recognizer restarts after it stops on its own', await page.evaluate(() => window.__sr.length === 2 && window.__sr[1].running));

  await page.evaluate(() => window.__say('hello there my good'));
  check('follow continues after restart', (await nowIndex(page)) === '3', `now=${await nowIndex(page)}`);
  await sleep(1200);
  const gap = await page.evaluate(() => {
    const w = document.querySelector('#text .w.now').getBoundingClientRect(), l = document.getElementById('line').getBoundingClientRect();
    return Math.abs((w.top + w.height / 2) - (l.top + l.height / 2));
  });
  check('current word scrolls to the reading line', gap < 6, `off by ${gap}px`);

  const before = await page.evaluate(() => window.__sr.length);
  await page.click('#rec');
  await sleep(200);
  check('starting a recording resets the highlight', (await nowIndex(page)) === null);
  check('starting a recording starts a fresh recognizer', await page.evaluate(n => window.__sr.length === n + 1, before));
  await page.evaluate(n => window.__sayOn(window.__sr[n - 1], 'hello there my good'), before);
  check('late results from the rehearsal are ignored', (await nowIndex(page)) === null, `now=${await nowIndex(page)}`);
  await page.evaluate(() => window.__say('hello'));
  check('follow works while recording', (await nowIndex(page)) === '0');
  await sleep(3200);   // past the 3-2-1 (a tap during it cancels the take)
  await page.click('#rec');
  await page.waitForSelector('#done', { state: 'visible', timeout: 10000 });
  check('recognizer stops when the camera closes', await page.evaluate(() => window.__sr.every(r => !r.running)));

  await page.click('#again');
  await page.waitForSelector('#stage', { state: 'visible' });
  check('voice mode is remembered', (await page.getAttribute('#voice', 'aria-checked')) === 'true' && !(await page.isVisible('#speed')));
  await page.click('#voice');
  check('turning voice off brings the slider back', await page.isVisible('#speed'));
  await page.context().close();

  // Interim results resend the whole utterance; reading perfectly must track word for word.
  const para = 'So the thing about the camera is that the light matters more than the lens and the sound matters more than the light so start with the sound and then fix the light before you ever buy a new lens';
  const grow = await newPage(FAKE_SR);
  await openWith(grow, para);
  if ((await grow.getAttribute('#voice', 'aria-checked')) !== 'true') await grow.click('#voice');
  const wrong = await grow.evaluate(text => {
    const ws = text.split(' '), bad = [];
    for (let n = 1; n <= ws.length; n++) {
      window.__say(ws.slice(0, n).join(' '));
      window.__say(ws.slice(0, n).join(' '));   // duplicate update
      const now = document.querySelector('#text .w.now')?.dataset.i;
      if (now !== String(n - 1)) bad.push(`${n - 1}->${now}`);
    }
    return bad;
  }, para);
  check('growing and repeated transcripts track word for word', wrong.length === 0, wrong.slice(0, 5).join(' '));
  await grow.context().close();

  const plain = await newPage(NO_SR);
  await openWith(plain, 'hello there');
  check('voice switch is disabled without speech support', await plain.locator('#voice').isDisabled());
  check('explains why voice is unavailable', ((await plain.textContent('#voicenote')) || '').includes("isn't supported"));
  check('slider still works without speech support', await plain.isVisible('#speed'));
  await plain.context().close();
}

// Wraps the camera so the test can see every stream, fail a request, and fake a 4K/60 camera.
const INSTRUMENT = () => {
  window.__streams = [];
  const md = navigator.mediaDevices, gum = md.getUserMedia.bind(md);
  md.getUserMedia = async c => {
    if (window.__failNext) { window.__failNext = false; throw new DOMException('Could not start video source', 'NotReadableError'); }
    await new Promise(r => setTimeout(r, 150));
    const st = await gum(c); window.__streams.push(st); return st;
  };
  MediaStreamTrack.prototype.getCapabilities = function () {
    return this.kind === 'video' ? { width: { max: 3840 }, height: { max: 2160 }, frameRate: { max: 60 } } : {};
  };
  window.__revoked = new Set();
  const rv = URL.revokeObjectURL.bind(URL);
  URL.revokeObjectURL = u => { window.__revoked.add(u); rv(u); };
};
const liveTracks = page => page.evaluate(() => window.__streams.flatMap(st => st.getTracks()).filter(t => t.readyState === 'live').length);

async function robustnessFlow() {
  const page = await newPage(INSTRUMENT);
  await page.fill('#script', 'one two three four five');
  await page.dblclick('#go');
  await page.waitForSelector('#stage', { state: 'visible' });
  await sleep(600);
  await page.click('#close');
  await sleep(300);
  check('double-tapping Open camera leaves nothing on after Close', (await liveTracks(page)) === 0, `${await liveTracks(page)} live tracks`);

  await page.click('#go');
  await page.waitForSelector('#stage', { state: 'visible' });
  await sleep(400);
  check('the video source stays laid out at full size', await page.evaluate(() => document.getElementById('cam').getBoundingClientRect().width > 100));
  check('quality chip offers choices on a 4K/60 camera', await page.locator('#quality').isEnabled());
  const label = await page.textContent('#quality');
  await page.evaluate(() => { window.__failNext = true; });
  await page.click('#quality');
  await sleep(1200);
  check('failed quality switch keeps the old setting', (await page.textContent('#quality')) === label, `${label} -> ${await page.textContent('#quality')}`);
  check('failed quality switch keeps a live camera', await page.evaluate(() => window.__streams.at(-1).getVideoTracks()[0].readyState === 'live'));
  check('failed quality switch says so', ((await page.textContent('#camnote')) || '').includes("Couldn't switch quality"));

  await page.click('#rec');
  await sleep(600);
  await page.evaluate(() => window.__streams.at(-1).getAudioTracks()[0].dispatchEvent(new Event('mute')));
  check('muted microphone during a take shows a warning', ((await page.textContent('#camnote')) || '').toLowerCase().includes('microphone'));
  await sleep(3500);
  await page.click('#rec');
  await page.waitForSelector('#done', { state: 'visible', timeout: 10000 });
  await page.waitForFunction(() => !document.getElementById('save').disabled, null, { timeout: 15000 });   // the take is ready once it has been joined
  const firstUrl = await page.getAttribute('#play', 'src');
  await page.click('#again');
  await page.waitForSelector('#stage', { state: 'visible' });
  check('the previous take is released from memory', await page.evaluate(u => window.__revoked.has(u), firstUrl));
  await page.click('#close');
  await page.context().close();
}

const LONG = Array.from({ length: 12 }, (_, i) => `Line ${i + 1} of my script has a few words in it.`).join('\n');
const centerGap = (page, sel) => page.evaluate(sel => {
  const w = document.querySelector(sel).getBoundingClientRect(), l = document.getElementById('line').getBoundingClientRect();
  return (w.top + w.height / 2) - (l.top + l.height / 2);
}, sel);
const translate = page => page.evaluate(() => getComputedStyle(document.getElementById('text')).transform);

async function iphoneLengthFlow() {
  // iPhone Safari stops writing picture into a take kept in one piece after about 18 MB, so MP4
  // takes are recorded in one-second pieces. Pieces give a broken length in Photos, so the app
  // joins them into one ordinary MP4 (moov + mdat, no moof) before you save.
  const page = await newPage(() => {
    window.__startArgs = [];
    const start = MediaRecorder.prototype.start;
    MediaRecorder.prototype.start = function (...a) { window.__startArgs.push(a); return start.apply(this, a); };
  });
  await openWith(page, 'hello there');
  await page.click('#rec');
  await sleep(7000);
  await page.click('#rec');
  await page.waitForSelector('#done', { state: 'visible', timeout: 10000 });
  await page.waitForFunction(() => !document.getElementById('save').disabled, null, { timeout: 15000 });
  await page.waitForFunction(() => document.getElementById('play').readyState >= 1, null, { timeout: 10000 });
  const args = await page.evaluate(() => window.__startArgs);
  check('MP4 takes are recorded in one-second pieces', args.length === 1 && args[0][0] === 1000, JSON.stringify(args));
  const file = await page.evaluate(async () => {
    const buf = new Uint8Array(await (await fetch(document.getElementById('play').src)).arrayBuffer());
    const v = new DataView(buf.buffer), boxes = [];
    for (let o = 0; o + 8 <= buf.length;) {
      let size = v.getUint32(o); const type = String.fromCharCode(...buf.subarray(o + 4, o + 8));
      if (size === 1) size = Number(v.getBigUint64(o + 8)); if (size === 0) size = buf.length - o;
      boxes.push(type); o += size;
    }
    return { boxes, duration: document.getElementById('play').duration, info: document.getElementById('info').textContent, err: document.getElementById('doneerr').textContent };
  });
  check('the saved take is one ordinary MP4 (no pieces)', file.boxes.includes('moov') && file.boxes.includes('mdat') && !file.boxes.includes('moof'), file.boxes.join(','));
  check('the saved take has its real length', file.duration > 6 && file.duration < 9, String(file.duration));
  check('no file error after a take', file.err === '', file.err);
  check('the take info is shown once it is ready', /^7 seconds|^8 seconds/.test(file.info), file.info);
  await page.close();
}

async function updateFlow() {
  // An open tab with an old version switches to the new one by itself, keeping the script,
  // but never while the camera is open or a take is unsaved, and never in a loop.
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, permissions: ['camera', 'microphone'] });
  const page = await ctx.newPage();
  page.on('pageerror', e => check('no page errors', false, e.message));
  let live = 'aaaa1111', loads = 0;
  await page.route(u => new globalThis.URL(u).pathname === '/', async route => {
    const res = await route.fetch();
    if (route.request().resourceType() === 'document') loads++;
    route.fulfill({ response: res, body: (await res.text()).replace('<meta name="build" content="dev">', `<meta name="build" content="${live}">`) });
  });
  await page.goto(URL);
  await page.fill('#script', 'hello there my friends');
  check('the version shows on the first screen', (await page.textContent('#build')) === 'Version aaaa111');
  await page.click('#go');
  await page.waitForSelector('#stage', { state: 'visible' });
  live = 'bbbb2222';
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await sleep(800);
  check('no update while the camera is open', loads === 1 && await page.isVisible('#stage'), `loads=${loads}`);
  await page.click('#close');
  await page.click('#go');   // opening the camera takes the waiting update first
  await page.waitForFunction(() => document.getElementById('build')?.textContent === 'Version bbbb222', null, { timeout: 5000 });
  check('a newer version loads by itself', loads === 2, `loads=${loads}`);
  check('the script survives the update', (await page.inputValue('#script')) === 'hello there my friends');
  // A cache that keeps serving the old page must not cause a reload loop.
  live = 'cccc3333';
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await page.waitForFunction(() => document.getElementById('build')?.textContent === 'Version cccc333', null, { timeout: 5000 });
  const stuck = 'dddd4444';
  await page.unroute(u => true).catch(() => {});
  await page.route(u => new globalThis.URL(u).pathname === '/', async route => {
    const res = await route.fetch();
    if (route.request().resourceType() === 'document') loads++;
    const isFetch = route.request().resourceType() === 'fetch';
    route.fulfill({ response: res, body: (await res.text()).replace('<meta name="build" content="dev">', `<meta name="build" content="${isFetch ? stuck : 'cccc3333'}">`) });
  });
  const before = loads;
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await sleep(2500);
  check('a stale cache causes at most one reload', loads - before <= 1, `reloads=${loads - before}`);
  await ctx.close();
}

async function captureGcFlow() {
  // iPhone Safari stops a canvas capture once its MediaStream is garbage-collected, which froze
  // takes at about 10 seconds while the sound kept going. The app must hold that stream for the
  // whole take. Force collection mid-take and check the capture stream is still alive.
  const page = await newPage(() => {
    // Chromium keeps a capture stream alive for as long as its track lives, so it can't show this
    // bug. Stand in a Safari-like stream: an object only the app holds, whose capture ends when
    // it is collected.
    window.__caps = [];
    const ended = new FinalizationRegistry(t => t.stop());
    const orig = HTMLCanvasElement.prototype.captureStream;
    HTMLCanvasElement.prototype.captureStream = function (...a) {
      const track = orig.apply(this, a).getVideoTracks()[0];
      const s = { getVideoTracks: () => [track], getTracks: () => [track] };
      ended.register(s, track);
      window.__lastTrack = track;   // holding the track doesn't keep the stand-in stream alive
      window.__caps.push(new WeakRef(s));   // weak: the test itself must not keep it alive
      return s;
    };
  });
  await openWith(page, 'hello there my friends');
  await page.click('#rec');
  await sleep(4000);   // past the 3-2-1
  for (let i = 0; i < 4; i++) { await page.evaluate(() => gc()); await sleep(100); }
  const alive = await page.evaluate(() => window.__caps.length > 0 && !!window.__caps.at(-1).deref());
  check('the canvas capture stream survives garbage collection during a take', alive);
  check('the canvas capture track is still live during a take',
    await page.evaluate(() => window.__caps.at(-1).deref()?.getVideoTracks()[0]?.readyState === 'live'));
  await page.click('#rec');
  await page.waitForSelector('#done', { state: 'visible', timeout: 10000 });
  check('a clean take shows no picture trouble', (await page.textContent('#takelog')) === '');
  check('the canvas capture is released after the take',
    await page.evaluate(() => window.__lastTrack.readyState === 'ended'));
  await page.close();
}

async function joinFailureFlow() {
  // If the joining step can't run (say the phone is offline and its code never loaded), the
  // take must still be there to play and save, with a plain note.
  const page = await newPage();
  await page.route('**/vendor/**', route => route.abort());
  await openWith(page, 'hello there my friends');
  await recordFor(page, 4500);
  await page.waitForFunction(() => !document.getElementById('save').disabled, null, { timeout: 15000 });
  check('a take that could not be joined can still be saved', await page.isEnabled('#save'));
  check('and says so plainly', ((await page.textContent('#doneerr')) || '').startsWith("Couldn't join the video into one file"), await page.textContent('#doneerr'));
  check('and still plays', await page.evaluate(() => document.getElementById('play').videoWidth > 0));
  await page.close();
}

async function settingsFlow() {
  // What the app asks the phone for: Full HD at 30 frames a second, a high bitrate, and
  // sound with no echo cancelling or noise suppression (they make voices sound thin).
  const SPY = `(() => {
    const gum = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
    navigator.mediaDevices.getUserMedia = c => { window.__asked = c; return gum(c); };
    const MR = window.MediaRecorder;
    window.MediaRecorder = class extends MR { constructor(s, o) { super(s, o); window.__rec = o; } };
    window.MediaRecorder.isTypeSupported = t => MR.isTypeSupported(t);
  })();`;
  // Someone who had voice follow switched on before this change still starts with steady scrolling.
  const page = await newPage(SPY + `localStorage.setItem('tp-voice', '1');`);
  await openWith(page, 'hello there my friends');
  check('steady scrolling is the default even where voice follow used to be on', (await page.getAttribute('#voice', 'aria-checked')) === 'false' && await page.isVisible('#speed'));
  const asked = await page.evaluate(() => window.__asked);
  check('camera is asked for 1080p', asked.video.width.ideal === 1920 && asked.video.height.ideal === 1080, JSON.stringify(asked.video));
  check('camera is asked for 30 frames a second', asked.video.frameRate.ideal === 30);
  check('sound is asked for without echo cancelling or noise suppression', asked.audio.echoCancellation === false && asked.audio.noiseSuppression === false, JSON.stringify(asked.audio));
  await page.click('#rec');
  await page.waitForFunction(() => window.__rec, null, { timeout: 10000 });
  const rec = await page.evaluate(() => window.__rec);
  check('video is recorded at about 12 Mbps', rec.videoBitsPerSecond === 12e6, JSON.stringify(rec));
  await sleep(3600);
  await page.click('#rec');
  await page.waitForSelector('#done', { state: 'visible', timeout: 10000 });
  await page.context().close();
}

async function stuckStopFlow() {
  // iPhone Safari sometimes never confirms that a recording has ended (seen when voice follow
  // and the recording fight over the microphone). Stop must still stop, and keep the take.
  for (const [how, stop] of [['never confirms the end', 'stop() {}'], ['refuses to stop', "stop() { throw new DOMException('no', 'InvalidStateError'); }"]]) {
    const page = await newPage(`(() => {
      const MR = window.MediaRecorder; window.__pieces = 0;
      window.MediaRecorder = class extends MR { constructor(s, o) { super(s, o); this.addEventListener('dataavailable', () => window.__pieces++); } ${stop} };
      window.MediaRecorder.isTypeSupported = t => MR.isTypeSupported(t);
    })();`);
    await openWith(page, 'hello there my friends');
    await page.click('#rec');
    await page.waitForFunction(() => window.__pieces >= 4, null, { timeout: 20000 });   // some video has arrived
    await page.click('#rec');
    const done = await page.waitForSelector('#done', { state: 'visible', timeout: 6000 }).then(() => true, () => false);
    check(`a recorder that ${how}: Stop still ends the take`, done);
    if (done) {
      await page.waitForFunction(() => !document.getElementById('save').disabled, null, { timeout: 15000 });
      check(`a recorder that ${how}: the take plays`, await page.waitForFunction(() => document.getElementById('play').videoWidth > 0, null, { timeout: 10000 }).then(() => true, () => false),
        await page.evaluate(() => [document.getElementById('doneerr').textContent, document.getElementById('info').textContent, document.getElementById('play').error?.message, document.getElementById('play').readyState].join(' | ')));
      check(`a recorder that ${how}: the take screen says what happened`, ((await page.textContent('#takelog')) || '').includes('never confirmed'), await page.textContent('#takelog'));
      await page.click('#again');
      await page.waitForSelector('#stage', { state: 'visible' });
      check(`a recorder that ${how}: you can record again`, (await page.getAttribute('#rec', 'aria-label')) === 'Record');
    }
    await page.context().close();
  }

  // A second tap on Stop doesn't wait for the browser at all.
  const page = await newPage(`(() => {
    const MR = window.MediaRecorder;
    window.MediaRecorder = class extends MR { stop() {} };
    window.MediaRecorder.isTypeSupported = t => MR.isTypeSupported(t);
  })();`);
  await openWith(page, 'hello there my friends');
  await page.click('#rec');
  await sleep(4500);
  await page.click('#rec'); await sleep(700); await page.click('#rec');
  check('a second tap on Stop ends the take at once', await page.waitForSelector('#done', { state: 'visible', timeout: 800 }).then(() => true, () => false));
  await page.context().close();

  // A take the browser never handed any video for is not offered as a file.
  const none = await newPage(`(() => {
    const MR = window.MediaRecorder;
    window.MediaRecorder = class extends MR { start() { super.start(); } stop() {} };
    window.MediaRecorder.isTypeSupported = t => MR.isTypeSupported(t);
  })();`);
  await openWith(none, 'hello there my friends');
  await none.click('#rec');
  await sleep(3600);
  await none.click('#rec');
  check('a take with no video still ends', await none.waitForSelector('#done', { state: 'visible', timeout: 6000 }).then(() => true, () => false));
  await sleep(1500);
  check('a take with no video is not offered to save', await none.isDisabled('#save') && (await none.textContent('#info')) === 'Nothing was recorded', await none.textContent('#info'));
  check('and says what to do', ((await none.textContent('#doneerr')) || '').includes('Record again'));
  await none.click('#again');
  check('and you can record again', await none.waitForSelector('#stage', { state: 'visible', timeout: 6000 }).then(() => true, () => false));
  await none.context().close();

  // Voice follow that can't get the microphone during a take gives way to the recording at
  // once, instead of trying again and again while the camera is rolling.
  const v = await newPage(() => {
    window.__sr = [];
    window.SpeechRecognition = class {
      constructor() { window.__sr.push(this); }
      start() { if (window.__srFail) setTimeout(() => { this.onerror?.({ error: 'audio-capture' }); this.onend?.(); }, 10); }
      stop() {} abort() {}
    };
  });
  await openWith(v, 'hello there my friends this is a longer script to read out loud');
  await v.click('#voice');
  await v.evaluate(() => { window.__srFail = true; });
  await v.click('#rec');
  await sleep(1500);
  check('voice follow gives way to the recording when the microphone is refused', (await v.getAttribute('#voice', 'aria-checked')) === 'false' && await v.isVisible('#speed'), await v.textContent('#voicenote'));
  check('and says so', ((await v.textContent('#voicenote')) || '').includes('recording'), await v.textContent('#voicenote'));
  check('and does not keep trying', (await v.evaluate(() => window.__sr.length)) <= 3, `${await v.evaluate(() => window.__sr.length)} recognizers`);
  await sleep(2800);
  await v.click('#rec');
  check('the take still ends normally', await v.waitForSelector('#done', { state: 'visible', timeout: 6000 }).then(() => true, () => false));
  await v.context().close();

  // Small text uses the whole width of the phone, so more of the script is on screen.
  const w = await newPage();
  await openWith(w, 'hello there my friends '.repeat(30));
  for (let i = 0; i < 12; i++) await w.click('#smaller');
  const wide = await w.evaluate(() => ({ col: document.getElementById('col').getBoundingClientRect().width, all: document.getElementById('prompt').clientWidth, size: parseFloat(getComputedStyle(document.getElementById('col')).fontSize) }));
  check('small text fills the width of the phone', wide.size <= 16 && wide.col >= wide.all - 1, JSON.stringify(wide));
  await w.context().close();
}

async function installFlow() {
  // On an iPhone the first screen offers "Add to Home Screen" and shows the steps for that iOS.
  const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/27.0 Mobile/15E148 Safari/604.1';
  let ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, userAgent: IPHONE });
  let page = await ctx.newPage();
  page.on('pageerror', e => check('no page errors', false, e.message));
  await page.goto(URL);
  check('iPhone: the Add to Home Screen button shows', await page.isVisible('#install'));
  const fits = await page.evaluate(() => document.documentElement.scrollHeight <= innerHeight + 1 && document.getElementById('go').getBoundingClientRect().bottom < innerHeight);
  check('iPhone: the first screen still fits without scrolling', fits);
  await page.click('#install');
  const steps = await page.$$eval('.a2hs-steps li', els => els.map(e => e.textContent));
  check('iPhone: the steps for iOS 27 are shown', steps.length === 5 && /three lines/.test(steps[0]) && /View More/.test(steps[2]) && /Add to Home Screen/.test(steps[3]), steps.join(' | '));
  check('iPhone: the sheet names the app and shows its logo', /Add Prompty to your Home Screen/.test(await page.textContent('#a2hs-title')) && await page.$eval('.a2hs-head img', i => i.naturalWidth > 0));
  if (process.env.SHOTS) { await sleep(500); await page.screenshot({ path: process.env.SHOTS + '/install-sheet.png' }); }
  await page.click('.a2hs-done');
  check('iPhone: Got it closes the sheet', (await page.$('.a2hs-back')) === null);
  if (process.env.SHOTS) await page.screenshot({ path: process.env.SHOTS + '/install-button.png' });
  await ctx.close();

  // Already on the Home Screen: nothing to offer.
  ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, userAgent: IPHONE });
  page = await ctx.newPage();
  await page.addInitScript(() => Object.defineProperty(Navigator.prototype, 'standalone', { get: () => true }));
  await page.goto(URL);
  check('opened from the Home Screen: the button is hidden', await page.isHidden('#install'));
  await ctx.close();

  // A computer with no install prompt: hidden too.
  page = await newPage();
  check('computer: the button is hidden', await page.isHidden('#install'));
  await page.close();
}

async function freezeFlow() {
  // iPhone pauses the camera's <video> when something else takes the audio (e.g. voice follow
  // restarting). The picture must keep moving: the app resumes the camera at once.
  const page = await newPage();
  await openWith(page, 'hello there my friends');
  await page.click('#rec');
  await sleep(3500);
  await page.evaluate(() => document.getElementById('cam').pause());
  await sleep(400);
  check('a paused camera feed resumes during a take', await page.evaluate(() => !document.getElementById('cam').paused));
  const moving = await page.evaluate(async () => {
    const v = document.getElementById('view'), c = v.getContext('2d');
    const sample = () => Array.from(c.getImageData(0, 0, v.width, v.height).data.filter((_, i) => i % 4093 === 0)).join(',');
    const a = sample(); await new Promise(r => setTimeout(r, 300)); return a !== sample();
  });
  check('the recorded picture keeps moving after the camera was paused', moving);
  await page.click('#rec');
  await page.waitForSelector('#done', { state: 'visible', timeout: 10000 });
  const log = await page.textContent('#takelog');
  check('the take screen says the camera paused, and when', /0:0\d camera feed paused/.test(log), log);
  await page.close();
}

async function readingFlow() {
  // Small phone, vertical take: Save must still be on screen and tappable.
  let page = await newPage(null, { width: 320, height: 568 });
  await openWith(page, 'hello there my friends');
  await page.click('#formats [data-id="vertical"]');
  await recordFor(page, 4000);
  await sleep(500);
  const saveOk = await page.evaluate(() => {
    const b = document.getElementById('save').getBoundingClientRect();
    const hit = document.elementFromPoint(b.left + b.width / 2, b.top + b.height / 2);
    return b.bottom <= innerHeight && !!hit && document.getElementById('save').contains(hit);
  });
  check('Save video is visible and tappable after a vertical take', saveOk);
  await page.close();

  // Lots of the script is visible ahead of the reading line.
  page = await newPage();
  await openWith(page, LONG);
  const room = await page.evaluate(() => {
    const p = document.getElementById('prompt').getBoundingClientRect(), l = document.getElementById('line').getBoundingClientRect();
    return { below: p.bottom - l.top, height: p.height };
  });
  check('the script area is at least half the screen', room.height >= 844 * 0.5 - 1, `${room.height}px`);
  check('most of the script area shows what comes next', room.below >= room.height * 0.65, JSON.stringify(room));

  // Text can go small to see more at once, and size controls stay during a take.
  for (let i = 0; i < 12; i++) await page.click('#smaller');
  const small = await page.evaluate(() => parseFloat(getComputedStyle(document.getElementById('col')).fontSize));
  check('text can be made small (14px)', small === 14, `${small}px`);
  await page.click('#rec');
  await sleep(400);
  check('text size buttons stay during a take', await page.isVisible('#bigger'));
  await page.click('#rec');
  await page.close();

  // Pinch on the script to resize it.
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, permissions: ['camera', 'microphone'] });
  page = await ctx.newPage();
  await page.goto(URL);
  await openWith(page, LONG);
  const sizeOf = () => page.evaluate(() => parseFloat(getComputedStyle(document.getElementById('col')).fontSize));
  const before = await sizeOf();
  await page.evaluate(() => {
    const el = document.getElementById('prompt');
    const t = (id, x, y) => new Touch({ identifier: id, target: el, clientX: x, clientY: y });
    const fire = (type, a, b) => el.dispatchEvent(new TouchEvent(type, { touches: a ? [a, b] : [], changedTouches: a ? [a, b] : [], bubbles: true, cancelable: true }));
    fire('touchstart', t(1, 150, 300), t(2, 240, 300));
    fire('touchmove', t(1, 100, 300), t(2, 290, 300));
    fire('touchend');
  });
  const after = await sizeOf();
  check('pinching out on the script makes the text bigger', after > before + 10, `${before} -> ${after}`);
  await ctx.close();
}

async function polishFlow() {
  // Script screen shows how long the script is.
  let page = await newPage();
  await page.fill('#script', Array(50).fill('word').join(' '));
  check('script screen shows word count and read time', ((await page.textContent('#stats')) || '').includes('50 words, about 20 seconds'), await page.textContent('#stats'));

  // Controls get out of the way while recording.
  await page.fill('#script', LONG);
  await page.click('#go');
  await page.waitForSelector('#stage', { state: 'visible' });
  await page.click('#rec');
  await sleep(400);
  check('Close is hidden while recording', !(await page.isVisible('#close')));
  check('format row is hidden while recording', !(await page.isVisible('#formats')));

  // Tap the script to pause and resume manual scrolling.
  await sleep(3300);
  await page.click('#prompt');
  await sleep(150);
  const t1 = await translate(page);
  await sleep(500);
  check('tapping the script pauses scrolling', (await translate(page)) === t1);
  check('paused state is shown', await page.isVisible('#paused'));
  await page.click('#prompt');
  await sleep(400);
  check('tapping again resumes scrolling', (await translate(page)) !== t1);
  await page.click('#rec');
  await page.waitForSelector('#done', { state: 'visible', timeout: 10000 });
  const info = (await page.textContent('#info')) || '';
  check('take summary is plain language', /seconds?/.test(info) && info.includes('9:16') && !info.includes('MB'), info);

  // Manual scroll stops at the end of the script.
  await page.click('#again');
  await page.waitForSelector('#stage', { state: 'visible' });
  await page.close();
  page = await newPage();
  await page.fill('#script', 'Short script that ends quickly.');
  await page.click('#go');
  await page.waitForSelector('#stage', { state: 'visible' });
  await page.evaluate(() => { const s = document.getElementById('speed'); s.value = 100; s.dispatchEvent(new Event('input')); });
  await page.click('#rec');
  await sleep(5500);
  const endGap = await centerGap(page, '#text .w:last-child');
  check('manual scroll stops with the last word on the reading line', endGap > -4, `last word ${endGap}px above the line`);

  // Tapping record during the 3-2-1 cancels the take and stays on the camera.
  await page.click('#rec');
  await page.waitForSelector('#done', { state: 'visible', timeout: 10000 });
  await page.click('#again');
  await page.waitForSelector('#stage', { state: 'visible' });
  await page.click('#rec');
  await sleep(500);
  await page.click('#rec');
  await sleep(400);
  check('tapping during the countdown stays on the camera', (await page.isVisible('#stage')) && !(await page.isVisible('#done')));
  check('countdown is gone after cancelling it', !(await page.isVisible('#count')));
  check('cancelled take is not recording', await page.evaluate(() => !document.getElementById('rec').classList.contains('on')));
  await page.click('#rec');
  await sleep(300);
  check('record works right after a stop during the countdown', await page.evaluate(() => document.getElementById('rec').classList.contains('on')));
  await sleep(3300);
  await page.click('#rec');
  await page.waitForSelector('#done', { state: 'visible', timeout: 10000 });
  await page.close();

  // Text size change in voice mode keeps the current word on the line.
  page = await newPage(FAKE_SR);
  await openWith(page, LONG);
  if ((await page.getAttribute('#voice', 'aria-checked')) !== 'true') await page.click('#voice');
  await page.evaluate(() => window.__say('line 1 of my script has a few words in it line 2 of my script has'));
  await sleep(1200);
  await page.click('#bigger'); await page.click('#bigger'); await page.click('#bigger');
  await sleep(1200);
  const g = Math.abs(await centerGap(page, '#text .w.now'));
  check('bigger text in voice mode keeps the current word on the line', g < 6, `off by ${g}px`);
  await page.close();

  // Browsers that can't record say so instead of failing silently.
  page = await newPage(() => { delete window.MediaRecorder; });
  await page.fill('#script', 'hello there');
  await page.click('#go');
  await sleep(500);
  check("browsers that can't record get a clear message", ((await page.textContent('#err')) || '').includes("can't record"), await page.textContent('#err'));
  await page.close();

  // Screen stays awake after switching apps and coming back.
  page = await newPage(() => {
    window.__locks = 0;
    Object.defineProperty(navigator, 'wakeLock', { value: { request: async () => { window.__locks++; return { release: async () => {} }; } } });
  });
  await openWith(page, 'hello there');
  await sleep(300);
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await sleep(300);
  check('screen wake lock is requested again on return', await page.evaluate(() => window.__locks >= 2));
  await page.close();

  // Landscape: controls don't cover the script.
  page = await newPage(null, { width: 844, height: 390 });
  await openWith(page, LONG);
  await sleep(500);
  const overlap = await page.evaluate(() => document.getElementById('prompt').getBoundingClientRect().bottom - document.getElementById('bottom').getBoundingClientRect().top);
  check('landscape controls do not cover the script', overlap <= 1, `overlap ${overlap}px`);
  await page.close();
}

async function bugFlow() {
  // Double-tapping Stop keeps the take intact.
  let page = await newPage();
  await openWith(page, 'hello there my friends');
  await page.click('#rec');
  await sleep(4500);
  await page.evaluate(() => { const r = document.getElementById('rec'); r.click(); r.click(); });
  await page.waitForSelector('#done', { state: 'visible', timeout: 10000 });
  const ok = await page.waitForFunction(() => document.getElementById('play').duration > 3, null, { timeout: 8000 }).then(() => true, () => false);
  check('double-tapping Stop keeps the whole take', ok);
  await page.close();

  // Bad saved settings don't break the app.
  page = await newPage(() => {
    if (!sessionStorage.getItem('seeded')) {
      sessionStorage.setItem('seeded', '1');
      Object.entries({ 'tp-fps': 'abc', 'tp-size': 'big', 'tp-speed': 'x', 'tp-quality': '8k', 'tp-format': 'old' }).forEach(([k, v]) => localStorage.setItem(k, v));
    }
  });
  await openWith(page, 'hello there');
  await sleep(500);
  check('bad saved settings still open the camera', await page.isVisible('#stage'));
  check('bad saved settings fall back to a real format', (await page.locator('#formats [aria-pressed="true"]').count()) === 1);
  check('bad saved settings fall back to 30fps', ((await page.textContent('#quality')) || '').includes('30fps'));
  await page.close();

  // Record again keeps the last take if the camera can't reopen.
  page = await newPage(() => {
    const md = navigator.mediaDevices, gum = md.getUserMedia.bind(md);
    let n = 0;
    md.getUserMedia = c => (++n === 2 ? Promise.reject(new DOMException('Camera in use', 'NotReadableError')) : gum(c));
  });
  await openWith(page, 'hello there');
  await recordFor(page, 4000);
  await page.click('#again');
  await sleep(800);
  check('record again failing keeps the take on screen', (await page.isVisible('#done')) && !!(await page.getAttribute('#play', 'src')));
  check('record again failing says why', ((await page.textContent('#doneerr')) || '').includes('Camera in use'));
  await page.close();

  // A recognizer error that keeps coming back turns voice off and says so.
  page = await newPage(() => {
    window.__sr = [];
    window.SpeechRecognition = class {
      constructor() { window.__sr.push(this); }
      start() { setTimeout(() => { this.onerror?.({ error: 'audio-capture' }); this.onend?.(); }, 10); }
      stop() {} abort() {}
    };
  });
  await openWith(page, 'hello there');
  if ((await page.getAttribute('#voice', 'aria-checked')) !== 'true') await page.click('#voice');
  await sleep(9000);
  const n = await page.evaluate(() => window.__sr.length);
  check('a failing recognizer is not restarted endlessly', n <= 6, `${n} restarts`);
  check('a failing recognizer turns voice off', (await page.getAttribute('#voice', 'aria-checked')) === 'false' && await page.isVisible('#speed'));
  check('a failing recognizer explains itself', ((await page.textContent('#voicenote')) || '').toLowerCase().includes('microphone'));
  await page.close();

  // Camera taken by another app mid-take: warn instead of recording a frozen picture.
  page = await newPage(INSTRUMENT);
  await openWith(page, 'hello there');
  await sleep(300);
  await page.click('#rec');
  await sleep(500);
  await page.evaluate(() => { const t = window.__streams.at(-1).getVideoTracks()[0]; t.stop(); t.dispatchEvent(new Event('ended')); });
  check('camera lost mid-take is reported', ((await page.textContent('#camnote')) || '').toLowerCase().includes('camera'));
  await page.close();

  // Mic already muted when the take starts.
  page = await newPage(INSTRUMENT);
  await openWith(page, 'hello there');
  await sleep(300);
  await page.evaluate(() => Object.defineProperty(window.__streams.at(-1).getAudioTracks()[0], 'muted', { value: true }));
  await page.click('#rec');
  await sleep(300);
  check('mic already muted at the start is reported', ((await page.textContent('#camnote')) || '').toLowerCase().includes('microphone'));
  await page.close();

  // Leaving the app mid-take finishes the take instead of recording a frozen picture.
  page = await newPage();
  await openWith(page, 'hello there');
  await page.click('#rec');
  await sleep(4000);
  await page.evaluate(() => { Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true }); document.dispatchEvent(new Event('visibilitychange')); });
  check('leaving the app mid-take saves what was recorded', await page.waitForSelector('#done', { state: 'visible', timeout: 8000 }).then(() => true, () => false));
  await page.close();

  // The camera itself refusing with AbortError still shows a message.
  page = await newPage(() => { navigator.mediaDevices.getUserMedia = () => Promise.reject(new DOMException('Starting videoinput failed', 'AbortError')); });
  await page.fill('#script', 'hello');
  await page.click('#go');
  await sleep(500);
  check('a camera AbortError is explained', ((await page.textContent('#err')) || '').includes('Starting videoinput failed'));
  await page.close();
}

// Run one flow on its own with ONLY=<name>, e.g. ONLY=voiceFlow node tests/e2e.mjs
const flows = { installFlow, updateFlow, captureGcFlow, freezeFlow, stuckStopFlow, settingsFlow, joinFailureFlow, readingFlow, bugFlow, iphoneLengthFlow, polishFlow, manualFlow, robustnessFlow, tapFlow, voiceFlow };
try {
  for (const [name, flow] of Object.entries(flows)) if (!process.env.ONLY || process.env.ONLY === name) await flow();
} catch (e) {
  check('run without exceptions', false, e.stack);
} finally {
  await browser.close();
  server.kill();
}
console.log(failures ? `${failures} FAILED` : 'PASS');
process.exit(failures ? 1 : 0);
