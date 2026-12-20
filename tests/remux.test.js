import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { remuxToMp4, repairPieces, MEDIABUNNY } from '../src/remux.js';

const lib = await import(new URL('../src/' + MEDIABUNNY.slice(2), import.meta.url));
// A 12-second recording in one-second pieces, with frames of uneven length like a real camera.
const PIECES = new Uint8Array(await readFile(new URL('./fixtures/pieces.mp4', import.meta.url)));
const FRAMES = 309, LENGTH = 12;

function boxes(buf, from = 0, to = buf.length) {
  const v = new DataView(buf.buffer, buf.byteOffset, buf.byteLength), out = [];
  for (let o = from; o + 8 <= to;) {
    let size = v.getUint32(o), head = 8;
    const type = String.fromCharCode(...buf.subarray(o + 4, o + 8));
    if (size === 1) { size = Number(v.getBigUint64(o + 8)); head = 16; }
    if (size === 0) size = to - o;
    out.push({ o, size, type, head }); o += size;
  }
  return out;
}
const topTypes = buf => boxes(buf).map(b => b.type);

// Where each video frame's duration is stored, piece by piece (track 1 is the picture).
function videoDurationSlots(buf) {
  const v = new DataView(buf.buffer, buf.byteOffset, buf.byteLength), pieces = [];
  for (const moof of boxes(buf).filter(b => b.type === 'moof')) {
    for (const traf of boxes(buf, moof.o + moof.head, moof.o + moof.size).filter(b => b.type === 'traf')) {
      const inner = boxes(buf, traf.o + traf.head, traf.o + traf.size);
      if (v.getUint32(inner.find(b => b.type === 'tfhd').o + 12) !== 1) continue;
      for (const trun of inner.filter(b => b.type === 'trun')) {
        const flags = v.getUint32(trun.o + 8) & 0xffffff, n = v.getUint32(trun.o + 12);
        assert.ok(flags & 0x100, 'fixture has per-frame durations');
        const first = trun.o + 16 + (flags & 1 ? 4 : 0) + (flags & 4 ? 4 : 0);
        const stride = [0x100, 0x200, 0x400, 0x800].filter(f => flags & f).length * 4;
        pieces.push(Array.from({ length: n }, (_, i) => first + i * stride));
      }
    }
  }
  return pieces;
}

// iPhone Safari writes one frame with a duration of 0xFFFFFFFF ticks. Put one where asked.
function withBogusFrame(where) {
  const buf = PIECES.slice(), slots = videoDurationSlots(buf), mid = slots[slots.length >> 1];
  const at = { last: slots.at(-1).at(-1), 'end of a middle piece': mid.at(-1), 'middle of a piece': mid[mid.length >> 1], first: slots[0][0] }[where];
  new DataView(buf.buffer).setUint32(at, 0xffffffff);
  return new Blob([buf], { type: 'video/mp4' });
}

async function describe(blob) {
  const input = new lib.Input({ source: new lib.BlobSource(blob), formats: lib.ALL_FORMATS });
  const video = await input.getPrimaryVideoTrack(), audio = await input.getPrimaryAudioTrack();
  let frames = 0, last = 0, ordered = true, longest = 0, prev = -1;
  for await (const p of new lib.EncodedPacketSink(video).packets()) {
    frames++; last = Math.max(last, p.timestamp); longest = Math.max(longest, p.duration);
    if (p.timestamp <= prev) ordered = false;
    prev = p.timestamp;
  }
  let sound = 0;
  for await (const p of new lib.EncodedPacketSink(audio).packets()) sound = Math.max(sound, p.timestamp + p.duration);
  return { duration: await input.computeDuration(), frames, last, ordered, longest, sound, first: await video.getFirstTimestamp() };
}

function assertGoodTake(d, label) {
  assert.equal(d.frames, FRAMES, `${label}: every frame is there`);
  assert.ok(d.ordered, `${label}: frames are in order`);
  assert.ok(d.first < 0.1, `${label}: starts at the start (${d.first})`);
  assert.ok(d.last > LENGTH - 0.2 && d.last < LENGTH + 0.1, `${label}: last frame at ${d.last}`);
  assert.ok(Math.abs(d.duration - LENGTH) < 0.15, `${label}: length is ${d.duration}`);
  assert.ok(d.longest < 0.2, `${label}: no frame is held for ${d.longest}s`);
  assert.ok(Math.abs(d.sound - LENGTH) < 0.15, `${label}: sound runs ${d.sound}`);
}

test('a recording made in pieces becomes one ordinary MP4 with every frame', async () => {
  const pieces = new Blob([PIECES], { type: 'video/mp4' });
  assert.ok(topTypes(PIECES).includes('moof'), 'fixture is in pieces');
  const whole = await remuxToMp4(pieces, lib);
  const types = topTypes(new Uint8Array(await whole.arrayBuffer()));
  assert.ok(!types.includes('moof'), `no pieces left: ${types}`);
  assert.ok(types.includes('moov') && types.includes('mdat'), `${types}`);
  assert.equal(whole.type, 'video/mp4');
  assertGoodTake(await describe(whole), 'clean');
});

for (const where of ['last', 'end of a middle piece', 'middle of a piece', 'first']) {
  test(`iPhone's nonsense frame duration (${where} frame) doesn't reach the saved video`, async () => {
    const broken = withBogusFrame(where);
    await assert.rejects(async () => assertGoodTake(await describe(broken), 'as recorded'), 'the recording really is broken as recorded');
    // The repaired pieces alone already have the right length (the fallback if joining fails)...
    assertGoodTake(await describe(await repairPieces(broken)), 'repaired pieces');
    // ...and the joined video is right too.
    const whole = await remuxToMp4(broken, lib);
    assert.ok(!topTypes(new Uint8Array(await whole.arrayBuffer())).includes('moof'));
    assertGoodTake(await describe(whole), 'joined');
  });
}

test('a clean recording is left untouched by the repair', async () => {
  const pieces = new Blob([PIECES], { type: 'video/mp4' });
  assert.equal(await repairPieces(pieces), pieces);
});

test('a recording whose clock did not start at zero still starts at zero', async () => {
  const buf = PIECES.slice(), v = new DataView(buf.buffer);
  for (const moof of boxes(buf).filter(b => b.type === 'moof')) {
    for (const traf of boxes(buf, moof.o + moof.head, moof.o + moof.size).filter(b => b.type === 'traf')) {
      const inner = boxes(buf, traf.o + traf.head, traf.o + traf.size);
      const scale = v.getUint32(inner.find(b => b.type === 'tfhd').o + 12) === 1 ? 15360 : 48000;
      const tfdt = inner.find(b => b.type === 'tfdt');
      assert.equal(buf[tfdt.o + 8], 1);
      v.setBigUint64(tfdt.o + 12, v.getBigUint64(tfdt.o + 12) + BigInt(5180400 * scale));   // 1,439 hours in
    }
  }
  assertGoodTake(await describe(await remuxToMp4(new Blob([buf]), lib)), 'offset clock');
});

test('long takes are handed over in stretches and still come out byte-for-byte the same', async () => {
  const pieces = new Blob([PIECES], { type: 'video/mp4' });
  const inOne = new Uint8Array(await (await remuxToMp4(pieces, lib)).arrayBuffer());
  const inStretches = new Uint8Array(await (await remuxToMp4(pieces, lib, { sealAt: 20000 })).arrayBuffer());
  assert.deepEqual(inStretches, inOne);
});

// Moves the start time of every piece after the first few back by `ticks`, for one track, so
// each new piece begins slightly before the previous one ended. A real 4:25 iPhone take had
// this (a piece starting at 12.4466s after a frame at 12.4483s) and could not be joined.
function withOverlappingPieces(trackId, ticks, { every = 1 } = {}) {
  const buf = PIECES.slice(), v = new DataView(buf.buffer);
  let shifted = 0n, n = 0;
  for (const moof of boxes(buf).filter(b => b.type === 'moof')) {
    if (n++ === 0) continue;
    if ((n - 1) % every === 0) shifted += BigInt(ticks);
    for (const traf of boxes(buf, moof.o + moof.head, moof.o + moof.size).filter(b => b.type === 'traf')) {
      const inner = boxes(buf, traf.o + traf.head, traf.o + traf.size);
      if (v.getUint32(inner.find(b => b.type === 'tfhd').o + 12) !== trackId) continue;
      const tfdt = inner.find(b => b.type === 'tfdt');
      v.setBigUint64(tfdt.o + 12, v.getBigUint64(tfdt.o + 12) - BigInt(ticks));   // this piece only
    }
  }
  return new Blob([buf], { type: 'video/mp4' });
}

test('pieces whose picture overlaps by a hair still join, with every frame in order', async () => {
  // One frame gap (512 ticks) plus 26 ticks: the new piece starts 1.7 ms before the last frame,
  // the overlap in the real take.
  const d = await describe(await remuxToMp4(withOverlappingPieces(1, 538), lib));
  assertGoodTake(d, 'tiny overlap');
});

test('pieces whose picture overlaps by several frames still join', async () => {
  const d = await describe(await remuxToMp4(withOverlappingPieces(1, 1700), lib));   // 110 ms
  assert.equal(d.frames, FRAMES);
  assert.ok(d.ordered, 'frames are in order');
  assert.ok(Math.abs(d.duration - LENGTH) < 0.2, `length is ${d.duration}`);
});

test('pieces whose sound overlaps still join', async () => {
  const d = await describe(await remuxToMp4(withOverlappingPieces(2, 2000), lib));   // 42 ms at 48 kHz
  assert.equal(d.frames, FRAMES);
  assert.ok(Math.abs(d.sound - LENGTH) < 0.2, `sound runs ${d.sound}`);
});

test('a recording with only its opening and no frames is reported as empty, not joined into an empty file', async () => {
  const firstPiece = boxes(PIECES).find(b => b.type === 'moof').o;
  await assert.rejects(remuxToMp4(new Blob([PIECES.slice(0, firstPiece)]), lib), e => e.empty === true);
});

test('a take cut off without its ending still joins from the pieces that arrived', async () => {
  const pieces = boxes(PIECES).filter(b => b.type === 'moof');
  const cut = pieces[pieces.length - 3].o;   // the last three pieces never arrived
  const d = await describe(await remuxToMp4(new Blob([PIECES.slice(0, cut)]), lib));
  assert.ok(d.frames > FRAMES * 0.6 && d.frames < FRAMES, `${d.frames} frames`);
  assert.ok(Math.abs(d.duration - d.frames / FRAMES * LENGTH) < 0.5, `${d.duration}s for ${d.frames} frames`);
});
