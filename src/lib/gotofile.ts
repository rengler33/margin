/** Go to File (⌘P): which files it lists for what is typed, and in what order. */

import { byName, filterFiles, highlighted, type FileMatch, type Part } from "./tree";
import type { FileEntry } from "./types";

/** As many as it lists at once. Past this, typing more is quicker than scrolling. */
export const LISTED = 100;

/** As many visited files as are remembered. */
const REMEMBERED = 50;

export interface Found {
  /** The files to list, the best first. */
  matches: FileMatch[];
  /** How many more there are than are listed. */
  more: number;
}

/**
 * The files visited in this window, the latest first, once the reader has
 * gone from `from` to `to`. The one left counts as visited: the file a
 * project opened at was never gone to, but it is where they just were.
 */
export function visited(recent: readonly number[], from: number | null, to: number): number[] {
  const order = from === null || from === to ? [to] : [to, from];
  return [...order, ...recent.filter((id) => !order.includes(id))].slice(0, REMEMBERED);
}

/**
 * What Go to File lists. With nothing typed: the files visited in this
 * window, the latest first, then the rest by path. The open document is not
 * among the visited ones, so the first is the one before it and Return goes
 * back to it. With something typed: the files it matches (`filterFiles`),
 * the best first; of two that match equally well, the one visited later.
 */
export function goToFile(
  files: readonly FileEntry[],
  query: string,
  recent: readonly number[],
  current: number | null,
  listed = LISTED,
): Found {
  const rank = new Map(recent.map((id, i) => [id, i]));
  const when = (file: FileEntry) => rank.get(file.id) ?? Infinity;
  // Not `a - b`: two files never visited are both at infinity.
  const later = (a: FileEntry, b: FileEntry) => (when(a) === when(b) ? 0 : when(a) < when(b) ? -1 : 1);

  let all: FileMatch[];
  if (query.trim()) {
    all = filterFiles(files, query, later);
  } else {
    const before = (file: FileEntry) => file.id !== current && rank.has(file.id);
    all = [
      ...files.filter(before).sort(later),
      ...files.filter((file) => !before(file)).sort((a, b) => byName.compare(a.relPath, b.relPath)),
    ].map((file) => ({ file, positions: [] }));
  }
  return { matches: all.slice(0, listed), more: Math.max(0, all.length - listed) };
}

/** A match as its row shows it: the file's name, then the folder it is in, each with what was typed marked. */
export function shown(match: FileMatch): { name: Part[]; folder: Part[] } {
  const path = match.file.relPath;
  const cut = path.lastIndexOf("/");
  const at = cut + 1;
  return {
    name: highlighted(
      path.slice(at),
      match.positions.filter((p) => p >= at).map((p) => p - at),
    ),
    folder: highlighted(
      path.slice(0, Math.max(cut, 0)),
      match.positions.filter((p) => p < cut),
    ),
  };
}
