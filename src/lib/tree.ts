/** Turning a flat list of project files into the sidebar's folder tree. */

import type { FileEntry, Moving } from "./types";

export interface FolderNode {
  name: string;
  /** Path from the project root, without a trailing slash. */
  path: string;
  folders: FolderNode[];
  files: FileEntry[];
  /** Files in this folder and everything beneath it. */
  count: number;
}

const byName = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });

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
 * `folders` are listed whether or not they hold a file.
 */
export function buildTree(files: readonly FileEntry[], folders: readonly string[] = []): FolderNode {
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

  for (const file of files) folder(folderOf(file.relPath)).files.push(file);
  for (const path of folders) folder(path);

  const finish = (node: FolderNode): number => {
    node.folders.sort((a, b) => byName.compare(a.name, b.name));
    node.files.sort((a, b) => byName.compare(a.relPath, b.relPath));
    node.count = node.files.length + node.folders.reduce((n, f) => n + finish(f), 0);
    return node.count;
  };
  finish(root);
  return root;
}

/**
 * Files matching a filter typed in the sidebar. Every term must appear in the
 * path; matches in the file name rank above matches in a folder name.
 */
export function filterFiles(files: readonly FileEntry[], query: string): FileEntry[] {
  const terms = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (!terms.length) return [...files];
  const scored: Array<{ file: FileEntry; score: number }> = [];
  for (const file of files) {
    const path = file.relPath.toLowerCase();
    const name = path.slice(path.lastIndexOf("/") + 1);
    if (!terms.every((t) => path.includes(t))) continue;
    const inName = terms.filter((t) => name.includes(t)).length;
    const prefix = name.startsWith(terms[0]) ? 1 : 0;
    scored.push({ file, score: inName * 2 + prefix });
  }
  return scored
    .sort((a, b) => b.score - a.score || byName.compare(a.file.relPath, b.file.relPath))
    .map((s) => s.file);
}
