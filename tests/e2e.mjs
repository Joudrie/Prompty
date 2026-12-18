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

try {
  await manualFlow();
} catch (e) {
  check('run without exceptions', false, e.stack);
} finally {
  await browser.close();
  server.kill();
}
console.log(failures ? `${failures} FAILED` : 'PASS');
process.exit(failures ? 1 : 0);
