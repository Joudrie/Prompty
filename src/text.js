// Small text helpers for the script screen and timers. Pure functions, no DOM.
import { tokenize } from './follow.js';

const WPM = 150;   // a natural speaking pace

export function scriptStats(script) {
  const words = tokenize(script).filter(t => t.norm).length;
  if (!words) return { words: 0, label: '' };
  const sec = words / WPM * 60;
  const time = sec < 10 ? 'a few seconds'
    : sec < 55 ? `about ${Math.round(sec / 5) * 5} seconds`
    : `about ${Math.round(sec / 60)} minute${Math.round(sec / 60) === 1 ? '' : 's'}`;
  return { words, label: `${words} word${words === 1 ? '' : 's'}, ${time}` };
}

export function formatClock(seconds) {
  const s = Math.floor(seconds);
  return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0');
}
