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
  args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', '--autoplay-policy=no-user-gesture-required'],
});

async function newPage(initScript) {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, permissions: ['camera', 'microphone'] });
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
  check('failed quality switch says so', ((await page.textContent('#camnote')) || '').includes('Could not switch'));

  await page.click('#rec');
  await sleep(600);
  await page.evaluate(() => window.__streams.at(-1).getAudioTracks()[0].dispatchEvent(new Event('mute')));
  check('muted microphone during a take shows a warning', ((await page.textContent('#camnote')) || '').toLowerCase().includes('microphone'));
  await sleep(3500);
  await page.click('#rec');
  await page.waitForSelector('#done', { state: 'visible', timeout: 10000 });
  const firstUrl = await page.getAttribute('#play', 'src');
  await page.click('#again');
  await page.waitForSelector('#stage', { state: 'visible' });
  check('the previous take is released from memory', await page.evaluate(u => window.__revoked.has(u), firstUrl));
  await page.click('#close');
  await page.context().close();
}

try {
  await manualFlow();
  await robustnessFlow();
  await voiceFlow();
} catch (e) {
  check('run without exceptions', false, e.stack);
} finally {
  await browser.close();
  server.kill();
}
console.log(failures ? `${failures} FAILED` : 'PASS');
process.exit(failures ? 1 : 0);
