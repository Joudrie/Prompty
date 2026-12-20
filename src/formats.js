// Video formats and camera quality math. Pure functions, no DOM.

export const FORMATS = [
  { id: 'vertical', label: 'TikTok, Reels, Shorts', ratio: 9 / 16 },
  { id: 'youtube', label: 'YouTube', ratio: 16 / 9 },
  { id: 'square', label: 'Square post', ratio: 1 },
  { id: 'feed', label: 'Instagram feed', ratio: 4 / 5 },
];

export const QUALITIES = [
  { id: '720p', short: 720, bitrate: 8e6 },
  { id: '1080p', short: 1080, bitrate: 12e6 },   // high enough that platforms' own compression has clean footage to work from
  { id: '4k', short: 2160, bitrate: 24e6 },
];

// Largest centered crop of a srcW x srcH frame whose width/height equals ratio.
export function cropRect(srcW, srcH, ratio) {
  let sw, sh;
  if (srcW / srcH > ratio) { sh = srcH; sw = Math.round(srcH * ratio); }
  else { sw = srcW; sh = Math.round(srcW / ratio); }
  return { sx: Math.round((srcW - sw) / 2), sy: Math.round((srcH - sh) / 2), sw, sh };
}

const even = n => Math.max(2, Math.round(n / 2) * 2);

// Output size with `short` on the short side, scaled down (never up) to fit maxW x maxH.
export function outputSize(short, ratio, maxW, maxH) {
  let width = ratio < 1 ? short : short * ratio;
  let height = ratio < 1 ? short / ratio : short;
  const scale = Math.min(1, maxW / width, maxH / height);
  return { width: even(width * scale), height: even(height * scale) };
}

export function supportedQualities(caps = {}) {
  const w = caps.width?.max, h = caps.height?.max;
  if (!w || !h) return ['720p', '1080p'];
  const long = Math.max(w, h);
  const ok = QUALITIES.filter(q => long >= q.short * 16 / 9 * 0.95).map(q => q.id);
  return ok.length ? ok : ['720p'];   // low-resolution cameras: record what they have
}

export function supportsFps(caps = {}, fps) {
  const max = caps.frameRate?.max;
  return max ? max >= fps : fps === 30;
}
