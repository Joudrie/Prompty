// iPhone Safari stops writing picture into a recording kept in one piece after about 10 seconds
// (WebKit bug 315091), so takes are recorded in one-second pieces. Pieces make a "fragmented"
// MP4, and Safari writes one frame in it with a nonsense duration (0xFFFFFFFF ticks, about
// 1,988 hours), which gives the video a wrong length and freezes it in Photos.
//
// So after a take: 1) repair any nonsense frame duration, 2) rebuild the pieces as one ordinary
// MP4. The picture and sound are copied as they are; nothing is re-encoded.

export const MEDIABUNNY = './vendor/mediabunny-1.66.8.min.js';

const BOGUS = 0x40000000;   // no real frame lasts this many ticks (hours, at any timescale in use)
const type = (v, o) => String.fromCharCode(v.getUint8(o + 4), v.getUint8(o + 5), v.getUint8(o + 6), v.getUint8(o + 7));

// Calls fn(offset, size, type, headerSize) for each box in v between from and to.
function eachBox(v, from, to, fn) {
  for (let o = from; o + 8 <= to;) {
    let size = v.getUint32(o), head = 8;
    if (size === 1) { size = Number(v.getBigUint64(o + 8)); head = 16; }
    if (size === 0) size = to - o;
    if (size < head || o + size > to) return;
    fn(o, size, type(v, o), head);
    o += size;
  }
}

// Fixes nonsense frame durations inside one moof box, in place. Returns how many it fixed.
function repairMoof(v) {
  let fixed = 0;
  eachBox(v, 8, v.byteLength, (o, size, t, head) => {
    if (t !== 'traf') return;
    eachBox(v, o + head, o + size, (q, qsize, qt) => {
      if (qt !== 'trun') return;
      const flags = v.getUint32(q + 8) & 0xffffff, count = v.getUint32(q + 12);
      if (!(flags & 0x100)) return;   // no per-frame durations here
      const first = q + 16 + (flags & 0x1 ? 4 : 0) + (flags & 0x4 ? 4 : 0);
      const stride = 4 + (flags & 0x200 ? 4 : 0) + (flags & 0x400 ? 4 : 0) + (flags & 0x800 ? 4 : 0);
      if (first + count * stride > q + qsize) return;
      const sane = [], bad = [];
      for (let i = 0; i < count; i++) {
        const at = first + i * stride, d = v.getUint32(at);
        if (d >= BOGUS) bad.push(at); else if (d > 0) sane.push(d);
      }
      if (!bad.length) return;
      sane.sort((a, b) => a - b);
      const typical = sane.length ? sane[sane.length >> 1] : 1;   // the usual frame length nearby
      for (const at of bad) { v.setUint32(at, typical); fixed++; }
    });
  });
  return fixed;
}

// Returns the recording with nonsense frame durations repaired (or the same blob if it had none).
// Only the small index boxes are read; the picture and sound data are not loaded into memory.
export async function repairPieces(blob) {
  const parts = [];
  let o = 0, copiedTo = 0, fixed = 0;
  while (o + 8 <= blob.size) {
    const h = new DataView(await blob.slice(o, Math.min(o + 16, blob.size)).arrayBuffer());
    let size = h.getUint32(0);
    if (size === 1 && h.byteLength >= 16) size = Number(h.getBigUint64(8));
    if (size === 0) size = blob.size - o;
    if (size < 8 || o + size > blob.size) break;
    if (type(h, 0) === 'moof') {
      const v = new DataView(await blob.slice(o, o + size).arrayBuffer());
      const n = repairMoof(v);
      if (n) { parts.push(blob.slice(copiedTo, o), v.buffer); copiedTo = o + size; fixed += n; }
    }
    o += size;
  }
  if (!fixed) return blob;
  parts.push(blob.slice(copiedTo));
  return new Blob(parts, { type: blob.type });
}

// Collects what the muxer writes. Finished stretches are handed to the browser as Blobs so a
// long take isn't held in the page's memory twice. The muxer goes back at the end to fill in
// sizes; those writes patch earlier bytes, wherever they now live.
function collector(sealAt = 8 << 20) {
  const sealed = [];   // { start, size, blob }
  let open = [], openStart = 0, openSize = 0;   // { start, bytes }
  const end = () => openStart + openSize;
  const seal = () => {
    if (!openSize) return;
    sealed.push({ start: openStart, size: openSize, blob: new Blob(open.map(p => p.bytes)) });
    openStart += openSize; open = []; openSize = 0;
  };
  return {
    write({ data, position }) {
      const bytes = new Uint8Array(data);   // copy: the muxer may reuse its buffer
      if (position > end()) throw new Error(`unexpected gap in output at ${position}`);
      const stop = position + bytes.length;
      for (const s of sealed) {   // patch bytes already handed over
        const from = Math.max(position, s.start), to = Math.min(stop, s.start + s.size);
        if (from >= to) continue;
        s.blob = new Blob([s.blob.slice(0, from - s.start), bytes.subarray(from - position, to - position), s.blob.slice(to - s.start)]);
      }
      for (const p of open) {   // patch bytes still in memory
        const from = Math.max(position, p.start), to = Math.min(stop, p.start + p.bytes.length);
        if (from < to) p.bytes.set(bytes.subarray(from - position, to - position), from - p.start);
      }
      if (stop > end()) {
        const rest = bytes.subarray(end() - position);
        open.push({ start: end(), bytes: rest }); openSize += rest.length;
        if (openSize >= sealAt) seal();
      }
    },
    blob: type => new Blob([...sealed.map(s => s.blob), ...open.map(p => p.bytes)], { type }),
  };
}

const TICK = 0.001;     // seconds between forced timestamps: big enough to survive rounding into the file's own clock
const MAX_FRAME = 1;   // seconds; a longer "frame" at the very end is a writing error

// Rebuilds a recording made in pieces as one ordinary MP4. Every frame and sound packet is
// copied across as it is, in time order, with the clock starting at zero.
export async function remuxToMp4(blob, lib, { sealAt } = {}) {
  const { Input, Output, BlobSource, StreamTarget, Mp4OutputFormat, ALL_FORMATS, EncodedPacketSink, EncodedVideoPacketSource, EncodedAudioPacketSource } = lib;
  const out = collector(sealAt);
  const input = new Input({ source: new BlobSource(await repairPieces(blob)), formats: ALL_FORMATS });
  const video = await input.getPrimaryVideoTrack(), audio = await input.getPrimaryAudioTrack();
  if (!video || !video.codec) throw new Error('no picture found in this recording');
  const output = new Output({
    format: new Mp4OutputFormat({ fastStart: false }),
    target: new StreamTarget(new WritableStream({ write: chunk => out.write(chunk) })),
  });

  const tracks = [];
  const add = async (track, source, isVideo) => {
    const iterator = new EncodedPacketSink(track).packets()[Symbol.asyncIterator]();
    const t = { source, iterator, meta: { decoderConfig: await track.getDecoderConfig() }, first: await track.getFirstTimestamp(), next: null, isVideo, last: -1, started: false };
    t.next = (await iterator.next()).value ?? null;
    tracks.push(t);
  };
  const videoSource = new EncodedVideoPacketSource(video.codec);
  output.addVideoTrack(videoSource, { rotation: video.rotation });
  await add(video, videoSource, true);
  if (audio?.codec) {
    const audioSource = new EncodedAudioPacketSource(audio.codec);
    output.addAudioTrack(audioSource);
    await add(audio, audioSource, false);
  }
  await output.start();

  const zero = Math.min(...tracks.map(t => t.first));   // whatever the recorder's clock said, start at 0
  for (;;) {
    let t = null;
    for (const c of tracks) if (c.next && (!t || c.next.timestamp < t.next.timestamp)) t = c;
    if (!t) break;
    const p = t.next;
    t.next = (await t.iterator.next()).value ?? null;
    if (t.isVideo && !t.started && p.type !== 'key') continue;   // a video can only start on a full frame
    t.started = true;
    // iPhone's pieces can overlap by a hair (one began at 12.4466s after a frame at 12.4483s),
    // and a file can't hold time going backwards. So within each track every timestamp is
    // forced to come after the one before it. Recorders write frames in the order they are
    // shown, so this never reorders anything.
    const timestamp = Math.max(0, p.timestamp - zero, t.last + TICK);
    t.last = timestamp;
    const fixed = p.clone({
      timestamp,
      duration: p.duration > MAX_FRAME || !(p.duration >= 0) ? (t.isVideo ? 1 / 30 : 0) : p.duration,
    });
    await t.source.add(fixed, t.meta);
    t.meta = undefined;   // the decoder details only go with the first packet
  }
  // Only the start of a file and no frames: nothing to show, and saying so beats an empty video.
  if (!tracks[0].started) throw Object.assign(new Error('no picture was recorded'), { empty: true });
  await output.finalize();
  return out.blob('video/mp4');
}
