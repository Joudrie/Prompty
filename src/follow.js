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

// pos is the index of the last script word the speaker has said (-1 = none yet).
// feed() takes only NEW spoken words (see createTranscriptTracker). pos only moves forward:
// - to the next word, or over a skipped word or two when the words just said lead up to it;
// - further (up to `lookahead` words) only when at least two of the words just said line up
//   with the script right before it;
// - after several words that matched nothing, to where the last four words said appear in a row
//   (re-sync), unless those words also match what was just read (the speaker repeated a line).
export function createFollower(tokens, { lookahead = 12, resyncReach = 60, resyncWords = 4 } = {}) {
  let pos = -1, heard = [], lost = 0;
  const real = tokens.map((t, i) => i).filter(i => tokens[i].norm);   // indexes of non-punctuation tokens
  const rank = new Map(real.map((t, r) => [t, r]));
  const rankOf = i => (i < 0 ? -1 : rank.get(i));

  // How many of the words heard before the current one line up, in order, just before rank r.
  // Only words from `floor` on count: words already read can't justify a jump.
  function context(r, floor) {
    let score = 0, at = r - 1;
    // Walk back through what was just said; stop at the first word that doesn't line up.
    for (let h = heard.length - 2; h >= Math.max(0, heard.length - 4) && at >= floor; h--) {
      let hit = -1;
      for (let back = 0; back < 3 && at - back >= floor; back++) {
        if (similar(tokens[real[at - back]].norm, heard[h])) { hit = at - back; break; }
      }
      if (hit < 0) break;
      score++; at = hit - 1;
    }
    return score;
  }

  function nearby(w) {
    const from = rankOf(pos) + 1, to = Math.min(real.length - 1, from + lookahead - 1);
    for (let r = from; r <= to; r++) {
      if (!similar(tokens[real[r]].norm, w)) continue;
      const skipped = r - from;
      if (skipped === 0) return real[r];
      // "I", "a", "to": the next word, or over one missed word right after the word just matched.
      if (w.length < 3) { if (skipped === 1 && context(r, from - 1) >= 1) return real[r]; continue; }
      // Over a word or two: the word just matched may lead up to it.
      if (skipped <= 2 && w.length >= 4 && context(r, Math.max(0, from - 1)) >= 1) return real[r];
      // Further: two of the words just said must sit in the skipped stretch, before this one.
      if (context(r, from) >= 2) return real[r];
    }
    return -1;
  }

  // Does the run of words just heard match the script, in a row, ending at rank r?
  const runEndsAt = (run, r) => r - run.length + 1 >= 0 && run.every((w, k) => similar(tokens[real[r - run.length + 1 + k]].norm, w));

  function resync() {
    if (lost < resyncWords || heard.length < resyncWords) return -1;
    const run = heard.slice(-resyncWords), here = rankOf(pos);
    // Words that were all just read mean the speaker went back over a line, not forward.
    const recent = real.slice(Math.max(0, here - 40), here + 1).map(i => tokens[i].norm);
    if (run.every(w => recent.some(t => similar(t, w)))) return -1;
    for (let r = here + 1; r < real.length && r <= here + resyncReach; r++) if (runEndsAt(run, r)) return real[r];
    return -1;
  }

  function step(w) {
    heard = [...heard, w].slice(-8);
    let j = nearby(w);
    if (j < 0) { lost++; j = resync(); }
    if (j >= 0) { pos = j; lost = 0; }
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
