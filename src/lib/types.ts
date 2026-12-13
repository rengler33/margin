// Mirrors crates/margin-core/src/model.rs. Keep the two in step.

/** `agent` is only ever a comment's author: something ran the `margin`
 * command outside one of Margin's runs, so nothing proves who it was. */
export type AuthorKind = "user" | "ai" | "git" | "external" | "agent";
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
  /** Every folder in the project, as paths from its root: those with no
   * markdown in them too. */
  folders: string[];
  /** Every file that isn't markdown, likewise. They have no history and no
   * id: the sidebar can list them, and the system opens them. */
  otherFiles: string[];
  git: GitInfo | null;
  revisionCount: number;
}

/** Something in the sidebar that a menu can be for. `other` is a file that
 * isn't markdown; `project` is the list itself, its empty part; `add` is
 * the + button by its heading. */
export type TreeItem =
  | { type: "file"; id: number }
  | { type: "folder"; path: string }
  | { type: "other"; path: string }
  | { type: "project" }
  | { type: "add" };

/** A file or folder being dragged in the sidebar, to move it. A file is
 * known by its path too, to tell where it is. */
export type Moving = { type: "file"; id: number; path: string } | { type: "folder"; path: string };

/** A file or folder being named in the sidebar, before it is made. `folder`
 * is where it goes: a path from the project's root, `""` for the root. */
export interface NewEntry {
  kind: "file" | "folder";
  folder: string;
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

/** A file you edited, in any project, or opened on its own. */
export interface RecentFile {
  name: string;
  path: string;
  displayFolder: string;
  projectId: string;
  projectPath: string;
  projectKind: ProjectKind;
  relPath: string;
  at: number;
  unread: boolean;
  /** Opened on its own and no longer where it was: offer Relink. */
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
  /** Long lines in code blocks wrap. Off, a block scrolls sideways (spec 011). */
  wrapCode: boolean;
}

// ── Review ───────────────────────────────────────────────────────────────────

export type Point =
  | { type: "lastRead" }
  | { type: "now" }
  | { type: "revision"; id: number }
  | { type: "commit"; id: string }
  /** The file just before a commit; with `commit`, what that commit changed. */
  | { type: "beforeCommit"; id: string };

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
  /** The commit listed just before the file as first seen, when the file was
   * exactly as committed there: the History tab lists it in First seen's place. */
  baselineCommit: string | null;
}

export type DiffStyle = "redline" | "split" | "source";

export interface Review {
  from: Point;
  to: Point;
}

// ── Threads ──────────────────────────────────────────────────────────────────

export type ThreadKind = "question" | "changeRequest" | "note";
export type ThreadStatus = "open" | "resolved";

/** The edits an agent made in the run that ended with a comment. */
export interface CommentChanges {
  count: number;
  /** The revision before the run's first edit. */
  fromRev: number | null;
  /** The run's last edit. */
  toRev: number;
}

export interface CommentInfo {
  id: number;
  authorKind: AuthorKind;
  /** The agent's name, for `ai` comments. */
  authorName: string | null;
  body: string;
  createdAt: number;
  changes: CommentChanges | null;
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

// ── Agents ───────────────────────────────────────────────────────────────────

export interface AgentInfo {
  /** Stable id: `claude-code`. */
  id: string;
  /** The name on bylines and buttons: "Claude". */
  name: string;
  installed: boolean;
  installHint: string;
  /** It can start from a copy of one of its own sessions. */
  canFork: boolean;
}

/** Margin's own session with one agent in one project. */
export interface SessionInfo {
  started: boolean;
  conversations: number;
  updatedAt: number | null;
  /** The next run starts from a copy of one of the agent's own sessions. */
  startsFromCopy: boolean;
}

export type RunStatus = "queued" | "running" | "done" | "failed" | "stopped";

/** One Send: some threads handed to an agent. */
export interface RunInfo {
  id: number;
  agent: string;
  threadIds: number[];
  status: RunStatus;
  /** What the agent is doing right now ("Reading auth-redesign.md"). */
  progress: string | null;
  /** Why it failed, in one line. */
  error: string | null;
  queuedAt: number;
  startedAt: number | null;
  endedAt: number | null;
}

/** Everything the Threads tab shows about agents for the open project. */
export interface AgentState {
  /** The agent this project uses. */
  agent: AgentInfo;
  agents: AgentInfo[];
  defaultAgent: string;
  session: SessionInfo;
  /** Runs waiting or working, and the last run of each thread. */
  runs: RunInfo[];
}

/** Which of the agent's own sessions: the ones in the project's folder and
 * the folders under it, or the ones in every other. */
export type SessionScope = "project" | "elsewhere";

/** One of the agent's own sessions, for "Start from an Existing Session". */
export interface ExternalSession {
  id: string;
  /** Its first prompt. */
  title: string;
  lastUsedAt: number;
  messages: number;
  /** The folder it was used in (`~/code/other`), when that isn't the project's
   * own: a folder under it, or one somewhere else. */
  folder: string | null;
}
