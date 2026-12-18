// iPhone Safari stops writing picture into a recording kept in one piece once it holds about
// 18 MB (about 10 seconds at 1080p), so takes are recorded in one-second pieces. Pieces make a
// "fragmented" MP4, which Photos shows with a wrong length (1000+ hours). This rebuilds it as
// one ordinary MP4, copying the picture and sound as they are: nothing is re-encoded.

export const MEDIABUNNY = './vendor/mediabunny-1.66.8.min.js';

// Collects what the muxer writes, in order, without holding two copies of the video.
// The muxer goes back once at the end to fill in sizes; those writes patch earlier bytes.
function collector() {
  const parts = [];   // { start, bytes }
  let end = 0;
  return {
    write({ data, position }) {
      const bytes = new Uint8Array(data);   // the muxer may reuse its buffer
      if (position === end) { parts.push({ start: position, bytes }); end += bytes.length; return; }
      if (position > end) throw new Error(`unexpected gap in output at ${position}`);
      let i = 0;   // overwrite earlier bytes, possibly across several parts
      for (const p of parts) {
        const from = Math.max(position + i, p.start), to = Math.min(position + bytes.length, p.start + p.bytes.length);
        if (from >= to) continue;
        p.bytes.set(bytes.subarray(from - position, to - position), from - p.start);
        i = to - position;
      }
      if (position + bytes.length > end) {
        const rest = bytes.subarray(end - position);
        parts.push({ start: end, bytes: rest }); end += rest.length;
      }
    },
    blob: type => new Blob(parts.map(p => p.bytes), { type }),
  };
}

export async function remuxToMp4(blob, lib) {
  const { Input, Output, Conversion, BlobSource, StreamTarget, Mp4OutputFormat, ALL_FORMATS } = lib;
  const out = collector();
  const input = new Input({ source: new BlobSource(blob), formats: ALL_FORMATS });
  const output = new Output({
    format: new Mp4OutputFormat({ fastStart: false }),
    target: new StreamTarget(new WritableStream({ write: chunk => out.write(chunk) })),
  });
  const conversion = await Conversion.init({ input, output, showWarnings: false });
  if (!conversion.isValid) throw new Error('this recording could not be rebuilt');
  await conversion.execute();
  return out.blob('video/mp4');
}
