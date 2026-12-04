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

// ── Review ───────────────────────────────────────────────────────────────────

export type Point =
  | { type: "lastRead" }
  | { type: "now" }
  | { type: "revision"; id: number }
  | { type: "commit"; id: string };

export interface CommitInfo {
  id: string;
  author: string;
  at: number;
  summary: string;
  aiAssisted: boolean;
}

export interface PointInfo {
  point: Point;
  at: number | null;
  revision: RevisionInfo | null;
  commit: CommitInfo | null;
}

export interface HunkAuthor {
  kind: AuthorKind;
  name: string | null;
  revisionId: number;
  turnId: number;
  at: number;
}

/** Zero-based, half-open line ranges; line `n` is the editor's line `n + 1`. */
export interface HunkRef {
  oldStart: number;
  oldLines: number;
  newStart: number;
  newLines: number;
}

export interface Hunk extends HunkRef {
  wordsAdded: number;
  wordsRemoved: number;
  author: HunkAuthor | null;
  section: string | null;
}

export interface DiffStats {
  changes: number;
  wordsAdded: number;
  wordsRemoved: number;
}

export interface FileDiff {
  fileId: number;
  relPath: string;
  from: PointInfo;
  to: PointInfo;
  old: string;
  new: string;
  hunks: Hunk[];
  stats: DiffStats;
  canKeep: boolean;
  canRevert: boolean;
}

export interface TurnInfo {
  id: number;
  fileId: number;
  relPath: string;
  authorKind: AuthorKind;
  authorName: string | null;
  startedAt: number;
  endedAt: number;
  parentRev: number | null;
  lastRev: number;
  revisions: number;
  baseline: boolean;
  gitCommit: string | null;
  aiAssisted: boolean;
  changes: number;
  wordsAdded: number;
  wordsRemoved: number;
  sections: string[];
}

export type TimelineEntry = ({ type: "turn" } & TurnInfo) | ({ type: "commit" } & CommitInfo);

export interface Timeline {
  entries: TimelineEntry[];
  readRev: number | null;
  currentRev: number;
  revisionCount: number;
}

export type DiffStyle = "redline" | "split" | "source";

export interface Review {
  from: Point;
  to: Point;
}

// ── Threads ──────────────────────────────────────────────────────────────────

export type ThreadKind = "question" | "changeRequest" | "note";
export type ThreadStatus = "open" | "resolved";

export interface CommentInfo {
  id: number;
  authorKind: AuthorKind;
  body: string;
  createdAt: number;
}

export interface ThreadInfo {
  id: number;
  fileId: number;
  kind: ThreadKind;
  status: ThreadStatus;
  quote: string;
  prefix: string;
  suffix: string;
  offsetHint: number;
  createdRev: number | null;
  createdAt: number;
  comments: CommentInfo[];
}

export interface NewThread {
  kind: ThreadKind;
  quote: string;
  prefix: string;
  suffix: string;
  offsetHint: number;
  body: string;
}

/** Where a thread's text currently is in the open document. */
export interface ThreadPlace {
  from: number;
  to: number;
  /** One-based line numbers. */
  lineFrom: number;
  lineTo: number;
  /** The heading it sits under. */
  section: string | null;
  /** False when the text was edited since the thread was made. */
  exact: boolean;
}
