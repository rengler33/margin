/**
 * The redline: one document showing both versions, deletions struck through
 * and insertions underlined, that can be rendered like any other markdown.
 *
 * The engine says which lines changed. Here those lines are woven together:
 * a line that was edited shows its old and new words inline; lines that were
 * only added or only removed appear whole.
 */

import type { Hunk } from "../types";
import { pairLines, wordPieces } from "./linediff";

export interface Mark {
  from: number;
  to: number;
  kind: "ins" | "del";
}

export interface RedlineHunk {
  /** Index into the diff's hunks. */
  index: number;
  /** The change's extent in the redline document. */
  from: number;
  to: number;
}

export interface Redline {
  text: string;
  marks: Mark[];
  hunks: RedlineHunk[];
}

/** Split normalised text into lines the way the engine counts them. */
export function splitLines(text: string): string[] {
  if (!text) return [];
  const lines = text.split("\n");
  // A trailing newline ends the last line; it doesn't start an empty one.
  if (lines[lines.length - 1] === "") lines.pop();
  return lines;
}

/**
 * The part of a line that says what kind of block it is: indentation, quote
 * markers, a heading or list marker. Two lines are only merged word by word
 * when this matches, so the result still parses as the same kind of block.
 */
function blockPrefix(line: string): string {
  return /^\s*(?:>\s?)*\s*(?:#{1,6}(?=\s)|[-*+](?=\s)(?:\s\[[ xX]\])?|\d+[.)](?=\s))?\s*/.exec(line)?.[0] ?? "";
}

/** Lines whose syntax breaks if words are spliced into them. */
function fragile(line: string): boolean {
  const t = line.trimStart();
  return t.startsWith("```") || t.startsWith("~~~") || t.startsWith("|") || /^(-{3,}|\*{3,}|_{3,})\s*$/.test(t);
}

export function buildRedline(oldText: string, newText: string, hunks: readonly Hunk[]): Redline {
  const oldLines = splitLines(oldText);
  const newLines = splitLines(newText);
  const out: string[] = [];
  const marks: Mark[] = [];
  const spans: RedlineHunk[] = [];
  let pos = 0;

  const emit = (line: string, lineMarks: Array<{ from: number; to: number; kind: Mark["kind"] }> = []) => {
    for (const m of lineMarks) if (m.to > m.from) marks.push({ from: pos + m.from, to: pos + m.to, kind: m.kind });
    out.push(line);
    pos += line.length + 1;
  };
  const whole = (line: string, kind: Mark["kind"]) => emit(line, [{ from: 0, to: line.length, kind }]);

  let next = 0;
  hunks.forEach((hunk, index) => {
    for (; next < hunk.newStart; next++) emit(newLines[next]);
    const start = pos;
    const before = oldLines.slice(hunk.oldStart, hunk.oldStart + hunk.oldLines);
    const after = newLines.slice(hunk.newStart, hunk.newStart + hunk.newLines);
    const partner = pairLines(before, after);

    let j = 0;
    before.forEach((oldLine, i) => {
      const target = partner[i];
      if (target === -1) {
        whole(oldLine, "del");
        return;
      }
      for (; j < target; j++) whole(after[j], "ins");
      const newLine = after[j++];
      const prefix = blockPrefix(newLine);
      if (prefix !== blockPrefix(oldLine) || fragile(oldLine) || fragile(newLine)) {
        whole(oldLine, "del");
        whole(newLine, "ins");
        return;
      }
      let line = prefix;
      const lineMarks: Array<{ from: number; to: number; kind: Mark["kind"] }> = [];
      for (const piece of wordPieces(oldLine.slice(prefix.length), newLine.slice(prefix.length))) {
        if (piece.kind !== "same") lineMarks.push({ from: line.length, to: line.length + piece.text.length, kind: piece.kind });
        line += piece.text;
      }
      emit(line, lineMarks);
    });
    for (; j < after.length; j++) whole(after[j], "ins");

    next = hunk.newStart + hunk.newLines;
    // An empty change (blank lines only) still needs somewhere to point.
    spans.push({ index, from: start, to: Math.max(start, pos - 1) });
  });
  for (; next < newLines.length; next++) emit(newLines[next]);

  return { text: out.join("\n"), marks, hunks: spans };
}
