// Matches what the speaker says against the script, karaoke style. Pure functions, no DOM.

// Lowercase, accents dropped (so "café" and "cafe" match however they were typed), letters and digits only.
export function normalize(word) {
  return word.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().replace(/['’]/g, '').replace(/[^\p{L}\p{N}]/gu, '');
}

export function tokenize(script) {
  return script.split(/\s+/).filter(Boolean).map(text => ({ text, norm: normalize(text) }));
}

const words = s => s.split(/\s+/).map(normalize).filter(Boolean);

// Edit distance, so near-misses from the recognizer still match ("honorable" / "honourable").
function lev(a, b) {
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    for (let j = 1; j <= b.length; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    prev = cur;
  }
  return prev[b.length];
}

export function similar(a, b) {
  if (a === b) return true;
  const short = Math.min(a.length, b.length), long = Math.max(a.length, b.length);
  if (short < 4 || long - short > 2) return false;
  return lev(a, b) <= (long >= 8 ? 2 : 1);
}

const JUNK = 2;   // misheard words in a row that a match can step over

// pos is the index of the last script word the speaker has said (-1 = none yet).
// feed() takes only NEW spoken words (see createTranscriptTracker). pos only moves forward, and
// only the last few words said decide where to:
// - to the next word whenever it is heard;
// - over missed or misheard words when the words just said line up with the script on the way
//   there. The further the jump, the more of them it takes (see `needed`), and a word that
//   was misheard in between doesn't break the chain;
// - after a couple of words that matched nothing, further ahead (up to `reach` words) to
//   where three of the last few words said line up;
// - never on words that fit what was just read at least as well (the speaker repeated a line).
export function createFollower(tokens, { lookahead = 12, reach = 60, catchUpAfter = 2, memory = 40 } = {}) {
  let pos = -1, heard = [], lost = 0;
  const real = tokens.map((t, i) => i).filter(i => tokens[i].norm);   // indexes of non-punctuation tokens
  const rank = new Map(real.map((t, r) => [t, r]));
  const rankOf = i => (i < 0 ? -1 : rank.get(i));
  const norm = r => tokens[real[r]].norm;
  const places = new Map();   // each word -> where it stands in the script
  real.forEach((t, r) => places.set(norm(r), [...(places.get(norm(r)) || []), r]));

  // Is this one of the last few words read?
  function justRead(w) {
    for (let q = rankOf(pos), n = 0; q >= 0 && n < 10; q--, n++) if (similar(norm(q), w)) return true;
    return false;
  }

  // The words said just before the current one that line up, in order, just before rank r.
  // Only script words from `floor` on count, and up to `junk` misheard words are stepped over.
  // `fresh` leaves out words that already moved the place: they can't be counted twice.
  // Without it, a word from the line just read is no mishearing (the speaker is going back
  // over that line), so it ends the chain.
  function leadUp(r, floor, junk, fresh) {
    const hits = [];
    let at = r - 1;
    for (let h = heard.length - 2; h >= Math.max(0, heard.length - 6) && at >= floor; h--) {
      if (fresh && heard[h].used) break;
      let hit = -1;
      for (let back = 0; back < 3 && at - back >= floor; back++) {
        if (similar(norm(at - back), heard[h].word)) { hit = at - back; break; }
      }
      if (hit < 0) { if (junk-- > 0 && (fresh || !justRead(heard[h].word))) continue; break; }
      hits.push({ rank: hit, next: hit === at });
      at = hit - 1;
    }
    return hits;
  }

  // How sure a match is. Short words count half, a long word that stands only once around
  // here counts double, and words in an unbroken row count a little extra.
  function weight(r) {
    if (norm(r).length < 4) return 0.5;
    if (norm(r).length < 6) return 1;
    const here = rankOf(pos);
    return places.get(norm(r)).filter(q => q >= here - memory && q <= here + reach).length === 1 ? 2 : 1;
  }
  const strength = (r, hits) => hits.reduce((sum, h) => sum + weight(h.rank) + (h.next ? 0.25 : 0), weight(r));
  // What it takes to step over this many words.
  const needed = skipped => (skipped <= 5 ? 2 : 2.5);

  // Do the same words fit what was just read at least as well? Then the speaker went back
  // over a line, and a jump forward to where it comes again would be wrong.
  function rereading(w, sure) {
    const here = rankOf(pos), floor = Math.max(0, here - memory);
    for (let q = floor; q <= here; q++) {
      if (similar(norm(q), w) && strength(q, leadUp(q, floor, JUNK, true)) >= sure) return true;
    }
    return false;
  }

  function nearby(w) {
    const from = rankOf(pos) + 1, to = Math.min(real.length - 1, from + lookahead - 1);
    for (let r = from; r <= to; r++) {
      if (!similar(norm(r), w)) continue;
      const skipped = r - from;
      if (skipped === 0) return real[r];
      // Over one word, or two for a longer word: the word that was just matched leads up to
      // it, with at most that many misheard words in between. A short word that was only
      // just read ("the", "and") is as likely the start of a line said again, so it waits.
      if (skipped <= 2 && pos >= 0 && leadUp(r, from - 1, skipped, false).length) {
        if (w.length >= 4 || (skipped === 1 && !justRead(w))) return real[r];
        continue;
      }
      // Further: only words said since then count, and they must sit in the skipped stretch.
      const hits = leadUp(r, from, JUNK, true), sure = strength(r, hits);
      if (sure >= needed(skipped) && !rereading(w, sure)) return real[r];
    }
    return -1;
  }

  // Lost the place: look further ahead for where three of the last few words said line up
  // with the script, nearest first.
  function catchUp(w) {
    if (lost < catchUpAfter) return -1;
    const here = rankOf(pos);
    for (let r = here + 1; r < real.length && r <= here + reach; r++) {
      if (!similar(norm(r), w)) continue;
      const hits = leadUp(r, here + 1, JUNK, true), sure = strength(r, hits);
      if (hits.length >= 2 && sure >= 2.75 && !rereading(w, sure)) return real[r];
    }
    return -1;
  }

  function step(w) {
    const said = { word: w, used: false };
    heard = [...heard, said].slice(-8);
    let j = nearby(w);
    if (j < 0) { lost++; j = catchUp(w); }
    if (j >= 0) { pos = j; lost = 0; said.used = true; }
  }

  return {
    feed(spoken) { words(spoken).forEach(step); return pos; },
    reset() { pos = -1; heard = []; lost = 0; },
    // The reader tapped word i: that is where they are now. Listening carries on from there,
    // and nothing heard before the tap counts any more. Returns the new place.
    jumpTo(i) {
      if (!Number.isInteger(i) || i < 0 || i >= tokens.length || !real.length) return pos;
      // Punctuation on its own isn't a place: use the word before it, or the first word.
      const before = real.filter(t => t <= i);
      pos = before.length ? before[before.length - 1] : real[0];
      heard = []; lost = 0;
      return pos;
    },
    get pos() { return pos; },
  };
}

// Speech recognizers resend the whole utterance on every update and revise words as they go.
// This feeds the follower each spoken word once: new words, plus a revision of one of the last
// two words (e.g. "cam" becoming "camera"). Revisions further back are ignored, so a corrected
// word from a sentence already read can't push the highlight ahead.
// `results` is the session's transcripts, one string per result index.
export function createTranscriptTracker(follower) {
  let seen = [];
  return {
    update(results) {
      let prev = [];
      results.forEach((text, i) => {
        const ws = words(text), had = seen[i] || [];
        // Some recognizers (Android) repeat the earlier result at the start of the next one.
        const skip = prev.length && prev.every((w, k) => ws[k] === w) ? prev.length : 0;
        ws.forEach((w, k) => {
          if (k < skip) return;
          if (k >= had.length || (had[k] !== w && k >= ws.length - 2)) follower.feed(w);
        });
        seen[i] = ws;
        prev = ws;
      });
      return follower.pos;
    },
    reset() { seen = []; },
  };
}
