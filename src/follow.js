// Matches what the speaker says against the script, karaoke style. Pure functions, no DOM.

// Lowercase, accents dropped (so "café" and "cafe" match however they were typed), letters and digits only.
export function normalize(word) {
  return word.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().replace(/['’]/g, '').replace(/[^\p{L}\p{N}]/gu, '');
}

export function tokenize(script) {
  return script.split(/\s+/).filter(Boolean).map(text => ({ text, norm: normalize(text) }));
}

const words = s => s.split(/\s+/).map(normalize).filter(Boolean);

// pos is the index of the last script word the speaker has said (-1 = none yet).
// feed() takes only NEW spoken words (see createTranscriptTracker). pos only moves forward:
// within `lookahead` words for a single word, or anywhere ahead when the last three spoken
// words match three script words in a row (re-sync after dropped or skipped speech).
export function createFollower(tokens, { lookahead = 12, resyncReach = 60 } = {}) {
  let pos = -1, recent = [];
  const real = tokens.map((t, i) => i).filter(i => tokens[i].norm);   // indexes of non-punctuation tokens

  const isNext = j => {
    for (let k = pos + 1; k < j; k++) if (tokens[k].norm) return false;
    return true;
  };

  function nearby(w, prev) {
    const end = Math.min(pos + lookahead, tokens.length - 1);
    const hits = [];
    for (let j = pos + 1; j <= end; j++) if (tokens[j].norm === w) hits.push(j);
    for (const j of hits) {
      const prevMatches = prev && tokens.slice(Math.max(0, j - 3), j).some(t => t.norm === prev);
      if (isNext(j) || prevMatches || (w.length >= 4 && hits.length === 1)) return j;
    }
    return -1;
  }

  function resync() {
    if (recent.length < 3) return -1;
    for (let r = 2; r < real.length; r++) {
      const j = real[r];
      if (j <= pos) continue;
      if (j > pos + resyncReach) break;   // a common phrase far ahead is more likely an ad-lib
      if (recent.every((w, k) => tokens[real[r - 2 + k]].norm === w)) return j;
    }
    return -1;
  }

  function step(w) {
    const prev = recent[recent.length - 1];
    recent = [...recent, w].slice(-3);
    let j = nearby(w, prev);
    if (j < 0) j = resync();
    if (j >= 0) pos = j;
  }

  return {
    feed(spoken) { words(spoken).forEach(step); return pos; },
    reset() { pos = -1; recent = []; },
    get pos() { return pos; },
  };
}

// Speech recognizers resend the whole utterance on every update (and revise words as they go).
// This feeds the follower each spoken word once, by its place in the session's results.
// `results` is the session's transcripts, one string per result index.
export function createTranscriptTracker(follower) {
  let seen = [];
  return {
    update(results) {
      let prev = [];
      results.forEach((text, i) => {
        const ws = words(text), had = seen[i] || (seen[i] = []);
        // Some recognizers (Android) repeat the earlier result at the start of the next one.
        const skip = prev.length && prev.every((w, k) => ws[k] === w) ? prev.length : 0;
        ws.forEach((w, k) => { if (k >= skip && had[k] !== w) { had[k] = w; follower.feed(w); } });
        prev = ws;
      });
      return follower.pos;
    },
    reset() { seen = []; },
  };
}
