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
import { diff } from "@codemirror/merge";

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

/** The smallest set of edits that turns `from` into `to`. */
export function changesBetween(from: string, to: string): ChangeSet {
  if (from === to) return ChangeSet.empty(from.length);
  return ChangeSet.of(
    diff(from, to).map((c) => ({
      from: c.fromA,
      to: c.toA,
      insert: to.slice(c.fromB, c.toB),
    })),
    from.length,
  );
}

/** What to write to disk so that the file reads as `current`. */
export function serialize(base: RawDoc, current: Text | string): string {
  const text = typeof current === "string" ? current : current.toString();
  return applyToRaw(base, changesBetween(base.text, text));
}

/**
 * Rebase for a file that changed on disk while the buffer had unsaved edits.
 *
 * `base` is the version both sides started from, `mine` the buffer and
 * `theirs` the new content on disk. Returns the edits to apply to the buffer
 * so that it contains both sets of changes. Where both touched the same
 * text, both versions are kept rather than either being dropped.
 */
export function rebase(base: string, mine: string, theirs: string): ChangeSet {
  const theirChanges = changesBetween(base, theirs);
  if (mine === base) return theirChanges;
  return theirChanges.map(changesBetween(base, mine));
}
