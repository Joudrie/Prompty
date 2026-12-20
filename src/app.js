import { FORMATS, QUALITIES, cropRect, outputSize, supportedQualities, supportsFps } from './formats.js';
import { tokenize, createFollower, createTranscriptTracker } from './follow.js';
import { scriptStats, formatClock } from './text.js';
import { remuxToMp4, repairPieces, MEDIABUNNY } from './remux.js';
import { addToHomeScreen } from './install.js';

const $ = id => document.getElementById(id);
const store = {
  get: (k, d) => { try { return localStorage.getItem(k) ?? d; } catch { return d; } },
  set: (k, v) => { try { localStorage.setItem(k, v); } catch {} },
};
const MIN_SIZE = 14, MAX_SIZE = 64, READ_AT = 0.28;   // text sizes in px; reading line position in the script area
const num = (v, d, lo, hi) => { const n = Number(v); return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : d; };

export const state = {
  recording: false,
  format: FORMATS.some(f => f.id === store.get('tp-format')) ? store.get('tp-format') : 'vertical',
  quality: QUALITIES.some(q => q.id === store.get('tp-quality')) ? store.get('tp-quality') : '1080p',
  fps: store.get('tp-fps') === '60' ? 60 : 30,
  speed: num(store.get('tp-speed'), 30, 0, 100),   // slider 0–100
  size: num(store.get('tp-size'), 30, MIN_SIZE, MAX_SIZE),
  manual: true,
};

let stream, caps = {}, recorder, chunks = [], blob, ext = 'mp4', tick, lock, capture, playUrl, camGen = 0, opening = false;
let y = 0, targetY = null, scrolling = false, paused = false, last = 0, drawing = false, takeStart = 0, takeFormat = null, countTimer = null;
const view = $('view'), ctx = view.getContext('2d'), cam = $('cam');

// ---------- script screen ----------
const script = $('script');
script.value = store.get('tp-script', '');
let undoText = null, undoTimer;

function updateSetup() {
  $('stats').textContent = scriptStats(script.value).label;
  $('clear').hidden = !script.value && undoText === null;
  $('clear').textContent = undoText !== null ? 'Undo' : 'Clear';
}
script.addEventListener('input', () => {
  store.set('tp-script', script.value);
  if (script.value) { undoText = null; clearTimeout(undoTimer); }
  $('err').textContent = '';
  updateSetup();
});

$('clear').onclick = () => {
  if (undoText !== null) { script.value = undoText; undoText = null; }
  else { undoText = script.value; script.value = ''; clearTimeout(undoTimer); undoTimer = setTimeout(() => { undoText = null; updateSetup(); }, 6000); }
  store.set('tp-script', script.value);
  updateSetup();
};

$('paste').onclick = async () => {
  try {
    const t = await navigator.clipboard.readText();
    if (!t.trim()) throw new Error('empty');
    script.value = t; script.dispatchEvent(new Event('input'));
  } catch {
    script.focus();
    $('err').textContent = 'Press and hold in the box, then tap Paste.';
  }
};

// ---------- prompter text ----------
const pxPerSec = () => 15 + state.speed / 100 * 185;
const SPEED_STEP = 5;   // what one tap on − or + changes
let spans = [];

function renderText() {
  const text = $('text');
  text.textContent = '';
  // Keep the script's line breaks: split into words and whitespace, wrap words in spans.
  let i = 0;
  for (const part of script.value.trim().split(/(\s+)/)) {
    if (!part) continue;
    if (/^\s+$/.test(part)) { text.append(part); continue; }
    const s = document.createElement('span');
    s.className = 'w'; s.dataset.i = i++; s.textContent = part;
    text.append(s);
  }
  spans = [...text.querySelectorAll('.w')];
  marked = -1;
  return tokenize(script.value);
}

function showSettings() {
  $('col').style.fontSize = state.size + 'px';
  $('speed').value = state.speed;
  $('speed').style.setProperty('--p', state.speed + '%');
  store.set('tp-speed', state.speed); store.set('tp-size', state.size);
}

const center = w => w.offsetTop + w.offsetHeight / 2;
const startY = () => spans.length ? center(spans[0]) : 0;    // first word on the reading line
const endY = () => spans.length ? center(spans[spans.length - 1]) : 0;   // last word on the reading line

function place() { $('text').style.transform = `translateY(${$('prompt').clientHeight * READ_AT - y}px)`; }

// Move the script so word i sits on the reading line (eased in the frame loop).
export function scrollToWord(i) {
  if (spans[i]) targetY = center(spans[i]);
}

export function setManual(on) {
  state.manual = on;
  $('speedbox').hidden = !on;
  $('following').hidden = on;
  targetY = null;
  setPaused(false);
}

function setPaused(on) {
  paused = on;
  $('paused').hidden = !on;
}

// The word under (or nearest to) a tap, so small text is still easy to hit.
function wordAt(x, y) {
  let best = -1, bestD = 28;   // px: taps further than this from any word don't count
  for (let i = 0; i < spans.length; i++) {
    for (const r of spans[i].getClientRects()) {
      const dx = Math.max(r.left - x, 0, x - r.right), dy = Math.max(r.top - y, 0, y - r.bottom);
      const d = Math.hypot(dx, dy);
      if (d < bestD) { bestD = d; best = i; }
    }
  }
  return best;
}

$('prompt').onclick = e => {
  if (state.manual) { if (scrolling) setPaused(!paused); return; }
  // Following your voice: tap a word to say "I'm here". Handy when singing or a word isn't heard.
  const i = wordAt(e.clientX, e.clientY);
  if (i >= 0) hooks.onWordTap(i);
};

function frame(now) {
  const dt = Math.min(0.1, (now - last) / 1000);
  last = now;
  if (state.manual && scrolling && !paused) {
    const end = endY();
    if (y < end) { y = Math.min(end, y + pxPerSec() * dt); place(); }
  } else if (!state.manual && targetY !== null) {
    y += (targetY - y) * Math.min(1, dt * 6);
    if (Math.abs(targetY - y) < 0.5) y = targetY;
    place();
  }
  if (drawing) draw();
  requestAnimationFrame(frame);
}
requestAnimationFrame(now => { last = now; frame(now); });

// ---------- camera + canvas ----------
const fmt = () => FORMATS.find(f => f.id === state.format) || FORMATS[0];
const qual = () => QUALITIES.find(q => q.id === state.quality) || QUALITIES[1];
const ratioText = f => f.ratio === 1 ? '1:1' : f.ratio === 4 / 5 ? '4:5' : f.ratio < 1 ? '9:16' : '16:9';

// iPhone pauses the camera's <video> when something else takes the audio (voice follow
// starting or restarting, a call, Siri). Drawing a paused video records a frozen picture while
// the sound carries on, so resume it straight away and keep an eye on it.
cam.addEventListener('pause', () => { if (stream) { logTake('camera feed paused (resumed it)', true); cam.play().catch(() => {}); } });
let lastFrameTime = -1, stalledSince = 0, stallLogged = false, noPicture = false;
function watchCamera() {
  const now = performance.now();
  if (cam.paused) cam.play().catch(() => {});
  if (cam.currentTime !== lastFrameTime) {
    if (stallLogged) logTake('camera picture moving again');
    lastFrameTime = cam.currentTime; stalledSince = now; stallLogged = false; return;
  }
  if (state.recording && now - stalledSince > 1500 && !stallLogged) {
    stallLogged = true;
    logTake('camera picture stopped moving', true);
    if (!$('camnote').textContent) camNote('The camera picture stopped moving. If it doesn\'t come back, stop and record again.');
  }
}

// What happened to the picture during a take. If anything went wrong, the take screen says
// when and why, so a frozen video is never a mystery.
let takeLog = [], takeTrouble = false;
function logTake(what, trouble = false) {
  if (!state.recording) return;
  takeLog.push(`${formatClock((Date.now() - takeStart) / 1000)} ${what}`);
  if (trouble) takeTrouble = true;
}

function draw() {
  if (stream) watchCamera();
  const vw = cam.videoWidth, vh = cam.videoHeight;
  if (!vw || cam.readyState < 2) {
    if (!noPicture) { noPicture = true; logTake('camera has no picture', true); }
    return;
  }
  if (noPicture) { noPicture = false; logTake('camera picture back'); }
  const c = cropRect(vw, vh, fmt().ratio);
  if (!state.recording) {   // never resize the canvas mid-recording
    const o = outputSize(qual().short, fmt().ratio, c.sw, c.sh);
    if (view.width !== o.width || view.height !== o.height) { view.width = o.width; view.height = o.height; }
  }
  ctx.drawImage(cam, c.sx, c.sy, c.sw, c.sh, 0, 0, view.width, view.height);
}

const camNote = msg => { $('camnote').textContent = msg; };
const SUPERSEDED = new Error('superseded');   // the camera was closed or reopened while this request was pending

// Opens the camera at the current quality. A request that finishes after the camera was
// closed or reopened is stopped at once, so nothing is left running.
async function startCamera() {
  const gen = ++camGen;
  stream?.getTracks().forEach(t => t.stop());
  stream = null;
  const short = qual().short;
  const s = await navigator.mediaDevices.getUserMedia({
    video: { facingMode: 'user', width: { ideal: Math.round(short * 16 / 9) }, height: { ideal: short }, frameRate: { ideal: state.fps } },
    audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: true },
  });
  if (gen !== camGen) { s.getTracks().forEach(t => t.stop()); throw SUPERSEDED; }
  stream = s;
  const camTrack = stream.getVideoTracks()[0];
  camTrack?.addEventListener('ended', () => {
    if (stream !== s) return;
    logTake('camera stopped', true);
    camNote('The camera stopped (another app may be using it). Close the camera and open it again.');
  });
  camTrack?.addEventListener('mute', () => { if (stream === s) logTake('iPhone paused the camera', true); });
  camTrack?.addEventListener('unmute', () => { if (stream === s) logTake('camera back'); });
  cam.srcObject = stream;
  await cam.play().catch(() => {});
  caps = stream.getVideoTracks()[0]?.getCapabilities?.() || {};
  const ok = supportedQualities(caps);
  if (!ok.includes(state.quality)) state.quality = ok[ok.length - 1];
  if (!supportsFps(caps, state.fps)) state.fps = 30;
  renderControls();
}

function qualityOptions() {
  const fpsList = supportsFps(caps, 60) ? [30, 60] : [30];
  return supportedQualities(caps).flatMap(q => fpsList.map(fps => ({ q, fps })));
}

function shapeFor(r) {
  const h = r < 1 ? 22 : r === 1 ? 18 : 22 / r, w = r < 1 ? 22 * r : r === 1 ? 18 : 22;
  return `<span class="shape" style="width:${Math.round(w)}px;height:${Math.round(h)}px"></span>`;
}

function renderControls() {
  const box = $('formats');
  if (!box.children.length) {
    for (const f of FORMATS) {
      const b = document.createElement('button');
      b.dataset.id = f.id;
      b.setAttribute('aria-label', `${ratioText(f)} ${f.label}`);
      b.innerHTML = `${shapeFor(f.ratio)}<span class="t"><b>${ratioText(f)}</b><small></small></span>`;
      b.querySelector('small').textContent = f.label;
      b.onclick = () => {
        if (state.recording) return;
        state.format = f.id; store.set('tp-format', f.id); renderControls();
        b.scrollIntoView({ inline: 'center', behavior: 'smooth', block: 'nearest' });
      };
      box.append(b);
    }
  }
  for (const b of box.children) {
    b.setAttribute('aria-pressed', b.dataset.id === state.format);
    b.disabled = state.recording;
  }
  $('quality').textContent = `${state.quality === '4k' ? '4K' : state.quality} ${state.fps}fps`;
  $('quality').disabled = state.recording || qualityOptions().length < 2;
  $('stage').classList.toggle('recording', state.recording);
  store.set('tp-quality', state.quality); store.set('tp-fps', state.fps);
}

$('quality').onclick = async () => {
  if (state.recording) return;
  const opts = qualityOptions();
  const i = opts.findIndex(o => o.q === state.quality && o.fps === state.fps);
  const next = opts[(i + 1) % opts.length];
  const prev = { q: state.quality, fps: state.fps, label: $('quality').textContent };
  state.quality = next.q; state.fps = next.fps;
  renderControls();
  $('quality').disabled = true;
  camNote('');
  try { await startCamera(); }
  catch (e) {
    if (e === SUPERSEDED) return;
    state.quality = prev.q; state.fps = prev.fps;
    renderControls();
    try {
      await startCamera();
      camNote(`Couldn't switch quality (${e.message || e.name}). Staying on ${prev.label}.`);
    } catch (e2) {
      camNote(`Couldn't switch quality and the camera stopped (${e2.message || e2.name}). Close the camera and open it again.`);
    }
  }
  renderControls();
};

// ---------- open / close ----------
export const hooks = { onOpen() {}, onClose() {}, onRecordStart() {}, onWordTap() {} };

const canRecord = () => typeof window.MediaRecorder === 'function' && typeof HTMLCanvasElement.prototype.captureStream === 'function';

function show(screen) {
  $('setup').style.display = screen === 'setup' ? 'flex' : 'none';
  $('stage').style.display = screen === 'stage' ? 'block' : 'none';
  $('done').style.display = screen === 'done' ? 'flex' : 'none';
}

async function keepAwake() {
  try {
    const l = await navigator.wakeLock?.request('screen');
    if (stream) { lock?.release?.(); lock = l; } else l?.release?.();   // closed while waiting
  } catch {}
}
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'hidden') {
    // Phones pause the camera in the background; finish the take rather than record a frozen picture.
    if (state.recording && !stopping) { logTake('app went to the background', true); if (countTimer) cancelTake(); else stopTake(); }
    return;
  }
  if (stream) { keepAwake(); cam.play().catch(() => {}); }   // the browser drops the lock when you switch apps
});

async function openCam() {
  if (opening) return;
  if (!stream && applyUpdate(true)) return;   // a newer version is out: load it first
  $('err').textContent = '';
  if (!script.value.trim()) { $('err').textContent = 'Paste your script first.'; show('setup'); return; }
  if (!canRecord()) { $('err').textContent = "This browser can't record video. Open the link in Safari or Chrome."; show('setup'); return; }
  const fromTake = $('done').style.display === 'flex';
  $('doneerr').textContent = '';
  opening = true;
  try { await startCamera(); }
  catch (e) {
    if (e === SUPERSEDED) return;
    const msg = `Couldn't open the camera and microphone (${e.message || e.name}). Allow both for this site in your browser settings, then try again.`;
    if (fromTake) { $('doneerr').textContent = msg; return; }   // keep the last take so it can still be saved
    $('err').textContent = msg;
    show('setup');
    return;
  } finally { opening = false; }
  releaseTake();
  loadMediabunny().catch(() => {});
  camNote('');
  const tokens = renderText();
  scrolling = false; setPaused(false); showSettings(); targetY = null;
  show('stage');
  y = startY();   // measure once the stage is visible
  drawing = true;
  place(); $('clock').textContent = '0:00';
  $('formats').querySelector('[aria-pressed="true"]')?.scrollIntoView({ inline: 'nearest', block: 'nearest' });
  keepAwake();
  hooks.onOpen(tokens);
}

function stopCountdown() {
  if (countTimer) { clearInterval(countTimer.id); countTimer.done(false); countTimer = null; }
  $('count').style.display = 'none';
}

function closeCam() {
  camGen++;
  stopping = false; endTake = null; clearTimeout(stopTimer);
  stopCountdown();
  clearInterval(tick); scrolling = false; drawing = false; setPaused(false);
  if (recorder && recorder.state !== 'inactive') { recorder.onstop = null; try { recorder.stop(); } catch {} }
  releaseCapture();
  stream?.getTracks().forEach(t => t.stop()); stream = null;
  lock?.release?.(); lock = null;
  state.recording = false;
  $('rec').classList.remove('on'); $('timer').classList.remove('on');
  $('rec').setAttribute('aria-label', 'Record');
  renderControls();
  hooks.onClose();
}

$('go').onclick = openCam;
$('close').onclick = () => { if (state.recording) return; closeCam(); show('setup'); };

function setSpeed(v) { state.speed = Math.min(100, Math.max(0, Math.round(v))); showSettings(); }
$('speed').oninput = () => setSpeed(+$('speed').value);
$('slower').onclick = () => setSpeed(state.speed - SPEED_STEP);
$('faster').onclick = () => setSpeed(state.speed + SPEED_STEP);

function resize(d) { setSize(state.size + d); }

// Changes the text size and keeps your place in the script.
function setSize(px) {
  px = Math.round(Math.min(MAX_SIZE, Math.max(MIN_SIZE, px)));
  if (px === state.size) return;
  const atStart = Math.abs(y - startY()) < 1;
  const before = $('text').offsetHeight || 1, ratio = y / before;
  state.size = px; showSettings();
  if (atStart) y = startY();
  else if (!state.manual && follower?.pos >= 0) { scrollToWord(follower.pos); y = targetY; }
  else y = ratio * $('text').offsetHeight;
  place();
}
$('smaller').onclick = () => resize(-2);
$('bigger').onclick = () => resize(2);

// Pinch the script to resize it, like zooming a photo.
let pinch = null;
const spread = t => Math.hypot(t[0].clientX - t[1].clientX, t[0].clientY - t[1].clientY);
$('prompt').addEventListener('touchstart', e => {
  if (e.touches.length === 2) { pinch = { d: spread(e.touches) || 1, size: state.size }; e.preventDefault(); }
}, { passive: false });
$('prompt').addEventListener('touchmove', e => {
  if (pinch && e.touches.length === 2) { setSize(pinch.size * spread(e.touches) / pinch.d); e.preventDefault(); }
}, { passive: false });
$('prompt').addEventListener('touchend', e => { if (e.touches.length < 2) pinch = null; });

// ---------- recording ----------
function countdown(n) {
  return new Promise(res => {
    const c = $('count'); c.style.display = 'flex'; c.textContent = n;
    const id = setInterval(() => {
      n--;
      if (n <= 0) { clearInterval(id); countTimer = null; c.style.display = 'none'; res(true); }
      else c.textContent = n;
    }, 1000);
    countTimer = { id, done: res };
  });
}

let stopping = false;

function releaseCapture() {
  capture?.getTracks().forEach(t => t.stop());
  capture = null;
}

// Stop always ends the take. The browser is asked to finish the recording and normally says
// "stopped" within a moment, with the last of the video. iPhone Safari sometimes never does
// (seen when voice follow and the recording fight over the microphone), which used to leave
// the Stop button dead and the take lost. So the wait is short, and a second tap skips it:
// the take is then made from what has arrived, which is everything but the last second or so.
const STOP_WAIT = 2500;   // ms
let endTake = null, stopTimer = null, stopAsked = 0;
function stopTake() {
  if (!endTake) return;
  if (stopping) { if (Date.now() - stopAsked > 500) endTake(true); return; }   // not a double tap: you mean it
  stopping = true; stopAsked = Date.now();
  $('rec').setAttribute('aria-label', 'Stopping');
  try {
    if (recorder.state === 'inactive') throw 0;
    recorder.stop();   // the take ends when the last data arrives
    stopTimer = setTimeout(() => endTake?.(true), STOP_WAIT);
  } catch { endTake(true); }
}

// A tap during the 3-2-1 calls the take off and stays on the camera.
function cancelTake() {
  const r = recorder;
  r.onstop = null; r.ondataavailable = null; r.onerror = null;
  endTake = null; clearTimeout(stopTimer);
  try { r.stop(); } catch {}
  stopCountdown();
  clearInterval(tick);
  releaseCapture();
  state.recording = false; scrolling = false;
  $('rec').classList.remove('on'); $('timer').classList.remove('on');
  $('rec').setAttribute('aria-label', 'Record');
  $('clock').textContent = '0:00';
  y = startY(); place();
  renderControls();
}

$('rec').onclick = async () => {
  if (state.recording) { if (countTimer && !stopping) cancelTake(); else stopTake(); return; }
  if (stopping || countTimer || !stream) return;
  // H.264 MP4 first: it plays in Photos, QuickTime and every upload tool.
  const type = ['video/mp4;codecs=avc1.640028,mp4a.40.2', 'video/mp4;codecs=avc1.42E01E,mp4a.40.2', 'video/mp4;codecs=avc1,mp4a', 'video/mp4;codecs=avc1,opus', 'video/mp4', 'video/webm;codecs=vp9,opus', 'video/webm']
    .find(t => MediaRecorder.isTypeSupported(t)) || '';
  ext = type.includes('webm') ? 'webm' : 'mp4';
  const myChunks = chunks = [];
  draw();
  // Keep the canvas stream itself, not just its track, for the whole take: iPhone Safari stops
  // the capture once that stream is garbage-collected, which froze takes at about 10 seconds
  // while the sound kept recording.
  capture = view.captureStream(state.fps);
  const ct = capture.getVideoTracks()[0];
  ct.addEventListener('ended', () => logTake('the recording\'s picture ended', true));
  ct.addEventListener('mute', () => logTake('the recording\'s picture paused', true));
  ct.addEventListener('unmute', () => logTake('the recording\'s picture back'));
  const rs = new MediaStream([ct, ...stream.getAudioTracks()]);
  const mic = stream.getAudioTracks()[0];
  const quiet = 'Your microphone went quiet (another app or voice follow may have taken it). Check the sound before you post.';
  if (mic) {
    mic.onmute = () => { logTake('microphone went quiet', true); if (state.recording) camNote(quiet); };
    mic.onunmute = () => { if ($('camnote').textContent === quiet) camNote(''); };
    if (mic.muted || mic.readyState === 'ended') camNote(quiet);
  } else camNote('No microphone found, so this take will have no sound.');
  recorder = new MediaRecorder(rs, { mimeType: type || undefined, videoBitsPerSecond: qual().bitrate, audioBitsPerSecond: 192e3 });
  const me = recorder;
  let lastData = Date.now(), stalled = false;
  recorder.ondataavailable = e => { if (e.data.size) { myChunks.push(e.data); lastData = Date.now(); } };
  endTake = forced => {
    endTake = null; clearTimeout(stopTimer);
    me.onstop = me.ondataavailable = me.onerror = null;
    if (forced) logTake('the browser never confirmed the end of the recording, so the last second may be missing', true);
    finish(me, myChunks);
  };
  recorder.onstop = () => endTake?.(false);
  // An error is normally followed by "stopped"; if not, the take still ends.
  recorder.onerror = e => {
    logTake(`recorder error: ${e.error?.name || e.error?.message || 'unknown'}`, true);
    if (!stopping) { stopping = true; stopTimer = setTimeout(() => endTake?.(true), STOP_WAIT); }
  };
  takeLog = []; takeTrouble = false; stallLogged = false; noPicture = false;
  takeStart = Date.now();
  state.recording = true; renderControls();
  setPaused(false);
  y = startY(); targetY = null; place();
  hooks.onRecordStart();
  // MP4 is recorded in one-second pieces: iPhone Safari stops writing picture into a recording
  // kept in one piece after about 18 MB (about 10 seconds at 1080p) while the sound carries on.
  // finish() joins the pieces into one ordinary MP4 so Photos shows the right length.
  // Recording starts before the countdown so the start is never clipped.
  if (ext === 'mp4') recorder.start(1000); else recorder.start();
  $('rec').classList.add('on'); $('timer').classList.add('on');
  $('rec').setAttribute('aria-label', 'Stop recording');
  takeFormat = fmt();
  const lost = 'The recording has stopped saving. Tap stop, check the take, and record again.';
  tick = setInterval(() => {
    $('clock').textContent = formatClock((Date.now() - takeStart) / 1000);
    // In pieces, video arrives every second. Nothing for a while means the take isn't growing.
    if (ext === 'mp4' && !stalled && !stopping && Date.now() - lastData > 6000) { stalled = true; logTake('the recording stopped saving', true); camNote(lost); }
  }, 250);
  if (await countdown(3) && state.recording) scrolling = true;
};

// The video library is only needed after a take; fetch it while the camera is open.
let mediabunny = null;
const loadMediabunny = () => (mediabunny ??= import(MEDIABUNNY).catch(e => { mediabunny = null; throw e; }));

let finishGen = 0;
async function finish(rec, parts) {
  stopping = false;
  const secs = Math.max(1, Math.round((Date.now() - takeStart) / 1000));
  const q = `${state.quality === '4k' ? '4K' : state.quality}`;
  let take = new Blob(parts, { type: rec.mimeType || 'video/' + ext });
  chunks = [];
  // Whatever goes wrong while the camera closes, the take screen must still come up.
  try { closeCam(); } catch (e) { logTake(`trouble closing the camera: ${e.message || e.name}`, true); }
  try { releaseTake(); } catch {}
  const gen = finishGen;
  $('doneerr').textContent = '';
  $('takelog').textContent = takeTrouble ? `Trouble in this take: ${takeLog.join(' · ')}` : '';
  $('info').textContent = 'Finishing your video…';
  $('save').disabled = true;
  show('done');
  let empty = !take.size;
  if (!empty && ext === 'mp4') {
    // Recorded in pieces (see recorder.start below); join them into one ordinary MP4.
    try { take = await remuxToMp4(take, await loadMediabunny()); }
    catch (e) {
      // Still repair iPhone's nonsense frame length, so the pieces play and show the right length.
      try { take = await repairPieces(take); } catch {}
      if (e.empty) empty = true;
      else if (gen === finishGen) $('doneerr').textContent = `Couldn't join the video into one file (${e.message || e.name}). It should still play and save, but check it before you post.`;
    }
  }
  if (gen !== finishGen) return;   // you moved on (Record again, Edit script) while it finished
  if (empty) {
    // Never offer an empty file as if it were a take.
    $('info').textContent = 'Nothing was recorded';
    $('doneerr').textContent = 'The phone never handed over any video for this take. Record again. If it keeps happening, close other apps that use the camera or microphone, and switch voice follow off.';
    return;
  }
  blob = take;
  playUrl = URL.createObjectURL(blob);
  $('play').src = playUrl;
  const len = secs < 60 ? `${secs} second${secs === 1 ? '' : 's'}` : formatClock(secs);
  $('info').textContent = `${len}, ${ratioText(takeFormat)} for ${takeFormat.label}, ${q}`;
  $('save').disabled = false;
}

// ---------- follow my voice ----------
const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
// Steady scrolling is what everyone starts with; following your voice is a choice that is then
// remembered. (The key is new on purpose: the earlier 'tp-voice' setting no longer counts.)
let voiceOn = store.get('tp-follow', '0') === '1' && !!SR;
let follower = null, tracker = null, recog = null, listening = false, restartTimer, heardTimer, marked = -1, failures = 0;
const MAX_FAILURES = 4;
const TAP_HINT = 'Tap any word to jump to it.';

// Only touch the spans whose state changed since the last update.
function markWords(pos) {
  const from = Math.max(0, Math.min(pos, marked) - 1), to = Math.min(spans.length - 1, Math.max(pos, marked) + 1);
  if (pos < 0 || marked < 0) spans.forEach((w, i) => { w.classList.toggle('said', i < pos); w.classList.toggle('now', i === pos); });
  else for (let i = from; i <= to; i++) { spans[i].classList.toggle('said', i < pos); spans[i].classList.toggle('now', i === pos); }
  marked = pos;
}

function heard() {
  $('following').classList.add('heard');
  clearTimeout(heardTimer);
  heardTimer = setTimeout(() => $('following').classList.remove('heard'), 300);
}

function listen() {
  if (!SR || !voiceOn || !listening) return;
  clearTimeout(restartTimer);
  const r = recog = new SR();
  tracker?.reset();   // a new recognizer starts a new list of results
  r.continuous = true;
  r.interimResults = true;
  r.lang = navigator.language || 'en-US';
  let delay = 250;
  r.onresult = e => {
    if (recog !== r) return;   // late results from a recognizer we already replaced
    failures = 0;
    const before = follower.pos, pos = tracker.update(Array.from(e.results, res => res[0].transcript));
    if (pos !== before) { markWords(pos); scrollToWord(pos); }
    heard();
    $('voicenote').textContent = '';
  };
  r.onerror = e => {
    logTake(`voice follow error: ${e.error}`);
    if (e.error === 'not-allowed' || e.error === 'service-not-allowed') {
      $('voicenote').textContent = 'Microphone access for voice follow was blocked, so the speed slider is back.';
      setVoice(false);
    } else if (e.error === 'language-not-supported') {
      $('voicenote').textContent = `Voice follow doesn't support ${r.lang} in this browser, so the speed slider is back.`;
      setVoice(false);
    } else if (e.error === 'audio-capture' && state.recording) {
      // The phone won't share the microphone between listening and recording. The take matters
      // more: stop asking for it at once and carry on with steady scrolling.
      $('voicenote').textContent = "Voice follow couldn't share the microphone with the recording, so the speed slider is back.";
      setVoice(false);
    } else if (e.error === 'network' || e.error === 'audio-capture') {
      // Back off, and give up after a few tries in a row with nothing heard.
      delay = [1000, 2000, 5000][Math.min(failures, 2)];
      failures++;
      if (failures >= MAX_FAILURES) {
        $('voicenote').textContent = e.error === 'network'
          ? 'Voice follow needs an internet connection, so the speed slider is back.'
          : "Voice follow can't use the microphone (another app may have it), so the speed slider is back.";
        setVoice(false);
      } else $('voicenote').textContent = e.error === 'network' ? 'Voice follow needs an internet connection. Retrying…' : 'Waiting for the microphone…';
    }
  };
  r.onend = () => {
    if (recog !== r || !listening || !voiceOn) return;
    logTake('voice follow restarting');
    restartTimer = setTimeout(listen, delay);   // browsers stop listening after silence; keep going
  };
  logTake('voice follow listening');
  try { r.start(); } catch { failures++; if (failures < MAX_FAILURES) restartTimer = setTimeout(listen, 1000); else setVoice(false); }
}

function stopListening() {
  listening = false;
  clearTimeout(restartTimer);
  const r = recog; recog = null;
  try { r?.stop(); } catch {}
}

function setVoice(on) {
  voiceOn = on && !!SR;
  if (voiceOn) failures = 0;
  store.set('tp-follow', voiceOn ? '1' : '0');
  $('voice').setAttribute('aria-checked', voiceOn);
  setManual(!voiceOn);
  if (voiceOn) {
    if (!$('voicenote').textContent) $('voicenote').textContent = TAP_HINT;
    if (follower && follower.pos >= 0) { markWords(follower.pos); scrollToWord(follower.pos); }
    if (!listening && stream) { listening = true; listen(); }
  } else {
    stopListening();
    markWords(-1);
    if ($('voicenote').textContent === TAP_HINT) $('voicenote').textContent = '';
  }
}

$('voice').onclick = () => setVoice(!voiceOn);

if (!SR) {
  $('voice').disabled = true;
  $('voicenote').textContent = "Voice follow isn't supported in this browser. Try Chrome or Safari.";
}

hooks.onOpen = tokens => {
  follower = createFollower(tokens);
  tracker = createTranscriptTracker(follower);
  markWords(-1);
  setVoice(voiceOn);
};
hooks.onClose = () => stopListening();
hooks.onWordTap = i => {
  if (!follower) return;
  const pos = follower.jumpTo(i);
  if (pos < 0) return;
  markWords(pos); scrollToWord(pos);
  const w = spans[pos];
  w.classList.remove('tapped'); void w.offsetWidth; w.classList.add('tapped');   // a quick "got it" flash
  if ($('voicenote').textContent === TAP_HINT) $('voicenote').textContent = '';
};
hooks.onRecordStart = () => {
  follower?.reset(); markWords(-1);
  if (listening) { stopListening(); listening = true; listen(); }   // drop the rehearsal transcript
};

// ---------- take screen ----------
$('save').onclick = async () => {
  if (!blob) return;
  const name = 'prompty-' + new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-') + '.' + ext;
  const file = new File([blob], name, { type: blob.type });
  if (navigator.canShare?.({ files: [file] })) { try { await navigator.share({ files: [file] }); return; } catch (e) { if (e.name === 'AbortError') return; } }
  const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name; a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 60e3);
};

// Frees the last take's video (4K takes are large; phones kill tabs that hold several).
function releaseTake(dropBlob = true) {
  if (playUrl) { URL.revokeObjectURL(playUrl); playUrl = null; }
  $('play').removeAttribute('src'); $('play').load();
  if (dropBlob) { blob = null; finishGen++; }   // a take still being finished is dropped too
}
$('again').onclick = openCam;
$('edit').onclick = () => { releaseTake(); show('setup'); applyUpdate(); script.focus(); };

// ---------- updates ----------
// Phones keep a tab open for days, so an old copy of the app can linger after a fix ships.
// Check for a newer version on load and whenever the app comes back, and switch to it while
// nothing is at stake (no camera open, no unsaved take). The script is kept.
const BUILD = document.querySelector('meta[name="build"]')?.content || 'dev';
$('build').textContent = `Version ${BUILD.slice(0, 7)}`;
let newerBuild = null;
const session = {
  get(k) { try { return sessionStorage.getItem(k); } catch { return null; } },
  set(k, v) { try { sessionStorage.setItem(k, v); } catch {} },
};
async function checkForUpdate() {
  if (BUILD === 'dev') return;
  try {
    const html = await (await fetch(location.pathname, { cache: 'reload' })).text();
    const b = html.match(/<meta name="build" content="([^"]+)"/)?.[1];
    if (b && b !== BUILD && b !== 'dev') { newerBuild = b; applyUpdate(); }
  } catch {}
}
// Reloads into the newer version, once per version (a stale cache can't cause a reload loop).
function applyUpdate(force = false) {
  if (!newerBuild || session.get('tp-updated-to') === newerBuild) return false;
  if (!force && (stream || blob || opening)) return false;
  session.set('tp-updated-to', newerBuild);
  location.reload();
  return true;
}
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') checkForUpdate(); });
checkForUpdate();

addToHomeScreen({ button: $('install') });

showSettings();
updateSetup();
