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

test('re-syncs when three spoken words in a row match far ahead', () => {
  const words = Array.from({ length: 46 }, (_, i) => 'word' + i);
  const f = follow(words.join(' '));
  for (let i = 0; i <= 4; i++) f.feed(words[i]);
  assert.equal(f.pos, 4);
  f.feed('word20'); f.feed('word21');
  assert.equal(f.pos, 4);
  f.feed('word22');
  assert.equal(f.pos, 22);
  f.feed('word23');
  assert.equal(f.pos, 23);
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
