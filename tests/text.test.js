import { test } from 'node:test';
import assert from 'node:assert/strict';
import { scriptStats, formatClock } from '../src/text.js';

test('scriptStats counts words and estimates read time at 150 words a minute', () => {
  assert.deepEqual(scriptStats(''), { words: 0, label: '' });
  assert.deepEqual(scriptStats('one'), { words: 1, label: '1 word, a few seconds' });
  assert.deepEqual(scriptStats(Array(50).fill('w').join(' ')), { words: 50, label: '50 words, about 20 seconds' });
  assert.deepEqual(scriptStats(Array(150).fill('w').join(' ')), { words: 150, label: '150 words, about 1 minute' });
  assert.deepEqual(scriptStats(Array(400).fill('w').join('\n')), { words: 400, label: '400 words, about 3 minutes' });
});

test('scriptStats ignores punctuation-only pieces', () => {
  assert.equal(scriptStats('wait — what').words, 2);
});

test('formatClock shows minutes and seconds', () => {
  assert.equal(formatClock(0), '0:00');
  assert.equal(formatClock(4.6), '0:04');
  assert.equal(formatClock(75), '1:15');
});
