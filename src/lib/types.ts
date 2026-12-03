// Mirrors crates/margin-core/src/model.rs. Keep the two in step.

export type AuthorKind = "user" | "ai" | "git" | "external";
export type ProjectKind = "folder" | "file";
export type GitStatus = "modified" | "untracked";
export type Mode = "read" | "live" | "source";
export type Platform = "macos" | "windows" | "linux";

export interface GitInfo {
  branch: string | null;
  head: string | null;
  uncommitted: number;
}

export interface FileEntry {
  id: number;
  relPath: string;
  unread: boolean;
  openThreads: number;
  gitStatus: GitStatus | null;
  lastAuthorKind: AuthorKind;
  lastAuthorName: string | null;
  lastChangedAt: number;
}

export interface ProjectState {
  id: string;
  name: string;
  path: string;
  displayPath: string;
  kind: ProjectKind;
  files: FileEntry[];
  git: GitInfo | null;
  revisionCount: number;
}

export interface RecentProject {
  id: string;
  name: string;
  path: string;
  displayPath: string;
  kind: ProjectKind;
  markdownFiles: number;
  unread: number;
  lastOpenedAt: number;
  missing: boolean;
}

export interface RevisionInfo {
  id: number;
  fileId: number;
  parentId: number | null;
  turnId: number;
  blobHash: string;
  authorKind: AuthorKind;
  authorName: string | null;
  createdAt: number;
  gitCommit: string | null;
  aiAssisted: boolean;
  baseline: boolean;
}

export interface AuthorSummary {
  kind: AuthorKind;
  name: string | null;
  turns: number;
}

export interface UnreadInfo {
  sinceRev: number | null;
  sinceAt: number | null;
  changes: number;
  wordsAdded: number;
  wordsRemoved: number;
  authors: AuthorSummary[];
}

export interface FileDoc {
  fileId: number;
  relPath: string;
  content: string;
  hash: string;
  revision: RevisionInfo;
  unread: UnreadInfo | null;
}

export type SaveOutcome =
  | { status: "saved"; hash: string; revision: RevisionInfo }
  | { status: "conflict"; disk: FileDoc };

export type FileChangeKind =
  | { type: "created" }
  | { type: "modified" }
  | { type: "deleted" }
  | { type: "renamed"; from: string };

export interface FileChange {
  fileId: number;
  relPath: string;
  kind: FileChangeKind;
  revision: RevisionInfo | null;
}

export type ReadingFont = "serif" | "sans" | "mono";
export type SourceFont = "jetbrains" | "system";

export interface ReadingSettings {
  font: ReadingFont;
  /** Body size in px. */
  size: number;
  /** Maximum line width in px. */
  width: number;
  lineHeight: number;
  sourceFont: SourceFont;
  sourceSize: number;
}
