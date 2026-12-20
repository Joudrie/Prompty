import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FORMATS, QUALITIES, cropRect, outputSize, supportedQualities, supportsFps } from '../src/formats.js';

test('formats are vertical, youtube, square, feed in order', () => {
  assert.deepEqual(FORMATS.map(f => f.id), ['vertical', 'youtube', 'square', 'feed']);
  assert.deepEqual(FORMATS.map(f => f.ratio), [9 / 16, 16 / 9, 1, 4 / 5]);
  assert.deepEqual(QUALITIES.map(q => q.short), [720, 1080, 2160]);
});

test('Full HD is recorded at 12 Mbps, and higher quality never gets a lower bitrate', () => {
  assert.equal(QUALITIES.find(q => q.id === '1080p').bitrate, 12e6);
  assert.deepEqual(QUALITIES.map(q => q.bitrate), [...QUALITIES.map(q => q.bitrate)].sort((a, b) => a - b));
});

test('cropRect takes a centered 9:16 slice of a landscape frame', () => {
  assert.deepEqual(cropRect(1920, 1080, 9 / 16), { sx: 656, sy: 0, sw: 608, sh: 1080 });
});
test('cropRect takes a centered 16:9 slice of a portrait frame', () => {
  assert.deepEqual(cropRect(1080, 1920, 16 / 9), { sx: 0, sy: 656, sw: 1080, sh: 608 });
});
test('cropRect takes a centered square', () => {
  assert.deepEqual(cropRect(1920, 1080, 1), { sx: 420, sy: 0, sw: 1080, sh: 1080 });
});

test('outputSize puts the quality on the short side', () => {
  assert.deepEqual(outputSize(1080, 9 / 16, 4000, 4000), { width: 1080, height: 1920 });
  assert.deepEqual(outputSize(1080, 16 / 9, 4000, 4000), { width: 1920, height: 1080 });
  assert.deepEqual(outputSize(2160, 4 / 5, 4000, 4000), { width: 2160, height: 2700 });
});
test('outputSize never upscales past the crop', () => {
  assert.deepEqual(outputSize(1080, 9 / 16, 608, 1080), { width: 608, height: 1080 });
});

test('supportedQualities follows camera capabilities', () => {
  assert.deepEqual(supportedQualities({ width: { max: 1920 }, height: { max: 1080 } }), ['720p', '1080p']);
  assert.deepEqual(supportedQualities({ width: { max: 3840 }, height: { max: 2160 } }), ['720p', '1080p', '4k']);
  assert.deepEqual(supportedQualities({}), ['720p', '1080p']);
});

test('supportsFps follows camera capabilities', () => {
  assert.equal(supportsFps({ frameRate: { max: 60 } }, 60), true);
  assert.equal(supportsFps({}, 60), false);
  assert.equal(supportsFps({}, 30), true);
});

test('a low-resolution camera still gets 720p', () => {
  assert.deepEqual(supportedQualities({ width: { max: 640 }, height: { max: 480 } }), ['720p']);
});
