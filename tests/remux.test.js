import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { remuxToMp4, MEDIABUNNY } from '../src/remux.js';

const lib = await import(new URL('../src/' + MEDIABUNNY.slice(2), import.meta.url));

function topBoxes(buf) {
  const v = new DataView(buf.buffer, buf.byteOffset, buf.byteLength), out = [];
  for (let o = 0; o + 8 <= buf.length;) {
    let size = v.getUint32(o);
    const type = String.fromCharCode(...buf.subarray(o + 4, o + 8));
    if (size === 1) size = Number(v.getBigUint64(o + 8));
    if (size === 0) size = buf.length - o;
    out.push(type); o += size;
  }
  return out;
}

async function describe(blob) {
  const input = new lib.Input({ source: new lib.BlobSource(blob), formats: lib.ALL_FORMATS });
  const video = await input.getPrimaryVideoTrack(), audio = await input.getPrimaryAudioTrack();
  let frames = 0, last = 0;
  const sink = new lib.EncodedPacketSink(video);
  for await (const p of sink.packets()) { frames++; last = Math.max(last, p.timestamp); }
  return { duration: await input.computeDuration(), frames, last, audio: !!audio };
}

test('a recording made in pieces becomes one ordinary MP4 with every frame', async () => {
  const pieces = new Blob([await readFile(new URL('./fixtures/pieces.mp4', import.meta.url))], { type: 'video/mp4' });
  assert.ok(topBoxes(new Uint8Array(await pieces.arrayBuffer())).includes('moof'), 'fixture is fragmented');
  const before = await describe(pieces);
  const whole = await remuxToMp4(pieces, lib);
  const boxes = topBoxes(new Uint8Array(await whole.arrayBuffer()));
  assert.ok(!boxes.includes('moof'), `no pieces left: ${boxes}`);
  assert.ok(boxes.includes('moov') && boxes.includes('mdat'), `${boxes}`);
  const after = await describe(whole);
  assert.equal(after.frames, before.frames);
  assert.equal(after.frames, 360);
  assert.ok(after.last > 11.9, `last frame at ${after.last}`);
  assert.ok(Math.abs(after.duration - 12) < 0.1, `duration ${after.duration}`);
  assert.ok(after.audio);
  assert.equal(whole.type, 'video/mp4');
});
