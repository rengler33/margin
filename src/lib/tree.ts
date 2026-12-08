/** Turning a flat list of project files into the sidebar's folder tree. */

import { fuzzyMatch } from "./fuzzy";
import type { FileEntry, Moving } from "./types";

/** A file in the list: markdown, which Margin opens, or any other kind
 * (`markdown` is `null`), which its own application opens. */
export interface ListedFile {
  /** Path from the project root. */
  relPath: string;
  markdown: FileEntry | null;
}

export interface FolderNode {
  name: string;
  /** Path from the project root, without a trailing slash. */
  path: string;
  folders: FolderNode[];
  /** The files in this folder, markdown and other kinds together by name. */
  files: ListedFile[];
  /** Markdown files in this folder and everything beneath it. */
  count: number;
}

export const byName = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });

/** The folder a path from the project's root is in; `""` is the root. */
export function folderOf(relPath: string): string {
  const cut = relPath.lastIndexOf("/");
  return cut === -1 ? "" : relPath.slice(0, cut);
}

/** A folder and each folder it is inside, outermost first. */
export function withParents(path: string): string[] {
  if (!path) return [];
  const parts = path.split("/");
  return parts.map((_, i) => parts.slice(0, i + 1).join("/"));
}

/** Where `path` ends up when what is at `from` moves to `to`: itself, or
 * anything inside it. `null` for a path that doesn't move. */
export function movedPath(path: string, from: string, to: string): string | null {
  if (path === from) return to;
  return path.startsWith(`${from}/`) ? to + path.slice(from.length) : null;
}

/** Whether dropping `item` on the folder `into` would move it: not into
 * the folder it is already in, and not a folder into itself. */
export function canMove(item: Moving, into: string): boolean {
  if (folderOf(item.path) === into) return false;
  return item.type === "file" || movedPath(into, item.path, "") === null;
}

/** Every folder under `node`, outermost first; not `node` itself. */
export function foldersIn(node: FolderNode): FolderNode[] {
  return node.folders.flatMap((folder) => [folder, ...foldersIn(folder)]);
}

/**
 * The folders to list besides those the files are in. All of the project's
 * when every folder is being shown; otherwise only the ones made in this
 * window, which would vanish as soon as they were made.
 */
export function extraFolders(
  folders: readonly string[],
  all: boolean,
  made: ReadonlySet<string>,
): string[] {
  return all ? [...folders] : folders.filter((path) => made.has(path));
}

/**
 * Build the tree. Folders sort before files; both sort naturally by name.
 * `folders` are listed whether or not they hold a file. `others` are the
 * files to list that aren't markdown: they bring the folders they are in,
 * and count for nothing.
 */
export function buildTree(
  files: readonly FileEntry[],
  folders: readonly string[] = [],
  others: readonly string[] = [],
): FolderNode {
  const root: FolderNode = { name: "", path: "", folders: [], files: [], count: 0 };
  const index = new Map<string, FolderNode>([["", root]]);

  const folder = (path: string): FolderNode => {
    const existing = index.get(path);
    if (existing) return existing;
    const cut = path.lastIndexOf("/");
    const parent = folder(cut === -1 ? "" : path.slice(0, cut));
    const node: FolderNode = {
      name: path.slice(cut + 1),
      path,
      folders: [],
      files: [],
      count: 0,
    };
    parent.folders.push(node);
    index.set(path, node);
    return node;
  };

  for (const file of files) {
    folder(folderOf(file.relPath)).files.push({ relPath: file.relPath, markdown: file });
  }
  for (const relPath of others) folder(folderOf(relPath)).files.push({ relPath, markdown: null });
  for (const path of folders) folder(path);

  const finish = (node: FolderNode): number => {
    node.folders.sort((a, b) => byName.compare(a.name, b.name));
    node.files.sort((a, b) => byName.compare(a.relPath, b.relPath));
    const markdown = node.files.reduce((n, f) => n + (f.markdown ? 1 : 0), 0);
    node.count = markdown + node.folders.reduce((n, f) => n + finish(f), 0);
    return node.count;
  };
  finish(root);
  return root;
}

/** A file found by what was typed in Go to File, and where in its path the letters typed are. */
export interface FileMatch {
  file: FileEntry;
  positions: number[];
}

/**
 * Files matching what was typed in Go to File, best first. Matching is
 * fuzzy, as Quick Open's is: each word typed has to be found in the path
 * with its letters in order, though not side by side ("athrd" finds
 * auth-redesign.md), and the words in any order ("rollout auth" finds
 * auth/rollout.md). A word found in the file's name counts for more than
 * one found only across its folders. Files that match equally well are in
 * `prefer`'s order where it has one, and otherwise by name.
 */
export function filterFiles(
  files: readonly FileEntry[],
  query: string,
  prefer: (a: FileEntry, b: FileEntry) => number = () => 0,
): FileMatch[] {
  const terms = query.split(/\s+/).filter(Boolean);
  if (!terms.length) return files.map((file) => ({ file, positions: [] }));
  const found: Array<FileMatch & { score: number }> = [];
  for (const file of files) {
    const path = file.relPath;
    const nameAt = path.lastIndexOf("/") + 1;
    const name = path.slice(nameAt);
    let score = 0;
    const positions = new Set<number>();
    for (const term of terms) {
      const inName = fuzzyMatch(term, name);
      const inPath = fuzzyMatch(term, path);
      if (inName && (!inPath || inName.score * 2 >= inPath.score)) {
        score += inName.score * 2;
        for (const p of inName.positions) positions.add(nameAt + p);
      } else if (inPath) {
        score += inPath.score;
        for (const p of inPath.positions) positions.add(p);
      } else {
        score = -Infinity;
        break;
      }
    }
    if (score === -Infinity) continue;
    found.push({ file, score, positions: [...positions].sort((a, b) => a - b) });
  }
  return found
    .sort(
      (a, b) =>
        b.score - a.score || prefer(a.file, b.file) || byName.compare(a.file.relPath, b.file.relPath),
    )
    .map(({ file, positions }) => ({ file, positions }));
}

/** A run of text that was, or wasn't, matched by what was typed. */
export interface Part {
  text: string;
  hit: boolean;
}

/** `text` cut into the runs that are and aren't at `positions`, for showing what matched. */
export function highlighted(text: string, positions: readonly number[]): Part[] {
  const hits = new Set(positions);
  const parts: Part[] = [];
  for (let i = 0; i < text.length; i++) {
    const hit = hits.has(i);
    const last = parts[parts.length - 1];
    if (last && last.hit === hit) last.text += text[i];
    else parts.push({ text: text[i], hit });
  }
  return parts;
}
