/**
 * Keeping a comment attached to its text as the document changes.
 *
 * A thread remembers the text it was made on plus a little context either
 * side. To find that text again: an exact match near where it was last seen,
 * then an exact match anywhere, then an approximate match. If none of those
 * succeeds the thread is orphaned — still shown, with its original quote.
 */

import DiffMatchPatch from "diff-match-patch";

/** Characters of context kept either side of the quote. */
export const CONTEXT = 32;

export interface Selector {
  quote: string;
  prefix: string;
  suffix: string;
  /** Where the quote started when it was last found. */
  offsetHint: number;
}

export interface Anchor {
  from: number;
  to: number;
  /** The text there is exactly the quote (as opposed to an edited version). */
  exact: boolean;
}

export function makeSelector(text: string, from: number, to: number): Selector {
  return {
    quote: text.slice(from, to),
    prefix: text.slice(Math.max(0, from - CONTEXT), from),
    suffix: text.slice(to, to + CONTEXT),
    offsetHint: from,
  };
}

/** How many characters of context agree, from the quote outwards. */
function contextScore(text: string, at: number, selector: Selector): number {
  let score = 0;
  const { prefix, suffix, quote } = selector;
  for (let i = 1; i <= prefix.length && text[at - i] === prefix[prefix.length - i]; i++) score++;
  const end = at + quote.length;
  for (let i = 0; i < suffix.length && text[end + i] === suffix[i]; i++) score++;
  return score;
}

function exactMatch(text: string, selector: Selector): number {
  const { quote, offsetHint } = selector;
  // The common case: the text is still exactly where it was.
  if (text.startsWith(quote, offsetHint)) return offsetHint;

  // Otherwise every occurrence is a candidate; prefer the one whose
  // surroundings match, then the one nearest the old position.
  let best = -1;
  let bestScore = -1;
  let bestDistance = Infinity;
  for (let at = text.indexOf(quote); at !== -1; at = text.indexOf(quote, at + 1)) {
    const score = contextScore(text, at, selector);
    const distance = Math.abs(at - offsetHint);
    if (score > bestScore || (score === bestScore && distance < bestDistance)) {
      best = at;
      bestScore = score;
      bestDistance = distance;
    }
  }
  return best;
}

const dmp = new DiffMatchPatch();
// How far from the expected position a fuzzy match may be before distance
// counts fully against it. Documents get reorganised; be generous.
dmp.Match_Distance = 4000;
dmp.Match_Threshold = 0.35;
/** The matcher works on patterns no longer than this many characters. */
const MAX_PATTERN = 32;

/** At least this much of the quote must survive for a fuzzy match to count. */
const MIN_SIMILARITY = 0.6;

function similarity(a: string, b: string): number {
  if (!a.length && !b.length) return 1;
  const diffs = dmp.diff_main(a, b);
  let same = 0;
  for (const [op, chunk] of diffs) if (op === 0) same += chunk.length;
  return (2 * same) / (a.length + b.length);
}

/**
 * The matcher finds roughly where an edited quote starts and ends. Nudge each
 * end to the position where the text there most resembles the quote, so an
 * insertion near either end is taken in rather than cut off.
 */
function refine(text: string, quote: string, from: number, to: number): Anchor | null {
  const score = (a: number, b: number) => similarity(quote, text.slice(a, b));
  let best = score(from, to);
  const slack = Math.min(48, Math.max(8, Math.ceil(quote.length / 2)));
  for (let end = Math.max(from + 1, to - slack); end <= Math.min(text.length, to + slack); end++) {
    const s = score(from, end);
    if (s > best) [best, to] = [s, end];
  }
  for (let start = Math.max(0, from - slack); start < Math.min(to, from + slack); start++) {
    const s = score(start, to);
    if (s > best) [best, from] = [s, start];
  }
  if (best < MIN_SIMILARITY) return null;
  // A replaced first or last word ("stored" → "kept") shares no letters with
  // the quote, so the scoring above stops inside it. Take whole words.
  const wordChar = /[\p{L}\p{N}_]/u;
  for (let i = 0; i < 16 && from > 0 && wordChar.test(text[from - 1]) && wordChar.test(text[from]); i++) from--;
  for (let i = 0; i < 16 && to < text.length && wordChar.test(text[to]) && wordChar.test(text[to - 1]); i++) to++;
  return { from, to, exact: false };
}

function fuzzyMatch(text: string, selector: Selector): Anchor | null {
  const { quote, offsetHint } = selector;
  // Too little to go on: three edited characters could be anywhere.
  if (quote.trim().length < 6) return null;
  const hint = Math.min(Math.max(0, offsetHint), text.length);

  if (quote.length <= MAX_PATTERN) {
    const at = dmp.match_main(text, quote, hint);
    return at === -1 ? null : refine(text, quote, at, Math.min(text.length, at + quote.length));
  }

  // A long quote: find where it starts and where it ends.
  const head = quote.slice(0, MAX_PATTERN);
  const tail = quote.slice(-MAX_PATTERN);
  const from = dmp.match_main(text, head, hint);
  if (from === -1) return null;
  const tailAt = dmp.match_main(text, tail, from + quote.length - MAX_PATTERN);
  if (tailAt === -1 || tailAt < from) return null;
  const to = Math.min(text.length, tailAt + MAX_PATTERN);
  // The ends alone could match a different passage that happens to share
  // them; the whole thing has to resemble the quote.
  if (to - from > quote.length * 2.5) return null;
  return refine(text, quote, from, to);
}

/** Find a thread's text in the current document, or `null` if it is gone. */
export function locate(text: string, selector: Selector): Anchor | null {
  if (!selector.quote) return null;
  const at = exactMatch(text, selector);
  if (at !== -1) return { from: at, to: at + selector.quote.length, exact: true };
  return fuzzyMatch(text, selector);
}
