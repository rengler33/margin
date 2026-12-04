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

/**
 * Diff two sequences of strings. Each distinct item becomes one character so
 * the character-level diff can do the work.
 */
export function diffItems(a: readonly string[], b: readonly string[]): Run[] {
  const ids = new Map<string, string>();
  // Private-use code points: never produced by the surrogate-pair logic the
  // character diff uses to keep astral characters whole.
  const encode = (items: readonly string[]) =>
    items
      .map((item) => {
        let id = ids.get(item);
        if (!id) ids.set(item, (id = String.fromCharCode(0xe000 + (ids.size % 0x1900))));
        return id;
      })
      .join("");
  return diff(encode(a), encode(b)).map(({ fromA, toA, fromB, toB }) => ({ fromA, toA, fromB, toB }));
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

/** Share of the two lines' characters that a word diff leaves unchanged. */
export function likeness(oldLine: string, newLine: string): number {
  const total = oldLine.length + newLine.length;
  if (!total) return 1;
  let same = 0;
  for (const piece of wordPieces(oldLine, newLine)) if (piece.kind === "same") same += piece.text.length;
  return (2 * same) / total;
}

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

  const score: number[][] = [];
  for (let i = 0; i < n; i++) {
    score.push([]);
    for (let j = 0; j < m; j++) {
      const s = oldLines[i].trim() && newLines[j].trim() ? likeness(oldLines[i], newLines[j]) : 0;
      score[i].push(s >= threshold ? s : 0);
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
