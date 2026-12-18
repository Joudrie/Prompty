import { FORMATS, QUALITIES, cropRect, outputSize, supportedQualities, supportsFps } from './formats.js';
import { tokenize, createFollower, createTranscriptTracker } from './follow.js';

const $ = id => document.getElementById(id);
const store = {
  get: (k, d) => { try { return localStorage.getItem(k) ?? d; } catch { return d; } },
  set: (k, v) => { try { localStorage.setItem(k, v); } catch {} },
};

export const state = {
  recording: false,
  format: store.get('tp-format', 'vertical'),
  quality: store.get('tp-quality', '1080p'),
  fps: +store.get('tp-fps', 30),
  speed: +store.get('tp-speed', 30),   // slider 0–100
  size: +store.get('tp-size', 30),
  manual: true,
};

let stream, caps = {}, recorder, chunks = [], blob, ext = 'mp4', tick, lock, recTrack, playUrl, camGen = 0, opening = false;
let y = 0, targetY = null, scrolling = false, last = 0, drawing = false;
const view = $('view'), ctx = view.getContext('2d'), cam = $('cam');

// ---------- setup screen ----------
$('script').value = store.get('tp-script', '');
$('script').addEventListener('input', () => store.set('tp-script', $('script').value));

// ---------- prompter text ----------
const pxPerSec = () => 15 + state.speed / 100 * 185;

function renderText() {
  const text = $('text');
  text.textContent = '';
  // Keep the script's line breaks: split into words and whitespace, wrap words in spans.
  let i = 0;
  for (const part of $('script').value.trim().split(/(\s+)/)) {
    if (!part) continue;
    if (/^\s+$/.test(part)) { text.append(part); continue; }
    const s = document.createElement('span');
    s.className = 'w'; s.dataset.i = i++; s.textContent = part;
    text.append(s);
  }
  return tokenize($('script').value);
}

function showSettings() {
  $('text').style.fontSize = state.size + 'px';
  $('speed').value = state.speed;
  $('speed').style.setProperty('--p', state.speed + '%');
  store.set('tp-speed', state.speed); store.set('tp-size', state.size);
}

// Start position: first word centered on the reading line.
function startY() {
  const w = $('text').querySelector('.w');
  return w ? w.offsetTop + w.offsetHeight / 2 : 0;
}

function place() { $('text').style.transform = `translateY(${$('prompt').clientHeight * 0.45 - y}px)`; }

// Move the script so word i sits on the reading line (eased in the frame loop).
export function scrollToWord(i) {
  const w = $('text').querySelector(`.w[data-i="${i}"]`);
  if (w) targetY = w.offsetTop + w.offsetHeight / 2;
}

export function setManual(on) {
  state.manual = on;
  $('speedbox').hidden = !on;
  targetY = null;
}

function frame(now) {
  const dt = Math.min(0.1, (now - last) / 1000);
  last = now;
  if (state.manual && scrolling) { y += pxPerSec() * dt; place(); }
  else if (!state.manual && targetY !== null) {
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

function draw() {
  const vw = cam.videoWidth, vh = cam.videoHeight;
  if (!vw || cam.readyState < 2) return;
  const c = cropRect(vw, vh, fmt().ratio);
  if (!state.recording) {   // never resize the canvas mid-recording
    const o = outputSize(qual().short, fmt().ratio, c.sw, c.sh);
    if (view.width !== o.width || view.height !== o.height) { view.width = o.width; view.height = o.height; }
  }
  ctx.drawImage(cam, c.sx, c.sy, c.sw, c.sh, 0, 0, view.width, view.height);
}

const camNote = msg => { $('camnote').textContent = msg; };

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
  if (gen !== camGen) { s.getTracks().forEach(t => t.stop()); throw new DOMException('Superseded', 'AbortError'); }
  stream = s;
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

function renderControls() {
  const box = $('formats');
  if (!box.children.length) {
    for (const f of FORMATS) {
      const b = document.createElement('button');
      b.dataset.id = f.id;
      const r = f.ratio === 1 ? '1:1' : f.ratio === 4 / 5 ? '4:5' : f.ratio < 1 ? '9:16' : '16:9';
      b.innerHTML = `<b>${r}</b>`; b.append(f.label);
      b.onclick = () => { if (state.recording) return; state.format = f.id; store.set('tp-format', f.id); renderControls(); b.scrollIntoView({ inline: 'center', behavior: 'smooth', block: 'nearest' }); };
      box.append(b);
    }
  }
  for (const b of box.children) {
    b.setAttribute('aria-pressed', b.dataset.id === state.format);
    b.disabled = state.recording;
  }
  const label = QUALITIES.find(q => q.id === state.quality).id.replace('4k', '4K');
  $('quality').textContent = `${label} · ${state.fps}`;
  $('quality').disabled = state.recording || qualityOptions().length < 2;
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
    if (e.name === 'AbortError') return;
    state.quality = prev.q; state.fps = prev.fps;
    renderControls();
    try {
      await startCamera();
      camNote(`Could not switch quality (${e.message || e.name}). Staying on ${prev.label}.`);
    } catch (e2) {
      camNote(`Could not switch quality, and the camera stopped (${e2.message || e2.name}). Tap Close and open the camera again.`);
    }
  }
  renderControls();
};

// ---------- open / close ----------
export const hooks = { onOpen() {}, onClose() {}, onRecordStart() {} };

async function openCam() {
  if (opening) return;
  $('err').textContent = '';
  if (!$('script').value.trim()) { $('err').textContent = 'Paste your script first.'; return; }
  releaseTake();
  opening = true;
  try { await startCamera(); }
  catch (e) {
    if (e.name === 'AbortError') return;
    $('err').textContent = 'Could not open the camera and microphone: ' + (e.message || e.name) + '. Allow both for this site in your browser settings, then try again.';
    $('setup').style.display = 'flex'; $('done').style.display = 'none';
    return;
  } finally { opening = false; }
  camNote('');
  const tokens = renderText();
  scrolling = false; showSettings(); targetY = null;
  $('setup').style.display = 'none'; $('done').style.display = 'none'; $('stage').style.display = 'block';
  y = startY();   // measure once the stage is visible
  drawing = true;
  place(); $('timer').textContent = '0:00';
  try { lock = await navigator.wakeLock?.request('screen'); } catch {}
  hooks.onOpen(tokens);
}

function closeCam() {
  camGen++;
  clearInterval(tick); scrolling = false; drawing = false;
  if (recorder && recorder.state !== 'inactive') { recorder.onstop = null; recorder.stop(); }
  recTrack?.stop(); recTrack = null;
  stream?.getTracks().forEach(t => t.stop()); stream = null;
  lock?.release?.(); lock = null;
  state.recording = false;
  $('rec').classList.remove('on'); $('timer').classList.remove('on');
  hooks.onClose();
}

$('go').onclick = openCam;
$('close').onclick = () => { closeCam(); $('stage').style.display = 'none'; $('setup').style.display = 'flex'; };

$('speed').oninput = () => { state.speed = +$('speed').value; showSettings(); };
function resize(d) {
  const atStart = Math.abs(y - startY()) < 1;
  state.size = Math.min(64, Math.max(18, state.size + d)); showSettings();
  if (atStart) y = startY();
  place();
}
$('smaller').onclick = () => resize(-2);
$('bigger').onclick = () => resize(2);

// ---------- recording ----------
function countdown(n) {
  return new Promise(res => {
    const c = $('count'); c.style.display = 'flex'; c.textContent = n;
    const id = setInterval(() => { n--; if (n <= 0) { clearInterval(id); c.style.display = 'none'; res(); } else c.textContent = n; }, 1000);
  });
}

$('rec').onclick = async () => {
  if (recorder && recorder.state === 'recording') { recorder.stop(); return; }
  if ($('count').style.display === 'flex' || !stream) return;
  const type = ['video/mp4;codecs=avc1,mp4a', 'video/mp4', 'video/webm;codecs=vp9,opus', 'video/webm'].find(t => MediaRecorder.isTypeSupported(t)) || '';
  ext = type.includes('webm') ? 'webm' : 'mp4';
  chunks = [];
  draw();
  recTrack = view.captureStream(state.fps).getVideoTracks()[0];
  const rs = new MediaStream([recTrack, ...stream.getAudioTracks()]);
  const mic = stream.getAudioTracks()[0];
  if (mic) mic.onmute = () => { if (state.recording) camNote('Your microphone went quiet during this take (another app or voice follow may have taken it). Check the sound before you post.'); };
  recorder = new MediaRecorder(rs, { mimeType: type || undefined, videoBitsPerSecond: state.quality === '4k' ? 20e6 : 8e6, audioBitsPerSecond: 192e3 });
  recorder.ondataavailable = e => e.data.size && chunks.push(e.data);
  recorder.onstop = finish;
  state.recording = true; renderControls();
  y = startY(); targetY = null; place();
  hooks.onRecordStart();
  recorder.start(1000);              // record through the countdown so the start is never clipped
  $('rec').classList.add('on'); $('timer').classList.add('on');
  const t0 = Date.now();
  tick = setInterval(() => { const s = Math.floor((Date.now() - t0) / 1000); $('timer').textContent = Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0'); }, 500);
  await countdown(3);
  if (state.recording) scrolling = true;
};

function finish() {
  const size = `${view.width}x${view.height}`;
  blob = new Blob(chunks, { type: recorder.mimeType || 'video/' + ext });
  chunks = [];
  closeCam();
  renderControls();
  releaseTake(false);
  playUrl = URL.createObjectURL(blob);
  $('play').src = playUrl;
  $('info').textContent = `${size} · ${(blob.size / 1e6).toFixed(1)} MB · .${ext}`;
  $('stage').style.display = 'none'; $('done').style.display = 'flex';
}

// ---------- follow my voice ----------
const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
let voiceOn = store.get('tp-voice', '0') === '1' && !!SR;
let follower = null, tracker = null, recog = null, listening = false, restartTimer;

function markWords(pos) {
  for (const w of $('text').querySelectorAll('.w')) {
    const i = +w.dataset.i;
    w.classList.toggle('said', i < pos);
    w.classList.toggle('now', i === pos);
  }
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
    const before = follower.pos, pos = tracker.update(Array.from(e.results, res => res[0].transcript));
    if (pos !== before) { markWords(pos); scrollToWord(pos); }
    $('voicenote').textContent = '';
  };
  r.onerror = e => {
    if (e.error === 'not-allowed' || e.error === 'service-not-allowed') {
      $('voicenote').textContent = 'Microphone access for voice follow was blocked, so the speed slider is back.';
      setVoice(false);
    } else if (e.error === 'network') {
      $('voicenote').textContent = 'Voice follow needs an internet connection. Retrying…';
      delay = 2000;
    }
  };
  r.onend = () => {
    if (recog !== r || !listening || !voiceOn) return;
    restartTimer = setTimeout(listen, delay);   // browsers stop listening after silence; keep going
  };
  try { r.start(); } catch { restartTimer = setTimeout(listen, 1000); }
}

function stopListening() {
  listening = false;
  clearTimeout(restartTimer);
  const r = recog; recog = null;
  try { r?.stop(); } catch {}
}

function setVoice(on) {
  voiceOn = on && !!SR;
  store.set('tp-voice', voiceOn ? '1' : '0');
  $('voice').setAttribute('aria-checked', voiceOn);
  setManual(!voiceOn);
  if (voiceOn) {
    if (follower && follower.pos >= 0) { markWords(follower.pos); scrollToWord(follower.pos); }
    if (!listening && stream) { listening = true; listen(); }
  } else {
    stopListening();
    markWords(-1);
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
hooks.onRecordStart = () => {
  follower?.reset(); markWords(-1);
  if (listening) { stopListening(); listening = true; listen(); }   // drop the rehearsal transcript
};

$('save').onclick = async () => {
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
  if (dropBlob) blob = null;
}
$('again').onclick = openCam;

showSettings();
