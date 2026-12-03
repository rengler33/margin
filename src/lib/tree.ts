/** Turning a flat list of project files into the sidebar's folder tree. */

import type { FileEntry } from "./types";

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

/** Build the tree. Folders sort before files; both sort naturally by name. */
export function buildTree(files: readonly FileEntry[]): FolderNode {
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
    const cut = file.relPath.lastIndexOf("/");
    folder(cut === -1 ? "" : file.relPath.slice(0, cut)).files.push(file);
  }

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
