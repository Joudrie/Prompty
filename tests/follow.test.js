import { test } from 'node:test';
import assert from 'node:assert/strict';
import { normalize, tokenize, createFollower } from '../src/follow.js';

const follow = script => createFollower(tokenize(script));

test('normalize lowercases and strips punctuation and apostrophes', () => {
  assert.equal(normalize("Don't,"), 'dont');
  assert.equal(normalize('BELIEVING!'), 'believing');
  assert.equal(normalize('—'), '');
});

test('tokenize keeps every whitespace-separated piece', () => {
  const t = tokenize('Hi — there\nfriend');
  assert.deepEqual(t.map(x => x.text), ['Hi', '—', 'there', 'friend']);
  assert.deepEqual(t.map(x => x.norm), ['hi', '', 'there', 'friend']);
});

test('follows in-order reading', () => {
  const f = follow('Hello there my friends');
  assert.equal(f.pos, -1);
  assert.equal(f.feed('hello'), 0);
  assert.equal(f.feed('hello there my'), 2);
  assert.equal(f.feed('hello there my friends'), 3);
});

test('ignores case and punctuation', () => {
  assert.equal(follow("Don't stop, BELIEVING!").feed('dont stop believing'), 2);
});

test('skips over a skipped word', () => {
  const f = follow('hello big bad world');
  assert.equal(f.feed('hello'), 0);
  assert.equal(f.feed('hello big world'), 3);
});

test('stays put on ad-libbed words', () => {
  const f = follow('we ship today');
  assert.equal(f.feed('we'), 0);
  assert.equal(f.feed('we um basically'), 0);
});

test('never moves backwards on a repeated phrase', () => {
  const f = follow('go team go team win now');
  assert.equal(f.feed('go team go team'), 3);
  assert.equal(f.feed('go'), 3);
});

test('does not jump beyond the lookahead window', () => {
  const words = Array.from({ length: 30 }, (_, i) => 'w' + i);
  words[25] = 'target';
  const f = follow(words.join(' '));
  assert.equal(f.feed('w0'), 0);
  assert.equal(f.feed('target'), 0);
});

test('a short common word alone does not jump ahead', () => {
  const f = follow('a cat sat on the mat and the dog ran');
  assert.equal(f.feed('a cat'), 1);
  assert.equal(f.feed('um'), 1);
  assert.equal(f.feed('the'), 1);
  assert.equal(f.feed('sat on the'), 4);
});

test('punctuation-only tokens are stepped over', () => {
  const f = follow('wait — what');
  assert.equal(f.feed('wait what'), 2);
});

test('reset goes back to the start', () => {
  const f = follow('one two three');
  f.feed('one two');
  f.reset();
  assert.equal(f.pos, -1);
  assert.equal(f.feed('one'), 0);
});

import { createTranscriptTracker } from '../src/follow.js';

const PARA = 'So the thing about the camera is that the light matters more than the lens and the sound matters more than the light so start with the sound and then fix the light before you ever buy a new lens';

test('tracker follows a growing interim transcript word by word', () => {
  const f = follow(PARA), t = createTranscriptTracker(f);
  const words = PARA.split(' ');
  for (let n = 1; n <= words.length; n++) {
    assert.equal(t.update([words.slice(0, n).join(' ')]), n - 1, `after ${n} words`);
  }
});

test('tracker ignores the same interim transcript sent twice', () => {
  const t = createTranscriptTracker(follow('go team go team win now'));
  assert.equal(t.update(['go team']), 1);
  assert.equal(t.update(['go team']), 1);
});

test('tracker reads every result in the session, not just the last', () => {
  const t = createTranscriptTracker(follow('one two three four five six'));
  assert.equal(t.update(['one two three', 'four']), 3);
  assert.equal(t.update(['one two three', 'four five']), 4);
});

test('tracker feeds a revised word once it changes', () => {
  const t = createTranscriptTracker(follow('show the camera now'));
  assert.equal(t.update(['show the cam']), 1);
  assert.equal(t.update(['show the camera']), 2);
});

test('tracker reset forgets what was already fed', () => {
  const f = follow('alpha bravo charlie'), t = createTranscriptTracker(f);
  t.update(['alpha bravo']);
  f.reset(); t.reset();
  assert.equal(t.update(['alpha']), 0);
});

test('follower keeps the previous word across separate feeds', () => {
  const f = follow('hello big bad world');
  f.feed('hello'); f.feed('big');
  assert.equal(f.feed('world'), 3);
});

test('re-syncs when four spoken words in a row match far ahead', () => {
  const words = Array.from({ length: 46 }, (_, i) => 'w' + i);   // short, so no two are near-matches
  const f = follow(words.join(' '));
  for (let i = 0; i <= 4; i++) f.feed(words[i]);
  assert.equal(f.pos, 4);
  f.feed('w20'); f.feed('w21'); f.feed('w22');
  assert.equal(f.pos, 4);
  f.feed('w23');
  assert.equal(f.pos, 23);
  f.feed('w24');
  assert.equal(f.pos, 24);
});

test('re-sync does not leap more than 60 words on an ad-libbed phrase', () => {
  const ws = Array.from({ length: 91 }, (_, i) => 'w' + i);
  ws.splice(84, 3, 'you', 'know', 'what');
  const f = follow(ws.join(' '));
  f.feed('w0 w1 w2');
  assert.equal(f.feed('welcome back everyone you know what'), 2);
});

test('accented words match however the text was encoded', () => {
  const decomposed = 'Le café est fermé'.normalize('NFD');
  const f = follow(decomposed);
  assert.equal(f.feed('le café est fermé'.normalize('NFC')), 3);
  assert.equal(normalize('Café'), normalize('cafe'));
});

test('tracker skips text a result repeats from the result before it', () => {
  const t = createTranscriptTracker(follow('so today I want to talk about why today matters'));
  assert.equal(t.update(['so today I want']), 3);
  assert.equal(t.update(['so today I want', 'so today I want to talk']), 5);
});

// ---- Real speech with repeated lines: Mark Antony's funeral speech ----
import fs from 'node:fs';
const ANTONY = fs.readFileSync(new URL('./fixtures/antony.txt', import.meta.url), 'utf8');

// Reads the speech line by line the way a recognizer reports it: one result per line,
// growing word by word. `variants(words, line)` returns the transcripts sent at each step.
function readAloud({ variants = ws => [ws.join(' ')], drop = () => false } = {}) {
  const tokens = tokenize(ANTONY);
  const real = tokens.map((t, i) => i).filter(i => tokens[i].norm);
  const f = createFollower(tokens), t = createTranscriptTracker(f);
  let idx = 0, worstAhead = 0, results = [];
  ANTONY.split('\n').filter(Boolean).forEach((line, n) => {
    const ws = line.split(/\s+/).filter(w => normalize(w));
    const out = [];
    ws.forEach((w, k) => {
      if (!drop(idx + k)) out.push(w.replace(/honourable/gi, 'honorable').replace(/answer'd/gi, 'answered'));
      for (const v of variants(out.slice(), n)) {
        const pos = t.update([...results, v]);
        worstAhead = Math.max(worstAhead, real.indexOf(pos) - (idx + k));
      }
    });
    results.push(out.join(' '));
    idx += ws.length;
  });
  return { worstAhead, end: real.indexOf(f.pos), last: real.length - 1 };
}

test('follows the Antony speech read straight through', () => {
  const r = readAloud();
  assert.equal(r.worstAhead, 0);
  assert.equal(r.end, r.last);
});

test('revised earlier words in a transcript never push the highlight ahead', () => {
  const r = readAloud({ variants: ws => [ws.join(' '), ws.map((w, i) => (i === 0 ? w + 's' : w)).join(' '), ws.join(' ')] });
  assert.ok(r.worstAhead <= 1, `jumped ${r.worstAhead} words ahead`);
  assert.equal(r.end, r.last);
});

test('saying a line twice does not skip to where it repeats later', () => {
  const r = readAloud({ variants: (ws, n) => (n === 14 && ws.length === 6 ? [ws.join(' ') + ' ' + ws.join(' ')] : [ws.join(' ')]) });
  assert.ok(r.worstAhead <= 1, `jumped ${r.worstAhead} words ahead`);
  assert.equal(r.end, r.last);
});

test('every line re-read once still never skips ahead', () => {
  const r = readAloud({ variants: ws => [ws.join(' '), ws.join(' ') + ' ' + ws.join(' ')] });
  assert.ok(r.worstAhead <= 1, `jumped ${r.worstAhead} words ahead`);
});

test('words the recognizer misses are stepped over without skipping lines', () => {
  const r = readAloud({ drop: i => i % 9 === 4 });
  assert.ok(r.worstAhead <= 1, `jumped ${r.worstAhead} words ahead`);
  assert.ok(r.last - r.end <= 1, `ended at ${r.end} of ${r.last}`);
});

// A recognizer that misses some words and gets others wrong, the way a phone does with
// Shakespeare or singing. Returns how far behind the highlight got, word by word.
function readBadly({ miss, wrong, seed }) {
  let n = seed;
  const rand = () => (n = (n * 1664525 + 1013904223) >>> 0) / 2 ** 32;
  const WRONG = ['the', 'uh', 'and', 'banana', 'window', 'seven', 'of', 'going', 'table'];
  const tokens = tokenize(ANTONY);
  const real = tokens.map((t, i) => i).filter(i => tokens[i].norm);
  const f = createFollower(tokens), t = createTranscriptTracker(f);
  let idx = 0, results = [], behind = [], ahead = 0, run = 0, longest = 0;
  for (const line of ANTONY.split('\n').filter(Boolean)) {
    const ws = line.split(/\s+/).filter(w => normalize(w)), out = [];
    ws.forEach((w, k) => {
      const r = rand();
      if (r >= miss) out.push(r < miss + wrong ? WRONG[Math.floor(rand() * WRONG.length)] : w);
      const lag = idx + k - real.indexOf(t.update([...results, out.join(' ')]));
      behind.push(lag); ahead = Math.max(ahead, -lag);
      run = lag > 3 ? run + 1 : 0; longest = Math.max(longest, run);
    });
    results.push(out.join(' '));
    idx += ws.length;
  }
  return { mean: behind.reduce((a, b) => a + b, 0) / behind.length, longest, ahead, endLag: behind[behind.length - 1] };
}

test('keeps up when one word in five is missed or misheard', () => {
  for (const seed of [1, 2, 3, 4, 5, 6]) {
    const r = readBadly({ miss: 0.1, wrong: 0.1, seed });
    assert.ok(r.mean < 1, `seed ${seed}: ${r.mean.toFixed(2)} words behind on average`);
    assert.ok(r.longest <= 6, `seed ${seed}: stayed behind for ${r.longest} words in a row`);
    assert.ok(r.ahead <= 2, `seed ${seed}: got ${r.ahead} words ahead`);
  }
});

test('still finds its way back when two words in five are missed or misheard', () => {
  for (const seed of [1, 2, 3, 4, 5, 6]) {
    const r = readBadly({ miss: 0.2, wrong: 0.2, seed });
    assert.ok(r.mean < 3.5, `seed ${seed}: ${r.mean.toFixed(2)} words behind on average`);
    assert.ok(r.longest <= 16, `seed ${seed}: stayed behind for ${r.longest} words in a row`);
    assert.ok(r.ahead <= 2, `seed ${seed}: got ${r.ahead} words ahead`);
  }
});

test('one misheard word in the middle of a line does not lose the place', () => {
  const f = follow('the quick brown fox jumps over the lazy dog and runs away');
  f.feed('the quick brown');
  f.feed('socks');              // "fox" misheard
  assert.equal(f.pos, 2);
  f.feed('jumps');
  assert.equal(f.pos, 4);
  f.feed('clover lady');        // "over the lazy" lost
  f.feed('dog and');
  assert.equal(f.pos, 9);
});

test('one rare long word is enough to step over a few lost words, a common one is not', () => {
  const f = follow('we start here and then the magnificent ending comes after all of it');
  f.feed('we start');
  f.feed('magnificent');
  assert.equal(f.pos, 6);
  const g = follow('we start here and now go then some more and then we stop');
  g.feed('we start');
  g.feed('then');
  assert.equal(g.pos, 1);
});

test('spelling variants match (honorable and honourable)', () => {
  const f = follow('For Brutus is an honourable man');
  assert.equal(f.feed('for brutus is an honorable man'), 5);
});

// ---------- tapping a word to jump there ----------
const DOCK = 'loading dock cameras export search access inside system monitor then the next line begins here';

test('tapping a word moves the place to that word, and listening carries on from it', () => {
  const f = follow(DOCK);
  f.feed('loading dock');
  assert.equal(f.pos, 1);
  assert.equal(f.jumpTo(8), 8);          // tap "monitor"
  assert.equal(f.pos, 8);
  f.feed('then the next');
  assert.equal(f.pos, 11);
});

test('tapping works before anything was heard, and backwards to redo a line', () => {
  const f = follow(DOCK);
  assert.equal(f.jumpTo(5), 5);
  f.feed('inside system');
  assert.equal(f.pos, 7);
  assert.equal(f.jumpTo(1), 1);          // go back to "dock"
  f.feed('cameras export');
  assert.equal(f.pos, 3);
});

test('words heard before the tap cannot pull the place somewhere else', () => {
  const f = follow('one two three four five six seven eight nine ten one two three four five six');
  f.feed('one two three');
  f.jumpTo(9);                            // tap "ten"
  f.feed('one');                          // the very next word
  assert.equal(f.pos, 10);
});

test('tapping punctuation on its own lands on the word before it', () => {
  const f = follow('hello there - my friends');
  assert.equal(f.jumpTo(2), 1);
  f.feed('my');
  assert.equal(f.pos, 3);
  assert.equal(follow('- hello there').jumpTo(0), 1, 'nothing before it: the first real word');
});

test('a tap outside the script is ignored', () => {
  const f = follow(DOCK);
  f.feed('loading');
  assert.equal(f.jumpTo(99), 0);
  assert.equal(f.jumpTo(-3), 0);
  assert.equal(f.jumpTo(NaN), 0);
});
