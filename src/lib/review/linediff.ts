/**
 * Sequence diffs for presentation: pairing lines inside a change and finding
 * the words that differ. The hunks themselves come from the engine; this is
 * only about how to draw them.
 */

import { diff } from "@codemirror/merge";

export interface Run {
  fromA: number;
  toA: number;
  fromB: number;
  toB: number;
}

/** What an item can be stood in for by: any UTF-16 code unit but the
 * surrogates, which the character diff keeps in pairs. */
const KEYS = 0x10000 - 0x800;

/**
 * Stands each distinct string in for by one character, so that sequences of
 * strings can be compared by the character diff. Sequences to be compared
 * with each other go through the same one.
 */
class Alphabet {
  private readonly ids = new Map<string, number>();

  /** The number for an item: the same number for the same item. */
  id(item: string): number {
    let id = this.ids.get(item);
    // Past the last character the numbers come round again. Two items in
    // 63,488 then look alike, which only matters to how a change is drawn.
    if (id === undefined) this.ids.set(item, (id = this.ids.size % KEYS));
    return id;
  }

  static char(id: number): string {
    return String.fromCharCode(id < 0xd800 ? id : id + 0x800);
  }

  spell(items: readonly string[]): string {
    let out = "";
    for (const item of items) out += Alphabet.char(this.id(item));
    return out;
  }
}

const runs = (a: string, b: string): Run[] =>
  diff(a, b).map(({ fromA, toA, fromB, toB }) => ({ fromA, toA, fromB, toB }));

/** Diff two sequences of strings. */
export function diffItems(a: readonly string[], b: readonly string[]): Run[] {
  const alphabet = new Alphabet();
  return runs(alphabet.spell(a), alphabet.spell(b));
}

/** Words, runs of whitespace, and single punctuation marks. */
export function tokens(text: string): string[] {
  return text.match(/\s+|[\p{L}\p{N}_]+|[^\s\p{L}\p{N}_]/gu) ?? [];
}

export type Piece = { kind: "same" | "del" | "ins"; text: string };

/** The word-level difference between two lines, as a sequence of pieces. */
export function wordPieces(oldLine: string, newLine: string): Piece[] {
  const a = tokens(oldLine);
  const b = tokens(newLine);
  const out: Piece[] = [];
  const push = (kind: Piece["kind"], text: string) => {
    if (!text) return;
    const last = out[out.length - 1];
    if (last && last.kind === kind) last.text += text;
    else out.push({ kind, text });
  };
  let posB = 0;
  for (const run of diffItems(a, b)) {
    push("same", b.slice(posB, run.fromB).join(""));
    push("del", a.slice(run.fromA, run.toA).join(""));
    push("ins", b.slice(run.fromB, run.toB).join(""));
    posB = run.toB;
  }
  push("same", b.slice(posB).join(""));
  return tidy(out);
}

/**
 * A lone space between two changed runs ("[-old-] [-words-]") reads as noise:
 * fold it into both sides so each change is whole words, and put deletions
 * before insertions within every changed stretch.
 */
function tidy(pieces: Piece[]): Piece[] {
  const out: Piece[] = [];
  let del = "";
  let ins = "";
  const flush = () => {
    if (del) out.push({ kind: "del", text: del });
    if (ins) out.push({ kind: "ins", text: ins });
    del = ins = "";
  };
  pieces.forEach((piece, i) => {
    if (piece.kind === "del") del += piece.text;
    else if (piece.kind === "ins") ins += piece.text;
    else if (
      /^\s+$/.test(piece.text) &&
      (del || ins) &&
      i + 1 < pieces.length &&
      pieces[i + 1].kind !== "same"
    ) {
      del += piece.text;
      ins += piece.text;
    } else {
      flush();
      out.push(piece);
    }
  });
  flush();
  return out;
}

/** A line as the scoring below sees it. */
interface Measured {
  /** Nothing but whitespace: never paired. */
  blank: boolean;
  length: number;
  /** One character per token. */
  spelt: string;
  /** Where each token ends in the line. */
  ends: number[];
  /** Which tokens are whitespace. */
  space: boolean[];
  /** How much of the line each distinct token makes up, in characters. */
  share: Map<number, number>;
}

function measure(line: string, alphabet: Alphabet): Measured {
  const out: Measured = { blank: !line.trim(), length: line.length, spelt: "", ends: [], space: [], share: new Map() };
  let end = 0;
  for (const token of tokens(line)) {
    const id = alphabet.id(token);
    out.spelt += Alphabet.char(id);
    out.ends.push((end += token.length));
    out.space.push(/^\s/.test(token));
    out.share.set(id, (out.share.get(id) ?? 0) + token.length);
  }
  return out;
}

/** The most two lines could have in common: no diff leaves more unchanged
 * than the tokens they share. Far cheaper to find than the diff. */
function sharedAtMost(a: Measured, b: Measured): number {
  const [few, many] = a.share.size <= b.share.size ? [a.share, b.share] : [b.share, a.share];
  let shared = 0;
  for (const [id, length] of few) shared += Math.min(length, many.get(id) ?? 0);
  return shared;
}

/**
 * How many of the new line's characters `wordPieces` would leave as they
 * were. The same sum, without building the pieces: a stretch between two
 * changed runs counts unless it is only whitespace (see `tidy`).
 */
function unchanged(a: Measured, b: Measured): number {
  const length = (from: number, to: number) => (to > from ? b.ends[to - 1] - (from ? b.ends[from - 1] : 0) : 0);
  let same = 0;
  let pos = 0;
  let first = true;
  for (const run of runs(a.spelt, b.spelt)) {
    // The diff can report a change of nothing; the text carries on through it.
    if (run.fromA === run.toA && run.fromB === run.toB) continue;
    const between = !first && b.space.slice(pos, run.fromB).every(Boolean);
    if (!between) same += length(pos, run.fromB);
    pos = run.toB;
    first = false;
  }
  return same + length(pos, b.ends.length);
}

/** Share of the two lines' characters that a word diff leaves unchanged. */
export function likeness(oldLine: string, newLine: string): number {
  const total = oldLine.length + newLine.length;
  if (!total) return 1;
  const alphabet = new Alphabet();
  return (2 * unchanged(measure(oldLine, alphabet), measure(newLine, alphabet))) / total;
}

/** The most token-by-token comparing that pairing the lines of one change
 * may take. Past it the change is drawn unpaired, like one of too many
 * lines: a fraction of a second on one change is a window that won't move. */
const MOST_WORK = 6_000_000;

/**
 * Pair up the old and new lines of one change: which new line is each old
 * line's successor, if any. Pairs never cross. Returns, for each old line,
 * the index of its partner in `newLines` or -1.
 */
export function pairLines(oldLines: readonly string[], newLines: readonly string[], threshold = 0.45): number[] {
  const n = oldLines.length;
  const m = newLines.length;
  const pairs = new Array<number>(n).fill(-1);
  if (!n || !m || n * m > 4000) return pairs;

  // Every old line is scored against every new one, and a score is a word
  // diff: the time goes on the pairs that turn out to be nothing alike. So
  // a pair is only diffed if the words the two lines share could bring it
  // up to the threshold.
  const alphabet = new Alphabet();
  const before = oldLines.map((line) => measure(line, alphabet));
  const after = newLines.map((line) => measure(line, alphabet));
  const score: number[][] = [];
  let work = 0;
  for (let i = 0; i < n; i++) {
    score.push(new Array<number>(m).fill(0));
    for (let j = 0; j < m; j++) {
      const a = before[i];
      const b = after[j];
      if (a.blank || b.blank || (2 * sharedAtMost(a, b)) / (a.length + b.length) < threshold) continue;
      score[i][j] = -1;
      work += a.spelt.length * b.spelt.length;
    }
  }
  if (work > MOST_WORK) return pairs;
  for (let i = 0; i < n; i++) {
    for (let j = 0; j < m; j++) {
      if (score[i][j] !== -1) continue;
      const s = (2 * unchanged(before[i], after[j])) / (before[i].length + after[j].length);
      score[i][j] = s >= threshold ? s : 0;
    }
  }
  // Best total likeness over non-crossing pairings.
  const best: number[][] = Array.from({ length: n + 1 }, () => new Array<number>(m + 1).fill(0));
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      best[i][j] = Math.max(
        best[i + 1][j],
        best[i][j + 1],
        score[i][j] ? score[i][j] + best[i + 1][j + 1] : 0,
      );
    }
  }
  for (let i = 0, j = 0; i < n && j < m; ) {
    if (score[i][j] && best[i][j] === score[i][j] + best[i + 1][j + 1]) pairs[i++] = j++;
    else if (best[i][j] === best[i + 1][j]) i++;
    else j++;
  }
  return pairs;
}
