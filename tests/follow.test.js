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
  assert.equal(f.feed('the'), 1);
  assert.equal(f.feed('a cat sat on the'), 4);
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
