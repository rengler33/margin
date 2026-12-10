/**
 * Byte-exact documents.
 *
 * CodeMirror normalises every line break to "\n". Serialising its buffer
 * would therefore rewrite CRLF files, files with mixed endings and stray
 * "\r"s — touching text the user never edited, which Margin must not do.
 *
 * So the buffer is never serialised. A save takes the file exactly as it was
 * read (`raw`) and splices only the edited ranges into it. Anything outside
 * an edit is copied from `raw` untouched, by construction.
 */

import { ChangeSet, Text } from "@codemirror/state";
import { diff, type DiffConfig } from "@codemirror/merge";

export type Eol = "\n" | "\r\n" | "\r";

export interface RawDoc {
  /** The file's content exactly as it is on disk. */
  readonly raw: string;
  /** What the editor shows: `raw` with every line break as "\n". */
  readonly text: string;
  /** Offsets in `text` of line breaks that are "\r\n" in `raw`, ascending. */
  readonly crlf: readonly number[];
  /** The file's prevailing line ending, used for line breaks the user adds. */
  readonly eol: Eol;
  /** blake3 of `raw`, as reported by the backend. */
  readonly hash: string;
}

export function fromRaw(raw: string, hash: string): RawDoc {
  const crlf: number[] = [];
  let lf = 0;
  let cr = 0;
  let text = "";
  let last = 0;
  // One pass: copy runs between "\r"s, replacing "\r\n" and lone "\r".
  for (let i = raw.indexOf("\r"); i !== -1; i = raw.indexOf("\r", last)) {
    text += raw.slice(last, i) + "\n";
    if (raw.charCodeAt(i + 1) === 10) {
      crlf.push(text.length - 1);
      last = i + 2;
    } else {
      cr++;
      last = i + 1;
    }
  }
  text += raw.slice(last);

  if (crlf.length || cr) {
    for (let i = text.indexOf("\n"); i !== -1; i = text.indexOf("\n", i + 1)) lf++;
    lf -= crlf.length + cr;
  }
  let eol: Eol = "\n";
  if (crlf.length > lf && crlf.length >= cr) eol = "\r\n";
  else if (cr > lf && cr > crlf.length) eol = "\r";

  return { raw, text, crlf, eol, hash };
}

/** Number of CRLF breaks that start before `offset` in `text`. */
function crlfBefore(crlf: readonly number[], offset: number): number {
  let lo = 0;
  let hi = crlf.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (crlf[mid] < offset) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/** Map an offset in `doc.text` to the matching offset in `doc.raw`. */
export function rawOffset(doc: RawDoc, offset: number): number {
  return offset + crlfBefore(doc.crlf, offset);
}

/**
 * Apply `changes` (expressed against `doc.text`) to `doc.raw`.
 *
 * Unchanged ranges are copied from `raw` byte for byte. Inserted text uses
 * the file's prevailing line ending.
 */
export function applyToRaw(doc: RawDoc, changes: ChangeSet): string {
  if (changes.empty) return doc.raw;
  let out = "";
  let pos = 0;
  const append = (chunk: string) => {
    if (!chunk) return;
    // A stray "\r" line break that an edit leaves next to a "\n" would fuse
    // with it into a single CRLF and silently lose a line. Only possible in
    // files that contain lone "\r"s, and only right at the edit; rewrite the
    // breaks at the seam in the file's prevailing style to keep them apart.
    if (chunk.charCodeAt(0) === 10 && out.charCodeAt(out.length - 1) === 13) {
      if (doc.eol === "\r\n") {
        out = out.slice(0, -1) + "\r\n";
      } else if (doc.eol === "\n") {
        // The whole run, or the "\n" we write would fuse with the "\r" before it.
        let start = out.length;
        while (start > 0 && out.charCodeAt(start - 1) === 13) start--;
        out = out.slice(0, start) + "\n".repeat(out.length - start);
      } else {
        let end = 0;
        while (chunk.charCodeAt(end) === 10) end++;
        chunk = "\r".repeat(end) + chunk.slice(end);
      }
    }
    out += chunk;
  };
  changes.iterChanges((fromA, toA, _fromB, _toB, inserted) => {
    append(doc.raw.slice(rawOffset(doc, pos), rawOffset(doc, fromA)));
    append(inserted.sliceString(0, undefined, doc.eol));
    pos = toA;
  });
  append(doc.raw.slice(rawOffset(doc, pos)));
  return out;
}

/** A stretch of whole lines that differs between two texts: where it is in each. */
export interface LineChange {
  fromA: number;
  toA: number;
  fromB: number;
  toB: number;
}

/** How many lines can be told apart: one UTF-16 code unit each, leaving out
 * the surrogates, which the character diff won't split a pair of. */
const LINE_KEYS = 0x10000 - 0x800;

/**
 * `text` with each line, its line break included, stood in for by one
 * character: the same character wherever the line is the same. `starts`
 * is given where each line begins, then where the text ends. `null` when
 * there are more different lines than characters to stand for them.
 */
function lineKeys(text: string, keys: Map<string, number>, starts: number[]): string | null {
  let out = "";
  for (let from = 0; from < text.length; ) {
    const at = text.indexOf("\n", from);
    const to = at === -1 ? text.length : at + 1;
    const line = text.slice(from, to);
    let key = keys.get(line);
    if (key === undefined) {
      if (keys.size === LINE_KEYS) return null;
      keys.set(line, (key = keys.size));
    }
    out += String.fromCharCode(key < 0xd800 ? key : key + 0x800);
    starts.push(from);
    from = to;
  }
  starts.push(text.length);
  return out;
}

/**
 * The lines that differ between `from` and `to`, as stretches of whole
 * lines. Every line outside them is the same in both, break and all.
 */
export function changedLines(from: string, to: string): LineChange[] {
  if (from === to) return [];
  const keys = new Map<string, number>();
  const startsA: number[] = [];
  const startsB: number[] = [];
  const a = lineKeys(from, keys, startsA);
  const b = a === null ? null : lineKeys(to, keys, startsB);
  // Too many different lines to tell apart: all of it is one stretch.
  if (a === null || b === null) return [{ fromA: 0, toA: from.length, fromB: 0, toB: to.length }];
  return diff(a, b).map((c) => ({
    fromA: startsA[c.fromA],
    toA: startsA[c.toA],
    fromB: startsB[c.fromB],
    toB: startsB[c.toB],
  }));
}

/**
 * The edits that turn `from` into `to`, as small as they can be found.
 *
 * The lines that differ are found first and the characters only within
 * them. Comparing two whole documents character by character takes time in
 * proportion to their length times how much of them differs: seconds, for
 * a long document changed in fifty places. This way an unchanged line is
 * never part of an edit, either.
 *
 * `within` limits the search inside a stretch of changed lines; given a
 * limit, a stretch that was mostly rewritten comes back as fewer, larger
 * edits.
 */
export function changesBetween(from: string, to: string, within?: DiffConfig): ChangeSet {
  if (from === to) return ChangeSet.empty(from.length);
  const edits: Array<{ from: number; to: number; insert: string }> = [];
  for (const lines of changedLines(from, to)) {
    const a = from.slice(lines.fromA, lines.toA);
    const b = to.slice(lines.fromB, lines.toB);
    for (const c of diff(a, b, within)) {
      edits.push({ from: lines.fromA + c.fromA, to: lines.fromA + c.toA, insert: b.slice(c.fromB, c.toB) });
    }
  }
  return ChangeSet.of(edits, from.length);
}

/** What to write to disk so that the file reads as `current`. */
export function serialize(base: RawDoc, current: Text | string): string {
  const text = typeof current === "string" ? current : current.toString();
  return applyToRaw(base, changesBetween(base.text, text));
}

/**
 * How hard to look for the smallest edits in what changed on disk. Nothing
 * is written from these, so they needn't be the smallest: where an agent
 * rewrote a paragraph, the paragraph is replaced. (What is written comes
 * from `serialize`, which looks as hard as it takes.)
 */
const DISK: DiffConfig = { scanLimit: 500 };

/**
 * Rebase for a file that changed on disk while the buffer had unsaved edits.
 *
 * `base` is the version both sides started from, `mine` the buffer and
 * `theirs` the new content on disk. Returns the edits to apply to the buffer
 * so that it contains both sets of changes. Where both touched the same
 * text, both versions are kept rather than either being dropped.
 */
export function rebase(base: string, mine: string, theirs: string): ChangeSet {
  const theirChanges = changesBetween(base, theirs, DISK);
  if (mine === base) return theirChanges;
  return theirChanges.map(changesBetween(base, mine));
}
