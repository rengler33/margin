/**
 * Fuzzy matching, as an editor's Quick Open does it: the letters typed have
 * to appear in the text in the same order, but not side by side, so "athrd"
 * finds "auth-redesign". Of the ways the letters can be found, the best
 * scoring one is taken: letters that run together score most, then those
 * that start a word; letters skipped cost a little, more so before the first.
 */

export interface Match {
  score: number;
  /** Where each letter of the query was found, in order. */
  positions: number[];
}

// Weights after fzy's (https://github.com/jhawthorn/fzy). A letter that
// follows the last one scores most; otherwise it scores for where it is.
const RUN = 1;
const START = 0.9;
const WORD = 0.8;
const CAMEL = 0.7;
const GAP = 0.01;
const LEAD = 0.005;

const SEPARATOR = /[\s/\\\-_.:]/;

function bonuses(text: string): number[] {
  return [...text].map((char, i) => {
    if (i === 0) return START;
    const before = text[i - 1];
    if (SEPARATOR.test(before)) return WORD;
    if (before === before.toLowerCase() && char !== char.toLowerCase()) return CAMEL;
    return 0;
  });
}

/** The best way to find `query`'s letters in order in `text`, ignoring case; `null` if they aren't all there. */
export function fuzzyMatch(query: string, text: string): Match | null {
  const q = query.toLowerCase();
  const t = text.toLowerCase();
  const n = q.length;
  const m = t.length;
  if (!n) return { score: 0, positions: [] };
  if (n > m) return null;
  // Cheap check before the real work: are the letters there at all?
  for (let i = 0, j = 0; i < n; j++) {
    if (j === m) return null;
    if (q[i] === t[j]) i++;
  }

  const bonus = bonuses(text);
  // score[i][j]: the best score with letter i of the query at j in the text;
  // from[i][j]: where letter i - 1 was, for that score.
  const score = Array.from({ length: n }, () => new Float64Array(m).fill(-Infinity));
  const from = Array.from({ length: n }, () => new Int32Array(m).fill(-1));
  for (let j = 0; j < m; j++) {
    if (t[j] === q[0]) score[0][j] = bonus[j] - LEAD * j;
  }
  for (let i = 1; i < n; i++) {
    const prev = score[i - 1];
    // The best earlier place for the last letter with a gap after it, less
    // the gap's cost so far.
    let gapped = -Infinity;
    let gappedAt = -1;
    for (let j = i; j < m; j++) {
      if (j >= 2 && prev[j - 2] - GAP > gapped - GAP) {
        gapped = prev[j - 2] - GAP;
        gappedAt = j - 2;
      } else {
        gapped -= GAP;
      }
      if (t[j] !== q[i]) continue;
      const run = prev[j - 1] + Math.max(RUN, bonus[j]);
      const after = gapped + bonus[j];
      if (run >= after) {
        score[i][j] = run;
        from[i][j] = j - 1;
      } else if (gappedAt >= 0) {
        score[i][j] = after;
        from[i][j] = gappedAt;
      }
    }
  }

  let best = -Infinity;
  let end = -1;
  for (let j = 0; j < m; j++) {
    if (score[n - 1][j] > best) {
      best = score[n - 1][j];
      end = j;
    }
  }
  if (end < 0) return null;
  const positions = new Array<number>(n);
  for (let i = n - 1, j = end; i >= 0; j = from[i][j], i--) positions[i] = j;
  return { score: best, positions };
}
