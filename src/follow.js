// Matches what the speaker says against the script, karaoke style. Pure functions, no DOM.

export function normalize(word) {
  return word.toLowerCase().replace(/['’]/g, '').replace(/[^\p{L}\p{N}]/gu, '');
}

export function tokenize(script) {
  return script.split(/\s+/).filter(Boolean).map(text => ({ text, norm: normalize(text) }));
}

// pos is the index of the last script word the speaker has said (-1 = none yet).
// It only ever moves forward, and only within `lookahead` words of where it is.
export function createFollower(tokens, { lookahead = 12 } = {}) {
  let pos = -1;

  // True when every token strictly between pos and j is punctuation-only.
  const isNext = j => {
    for (let k = pos + 1; k < j; k++) if (tokens[k].norm) return false;
    return true;
  };

  function step(w, prev) {
    const end = Math.min(pos + lookahead, tokens.length - 1);
    const hits = [];
    for (let j = pos + 1; j <= end; j++) if (tokens[j].norm === w) hits.push(j);
    for (const j of hits) {
      const prevMatches = prev && tokens.slice(Math.max(0, j - 3), j).some(t => t.norm === prev);
      if (isNext(j) || prevMatches || (w.length >= 4 && hits.length === 1)) { pos = j; return; }
    }
  }

  return {
    feed(spoken) {
      const words = spoken.split(/\s+/).map(normalize).filter(Boolean);
      words.forEach((w, i) => step(w, words[i - 1]));
      return pos;
    },
    reset() { pos = -1; },
    get pos() { return pos; },
  };
}
