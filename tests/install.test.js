import { test } from 'node:test';
import assert from 'node:assert/strict';
import { detect, stepsFor } from '../src/install.js';

const UA = {
  safari27: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/27.0 Mobile/15E148 Safari/604.1',
  safari26: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.1 Mobile/15E148 Safari/604.1',
  safari17: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1',
  chromeIos: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/157.0.0.0 Mobile/15E148 Safari/604.1',
  instagram: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/22G86 Instagram 410.0.0.25.74 (iPhone17,1; iOS 18_6; en_US)',
  tiktok: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 musical_ly_40.0.0 BytedanceWebview/d8a21c6',
  ipad: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/27.0 Safari/605.1.15',
  android: 'Mozilla/5.0 (Linux; Android 17; Pixel 9 Pro) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/157.0.0.0 Mobile Safari/537.36',
  samsung: 'Mozilla/5.0 (Linux; Android 16; SM-S938B) AppleWebKit/537.36 (KHTML, like Gecko) SamsungBrowser/29.0 Chrome/136.0.0.0 Mobile Safari/537.36',
  mac: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/157.0.0.0 Safari/537.36',
};
const guide = (ua, extra) => stepsFor(detect({ ua, ...extra }));
const texts = g => g.steps.map(s => s.text).join(' | ');

test('iOS 27 Safari: three lines, Share, View More, Add to Home Screen, Add', () => {
  const g = guide(UA.safari27);
  assert.equal(g.steps.length, 5);
  assert.match(g.steps[0].text, /three lines.*left of the address bar/);
  assert.match(g.steps[1].text, /Share/);
  assert.match(g.steps[2].text, /View More/);
  assert.match(g.steps[3].text, /Add to Home Screen/);
  assert.match(g.steps[4].text, /\*\*Add\*\*/);
  assert.match(g.tip, /Share button/, 'covers the layouts that show Share in the bar');
});

test('iOS 26 Safari starts from the ••• button', () => {
  const g = guide(UA.safari26);
  assert.match(g.steps[0].text, /•••.*right of the address bar/);
  assert.match(texts(g), /View More/);
});

test('iOS 18 and earlier: Share is in the bottom bar and there is no View More', () => {
  const g = guide(UA.safari17);
  assert.equal(g.steps.length, 3);
  assert.match(g.steps[0].text, /Share.*bar at the bottom/);
  assert.doesNotMatch(texts(g), /View More/);
});

test('a newer iOS than we know gets the latest steps we know', () => {
  assert.deepEqual(guide(UA.safari27.replace('Version/27.0', 'Version/29.0')), guide(UA.safari27));
});

test('links opened inside Instagram or TikTok are sent to Safari first, with a link to copy', () => {
  for (const ua of [UA.instagram, UA.tiktok]) {
    const g = guide(ua);
    assert.match(g.title, /open this in Safari/);
    assert.ok(g.copy);
  }
});

test('Chrome on iPhone uses its own Share button, with Safari as the fallback', () => {
  const g = guide(UA.chromeIos);
  assert.match(g.steps[0].text, /Share/);
  assert.match(g.tip, /Safari/);
  assert.ok(g.copy);
});

test('iPad (which calls itself a Mac) is treated as iOS', () => {
  assert.equal(detect({ ua: UA.ipad, platform: 'MacIntel', touchPoints: 5 }).os, 'ios');
  assert.equal(detect({ ua: UA.ipad, platform: 'MacIntel', touchPoints: 0 }).os, 'other');
});

test('Android browsers get their own menus', () => {
  assert.match(texts(guide(UA.android)), /⋮.*Install/);
  assert.match(texts(guide(UA.samsung)), /Add page to/);
});

test('already on the Home Screen, and computers, are recognised', () => {
  assert.equal(detect({ ua: UA.safari27, standalone: true }).installed, true);
  assert.equal(detect({ ua: UA.mac }).os, 'other');
});

test('every step has an icon that exists', async () => {
  const src = await (await import('node:fs/promises')).readFile(new URL('../src/install.js', import.meta.url), 'utf8');
  const icons = [...src.match(/const ICONS = \{([\s\S]*?)\n\};/)[1].matchAll(/^\s*(\w+):/gm)].map(m => m[1]);
  for (const ua of Object.values(UA)) for (const s of guide(ua).steps) assert.ok(icons.includes(s.icon), s.icon);
});
