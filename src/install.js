// "Add to Home Screen" helper. One file, no dependencies: copy it into any web app.
//
//   import { addToHomeScreen } from './install.js';
//   addToHomeScreen({ button: document.getElementById('install') });
//
// The button is hidden when the app is already on the Home Screen or the device can't add it.
// On Android (Chrome, Edge, Samsung) a tap opens the browser's own Install prompt. iPhones have
// no such prompt, so a tap shows the exact steps for that person's browser and iOS version.
// Options: name (defaults to the page's app title), accent (button colour), icon (image URL).
//
// Apple moves these buttons between iOS versions. The steps live in stepsFor() below; when a
// new iOS changes them, that is the one place to update.

const IN_APP = /Instagram|FBAN|FBAV|FB_IAB|TikTok|musical_ly|Bytedance|trill|Snapchat|Line\/|Twitter|LinkedInApp|Pinterest|GSA\/|; wv\)/i;

// Works out which phone and browser this is from the browser's own description of itself.
export function detect({ ua = '', standalone = false, touchPoints = 0, platform = '' } = {}) {
  const ios = /iPhone|iPad|iPod/.test(ua) || (platform === 'MacIntel' && touchPoints > 1);
  const android = /Android/.test(ua);
  let browser = 'other';
  if (ios) {
    if (IN_APP.test(ua) || !/Safari\//.test(ua)) browser = 'inapp';   // Instagram, TikTok and the like
    else if (/CriOS/.test(ua)) browser = 'chrome';
    else if (/FxiOS/.test(ua)) browser = 'firefox';
    else if (/EdgiOS/.test(ua)) browser = 'edge';
    else browser = 'safari';
  } else if (android) {
    if (IN_APP.test(ua)) browser = 'inapp';
    else if (/SamsungBrowser/.test(ua)) browser = 'samsung';
    else if (/Firefox/.test(ua)) browser = 'firefox';
    else if (/Chrome/.test(ua)) browser = 'chrome';
  }
  const version = +(ua.match(/Version\/(\d+)/)?.[1] || 0);   // Safari's version follows iOS (27 = iOS 27)
  return { installed: !!standalone, os: ios ? 'ios' : android ? 'android' : 'other', browser, version };
}

// The steps to show. Each step is { icon, text }; **double stars** mark a button's name.
export function stepsFor(env) {
  const add = { icon: 'check', text: 'Tap **Add**.' };
  if (env.os === 'ios' && env.browser === 'inapp') {
    return {
      title: 'First, open this in Safari',
      steps: [
        { icon: 'dots', text: 'Tap the **•••** or share button at the top of this screen.' },
        { icon: 'compass', text: 'Choose **Open in Safari** (or **Open in external browser**).' },
        { icon: 'plus', text: 'In Safari, tap **Add to Home Screen** on this page again.' },
      ],
      tip: 'Apps like Instagram and TikTok open links in their own mini browser, which can\'t add to the Home Screen.',
      copy: true,
    };
  }
  if (env.os === 'ios' && env.browser !== 'safari') {
    return {
      steps: [
        { icon: 'share', text: 'Tap the **Share** button by the address (a square with an arrow).' },
        { icon: 'plus', text: 'Tap **Add to Home Screen**. If you don\'t see it, tap **View More** first.' },
        add,
      ],
      tip: 'If it isn\'t there, open this page in Safari and add it from there.',
      copy: true,
    };
  }
  if (env.os === 'ios') {
    if (env.version && env.version < 26) {   // iOS 18 and earlier
      return {
        steps: [
          { icon: 'share', text: 'Tap the **Share** button in the bar at the bottom (a square with an arrow).' },
          { icon: 'plus', text: 'Scroll down and tap **Add to Home Screen**.' },
          add,
        ],
        tip: 'Can\'t see the bar? Tap the address at the bottom of the screen first.',
      };
    }
    const first = env.version === 26
      ? { icon: 'dots', text: 'Tap the **•••** button at the right of the address bar.' }
      : { icon: 'lines', text: 'Tap the **three lines** at the left of the address bar.' };   // iOS 27 and later
    return {
      steps: [
        first,
        { icon: 'share', text: 'Tap **Share**, near the top of the menu.' },
        { icon: 'more', text: 'Tap **View More**, the round button with a down arrow.' },
        { icon: 'plus', text: 'Tap **Add to Home Screen**.' },
        add,
      ],
      tip: 'Can\'t see the bar? Tap the address at the bottom of the screen first. If your bar has a Share button (a square with an arrow), tap that and skip to step 3.',
    };
  }
  if (env.os === 'android' && env.browser === 'inapp') {
    return {
      title: 'First, open this in Chrome',
      steps: [
        { icon: 'kebab', text: 'Tap the **⋮** button at the top of this screen.' },
        { icon: 'compass', text: 'Choose **Open in Chrome** (or **Open in browser**).' },
        { icon: 'plus', text: 'In Chrome, tap **Add to Home Screen** on this page again.' },
      ],
      copy: true,
    };
  }
  if (env.browser === 'samsung') {
    return {
      steps: [
        { icon: 'lines', text: 'Tap the **menu** button (three lines) at the bottom right.' },
        { icon: 'plus', text: 'Tap **Add page to**, then **Home screen**.' },
        add,
      ],
    };
  }
  return {
    steps: [
      { icon: 'kebab', text: 'Tap the **⋮** button by the address bar.' },
      { icon: 'plus', text: 'Tap **Install and create shortcut** (or **Add to Home screen**).' },
      { icon: 'check', text: 'Tap **Install**.' },
    ],
  };
}

const ICONS = {
  lines: '<path d="M5 7h14M5 12h14M5 17h8"/>',
  dots: '<circle cx="6" cy="12" r="1.4" fill="currentColor"/><circle cx="12" cy="12" r="1.4" fill="currentColor"/><circle cx="18" cy="12" r="1.4" fill="currentColor"/>',
  kebab: '<circle cx="12" cy="6" r="1.4" fill="currentColor"/><circle cx="12" cy="12" r="1.4" fill="currentColor"/><circle cx="12" cy="18" r="1.4" fill="currentColor"/>',
  share: '<path d="M12 15V4M8 7.5 12 3.5l4 4M7 11H6a1.5 1.5 0 0 0-1.5 1.5v6A1.5 1.5 0 0 0 6 20h12a1.5 1.5 0 0 0 1.5-1.5v-6A1.5 1.5 0 0 0 18 11h-1"/>',
  more: '<circle cx="12" cy="12" r="8.5"/><path d="m8.5 10.5 3.5 3.5 3.5-3.5"/>',
  plus: '<rect x="4" y="4" width="16" height="16" rx="4"/><path d="M12 8.5v7M8.5 12h7"/>',
  check: '<path d="m5.5 12.5 4.5 4.5 8.5-10"/>',
  compass: '<circle cx="12" cy="12" r="8.5"/><path d="m15.5 8.5-2 5-5 2 2-5z"/>',
};
const svg = name => `<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICONS[name]}</svg>`;

const CSS = `
.a2hs-back{position:fixed;inset:0;z-index:2147483000;display:flex;align-items:flex-end;justify-content:center;background:rgba(0,0,0,.55);-webkit-backdrop-filter:blur(6px);backdrop-filter:blur(6px);animation:a2hs-fade .18s ease-out}
.a2hs-sheet{box-sizing:border-box;width:100%;max-width:480px;max-height:92%;overflow:auto;margin:0;padding:20px 20px calc(env(safe-area-inset-bottom) + 18px);border-radius:24px 24px 0 0;background:#1c1c1e;color:#f5f5f7;font:16px/1.4 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,system-ui,sans-serif;animation:a2hs-up .22s ease-out}
.a2hs-head{display:flex;align-items:center;gap:12px;margin-bottom:14px}
.a2hs-head img{width:52px;height:52px;border-radius:12px;flex:none}
.a2hs-head h2{margin:0;font-size:19px;line-height:1.2;font-weight:700}
.a2hs-head p{margin:2px 0 0;font-size:13px;color:#98989f}
.a2hs-steps{list-style:none;margin:0;padding:0;display:flex;flex-direction:column;gap:8px}
.a2hs-steps li{display:flex;align-items:center;gap:12px;padding:10px 12px;border-radius:14px;background:#2c2c2e;font-size:15px}
.a2hs-n{flex:none;width:20px;text-align:center;font-weight:700;font-size:13px;color:#98989f;font-variant-numeric:tabular-nums}
.a2hs-ico{flex:none;display:flex;align-items:center;justify-content:center;width:38px;height:38px;border-radius:10px;background:#3a3a3c;color:var(--a2hs-accent)}
.a2hs-steps b{font-weight:650;color:#fff}
.a2hs-tip{margin:12px 2px 0;font-size:13px;color:#98989f}
.a2hs-row{display:flex;gap:10px;margin-top:16px}
.a2hs-row button{flex:1;height:50px;border:0;border-radius:14px;font:inherit;font-weight:600;cursor:pointer;background:#2c2c2e;color:#f5f5f7}
.a2hs-row .a2hs-done{background:var(--a2hs-accent);color:#000}
.a2hs-row button:active{filter:brightness(.88)}
@keyframes a2hs-fade{from{opacity:0}}
@keyframes a2hs-up{from{transform:translateY(24px);opacity:0}}
@media (prefers-reduced-motion:reduce){.a2hs-back,.a2hs-sheet{animation:none}}
`;

// Fills an element with text, turning **name** into bold. No HTML from the text is ever run.
function rich(el, text) {
  text.split('**').forEach((part, i) => {
    if (!part) return;
    if (i % 2) { const b = document.createElement('b'); b.textContent = part; el.append(b); }
    else el.append(part);
  });
}

function showSheet({ name, accent, icon, guide }) {
  if (!document.getElementById('a2hs-css')) {
    const s = document.createElement('style'); s.id = 'a2hs-css'; s.textContent = CSS; document.head.append(s);
  }
  const back = document.createElement('div');
  back.className = 'a2hs-back';
  back.style.setProperty('--a2hs-accent', accent);
  const sheet = document.createElement('div');
  sheet.className = 'a2hs-sheet';
  sheet.setAttribute('role', 'dialog'); sheet.setAttribute('aria-modal', 'true'); sheet.setAttribute('aria-labelledby', 'a2hs-title');

  const head = document.createElement('div'); head.className = 'a2hs-head';
  if (icon) { const img = document.createElement('img'); img.src = icon; img.alt = ''; head.append(img); }
  const words = document.createElement('div');
  const h = document.createElement('h2'); h.id = 'a2hs-title'; h.textContent = guide.title || `Add ${name} to your Home Screen`;
  const sub = document.createElement('p'); sub.textContent = guide.title ? `Then you can add ${name} to your Home Screen.` : 'It opens full screen, like an app. Takes ten seconds.';
  words.append(h, sub); head.append(words);

  const list = document.createElement('ol'); list.className = 'a2hs-steps';
  guide.steps.forEach((step, i) => {
    const li = document.createElement('li');
    const n = document.createElement('span'); n.className = 'a2hs-n'; n.textContent = i + 1;
    const ico = document.createElement('span'); ico.className = 'a2hs-ico'; ico.innerHTML = svg(step.icon);
    const t = document.createElement('span'); rich(t, step.text);
    li.append(n, ico, t); list.append(li);
  });
  sheet.append(head, list);
  if (guide.tip) { const tip = document.createElement('p'); tip.className = 'a2hs-tip'; tip.textContent = guide.tip; sheet.append(tip); }

  const row = document.createElement('div'); row.className = 'a2hs-row';
  if (guide.copy) {
    const copy = document.createElement('button'); copy.type = 'button'; copy.textContent = 'Copy link';
    copy.onclick = async () => {
      try { await navigator.clipboard.writeText(location.href); copy.textContent = 'Link copied'; }
      catch { copy.textContent = location.href.replace(/^https?:\/\//, ''); }
    };
    row.append(copy);
  }
  const done = document.createElement('button'); done.type = 'button'; done.className = 'a2hs-done'; done.textContent = 'Got it';
  row.append(done); sheet.append(row); back.append(sheet);

  const before = document.activeElement;
  const close = () => { back.remove(); document.removeEventListener('keydown', onKey); before?.focus?.(); };
  const onKey = e => { if (e.key === 'Escape') close(); };
  done.onclick = close;
  back.onclick = e => { if (e.target === back) close(); };
  document.addEventListener('keydown', onKey);
  document.body.append(back);
  done.focus();
  return close;
}

// Wires up a button. Returns what it detected, mostly for tests.
export function addToHomeScreen({ button, name, accent = '#ffd60a', icon } = {}) {
  const env = detect({
    ua: navigator.userAgent, platform: navigator.platform, touchPoints: navigator.maxTouchPoints,
    standalone: navigator.standalone === true || matchMedia('(display-mode: standalone)').matches,
  });
  name ||= document.querySelector('meta[name="apple-mobile-web-app-title"]')?.content || document.title;
  icon ||= document.querySelector('link[rel="apple-touch-icon"]')?.href;
  let prompt = null;   // Android and desktop Chrome hand us their own Install prompt
  const refresh = () => { if (button) button.hidden = env.installed || (env.os === 'other' && !prompt); };
  addEventListener('beforeinstallprompt', e => { e.preventDefault(); prompt = e; refresh(); });
  addEventListener('appinstalled', () => { env.installed = true; prompt = null; refresh(); });
  refresh();
  if (button) button.onclick = async () => {
    if (prompt) {
      const p = prompt; prompt = null;
      try { p.prompt(); await p.userChoice; } catch {}
      refresh();
      return;
    }
    showSheet({ name, accent, icon, guide: stepsFor(env) });
  };
  return env;
}
