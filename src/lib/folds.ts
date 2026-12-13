/**
 * Which sections of a file are collapsed (spec 012), kept so the file comes
 * back as it was left, in this window or after a relaunch. In the web
 * view's storage, like the file a project opens at: it is how a window is
 * arranged, and nothing a project's history needs.
 */

import type { FoldKey } from "./editor/fold";

const key = (fileId: number) => `margin:folds:${fileId}`;

export function rememberFolds(fileId: number, folds: readonly FoldKey[]) {
  try {
    if (folds.length) localStorage.setItem(key(fileId), JSON.stringify(folds));
    else localStorage.removeItem(key(fileId));
  } catch {
    // A file that opens with everything expanded is still the file.
  }
}

export function rememberedFolds(fileId: number): FoldKey[] {
  try {
    return parseFolds(localStorage.getItem(key(fileId)));
  } catch {
    return [];
  }
}

/** What was stored, if it is what `rememberFolds` stores. */
export function parseFolds(stored: string | null): FoldKey[] {
  if (!stored) return [];
  let value: unknown;
  try {
    value = JSON.parse(stored);
  } catch {
    return [];
  }
  if (!Array.isArray(value)) return [];
  return value.filter(
    (entry): entry is FoldKey =>
      Array.isArray(entry) && entry.length === 2 && typeof entry[0] === "string" && Number.isInteger(entry[1]),
  );
}
