/**
 * The bridge to the Rust core.
 *
 * Components talk to `backend`, never to Tauri directly. Outside Tauri (the
 * Vite dev server in a browser, UI tests) an in-memory mock stands in so the
 * whole interface can be exercised without the desktop shell.
 */

import type {
  AgentState,
  CommitInfo,
  ExternalSession,
  FileDiff,
  FileDoc,
  HunkRef,
  NewThread,
  Platform,
  Point,
  ProjectState,
  RecentFile,
  RecentProject,
  RunInfo,
  SaveOutcome,
  SessionScope,
  ThreadInfo,
  ThreadStatus,
  Timeline,
  TreeItem,
  TurnInfo,
} from "./types";

export type Unlisten = () => void;

export interface Backend {
  /** Which window this is. */
  readonly view: "welcome" | "main";
  readonly platform: Platform;
  /** True when running without the desktop shell. */
  readonly mock: boolean;

  recentProjects(): Promise<RecentProject[]>;
  /** Files you edited in any project, or opened on their own; most recent first. */
  recentFiles(): Promise<RecentFile[]>;
  openProject(path: string): Promise<ProjectState>;
  pickProjectFolder(): Promise<ProjectState | null>;
  pickSingleFile(): Promise<ProjectState | null>;
  currentProject(): Promise<ProjectState | null>;
  closeProject(): Promise<void>;
  relinkProject(id: string): Promise<boolean>;
  forgetProject(id: string): Promise<void>;
  /** Leave a project out of the recent lists until it is next opened; its
   * history stays. */
  removeRecentProject(id: string): Promise<void>;
  /** Leave a file (its absolute path) out of Recent files until it is
   * edited, or opened on its own, again. */
  removeRecentFile(path: string): Promise<void>;

  /** Make an empty markdown file called `name` in one of the project's
   * folders (`""` is its root); a name with no markdown extension gets
   * `.md`. Resolves to the new file's id; rejects with the reason, in
   * words, if it can't be made. */
  createFile(folder: string, name: string): Promise<number>;
  /** Make an empty folder likewise. Resolves to its path from the root. */
  createFolder(folder: string, name: string): Promise<string>;
  /** Move a markdown file into a folder (`""` is the top of the project),
   * keeping its history. Resolves to its new path from the root. */
  moveFile(fileId: number, into: string): Promise<string>;
  /** Move a folder and everything in it likewise. */
  moveFolder(path: string, into: string): Promise<string>;
  /** Move a markdown file to the Trash (the Recycle Bin on Windows). Its
   * history stays. The sidebar's Move to Trash comes back as a `tree:trash`
   * event carrying the file's id. */
  trashFile(fileId: number): Promise<void>;

  readFile(fileId: number): Promise<FileDoc>;
  saveFile(fileId: number, content: string, baseHash: string): Promise<SaveOutcome>;
  markRead(fileId: number): Promise<void>;

  fileTimeline(fileId: number): Promise<Timeline>;
  projectTimeline(limit: number, query: string | null): Promise<TurnInfo[]>;
  projectCommits(limit: number): Promise<CommitInfo[]>;
  contentAt(fileId: number, point: Point): Promise<string>;
  fileDiff(fileId: number, from: Point, to: Point): Promise<FileDiff>;
  /** Accept one change into the read baseline; returns the diff afterwards. */
  keepChange(fileId: number, hunk: HunkRef): Promise<FileDiff>;
  /** Undo one change on disk; returns the diff afterwards. */
  revertChange(fileId: number, from: Point, hunk: HunkRef): Promise<FileDiff>;
  restoreVersion(fileId: number, point: Point): Promise<FileDoc>;

  listThreads(fileId: number): Promise<ThreadInfo[]>;
  createThread(fileId: number, thread: NewThread): Promise<ThreadInfo>;
  replyThread(threadId: number, body: string): Promise<ThreadInfo>;
  setThreadStatus(threadId: number, status: ThreadStatus): Promise<ThreadInfo>;
  deleteThread(threadId: number): Promise<void>;
  /** Tell the engine where each thread's text was found: [threadId, offset]. */
  rememberAnchors(fileId: number, found: Array<[number, number]>): Promise<void>;

  /** The project's agent, its session and its runs. */
  agentState(): Promise<AgentState>;
  /** Queue one run for these threads (open, not notes, on one file). */
  sendThreads(threadIds: number[]): Promise<RunInfo>;
  stopRun(runId: number): Promise<void>;
  /** Forget the session; the next Send starts a fresh one. */
  newAgentSession(): Promise<void>;
  /** The agent's own sessions, newest first: the ones in this project's
   * folder, or the ones in every other. */
  agentSessions(scope: SessionScope): Promise<ExternalSession[]>;
  /** Make the next Send start from a copy of one of them. */
  startFromSession(sessionId: string): Promise<void>;
  setProjectAgent(agent: string): Promise<void>;
  setDefaultAgent(agent: string): Promise<void>;

  getSettings(): Promise<Record<string, string>>;
  setSetting(key: string, value: string): Promise<void>;

  on<T>(event: string, handler: (payload: T) => void): Promise<Unlisten>;
  /** Files or folders dropped on the window. */
  onDrop(handler: (paths: string[]) => void, onHover: (over: boolean) => void): Promise<Unlisten>;
  /** Runs before the window closes; the close waits for it. */
  onCloseRequested(handler: () => Promise<void>): Promise<Unlisten>;
  openExternal(url: string): Promise<void>;
  /** Open one of the project's files that isn't markdown (its path from
   * the root) in the application the system has for it. */
  openOtherFile(path: string): Promise<void>;
  /** Show the right-click menu for something in the sidebar, at the
   * pointer: New File, New Folder, Reveal in Finder (or what the platform
   * calls it), and for the list itself, Show All Folders. Choosing New File
   * or New Folder comes back as a `tree:new` event carrying a `NewEntry`.
   * Resolves when the menu has closed, where the platform waits for that. */
  treeMenu(item: TreeItem): Promise<void>;
  /** A URL the web view can load for a file on disk, or `null`. */
  assetUrl(absolutePath: string): string | null;
  /** Record an unexpected error where a bug report can find it. */
  reportError(message: string): void;
  /** Hand over the startup trace, when the app was asked to keep one. */
  reportStartup?(marks: Array<[string, number]>): void;
}

declare global {
  interface Window {
    __MARGIN__?: { platform: Platform; trace?: boolean };
    __TAURI_INTERNALS__?: unknown;
  }
}

async function tauriBackend(): Promise<Backend> {
  const [{ invoke, convertFileSrc }, { listen }, { getCurrentWindow }, { getCurrentWebview }, opener] =
    await Promise.all([
      import("@tauri-apps/api/core"),
      import("@tauri-apps/api/event"),
      import("@tauri-apps/api/window"),
      import("@tauri-apps/api/webview"),
      import("@tauri-apps/plugin-opener"),
    ]);
  const window_ = getCurrentWindow();

  return {
    view: window_.label === "welcome" ? "welcome" : "main",
    platform: window.__MARGIN__?.platform ?? "macos",
    mock: false,

    recentProjects: () => invoke("recent_projects"),
    recentFiles: () => invoke("recent_files"),
    openProject: (path) => invoke("open_project", { path }),
    pickProjectFolder: () => invoke("pick_project_folder"),
    pickSingleFile: () => invoke("pick_single_file"),
    currentProject: () => invoke("current_project"),
    closeProject: () => invoke("close_project"),
    relinkProject: (id) => invoke("relink_project", { id }),
    forgetProject: (id) => invoke("forget_project", { id }),
    removeRecentProject: (id) => invoke("remove_recent_project", { id }),
    removeRecentFile: (path) => invoke("remove_recent_file", { path }),

    createFile: (folder, name) => invoke("create_file", { folder, name }),
    createFolder: (folder, name) => invoke("create_folder", { folder, name }),
    moveFile: (fileId, into) => invoke("move_file", { fileId, into }),
    moveFolder: (path, into) => invoke("move_folder", { path, into }),
    trashFile: (fileId) => invoke("trash_file", { fileId }),

    readFile: (fileId) => invoke("read_file", { fileId }),
    saveFile: (fileId, content, baseHash) => invoke("save_file", { fileId, content, baseHash }),
    markRead: (fileId) => invoke("mark_read", { fileId }),

    fileTimeline: (fileId) => invoke("file_timeline", { fileId }),
    projectTimeline: (limit, query) => invoke("project_timeline", { limit, query }),
    projectCommits: (limit) => invoke("project_commits", { limit }),
    contentAt: (fileId, point) => invoke("content_at", { fileId, point }),
    fileDiff: (fileId, from, to) => invoke("file_diff", { fileId, from, to }),
    keepChange: (fileId, hunk) => invoke("keep_change", { fileId, hunk }),
    revertChange: (fileId, from, hunk) => invoke("revert_change", { fileId, from, hunk }),
    restoreVersion: (fileId, point) => invoke("restore_version", { fileId, point }),

    listThreads: (fileId) => invoke("list_threads", { fileId }),
    createThread: (fileId, thread) => invoke("create_thread", { fileId, thread }),
    replyThread: (threadId, body) => invoke("reply_thread", { threadId, body }),
    setThreadStatus: (threadId, status) => invoke("set_thread_status", { threadId, status }),
    deleteThread: (threadId) => invoke("delete_thread", { threadId }),
    rememberAnchors: (fileId, found) => invoke("remember_anchors", { fileId, found }),

    agentState: () => invoke("agent_state"),
    sendThreads: (threadIds) => invoke("send_threads", { threadIds }),
    stopRun: (runId) => invoke("stop_run", { runId }),
    newAgentSession: () => invoke("new_agent_session"),
    agentSessions: (scope) => invoke("agent_sessions", { scope }),
    startFromSession: (sessionId) => invoke("start_from_session", { sessionId }),
    setProjectAgent: (agent) => invoke("set_project_agent", { agent }),
    setDefaultAgent: (agent) => invoke("set_default_agent", { agent }),

    getSettings: () => invoke("get_settings"),
    setSetting: (key, value) => invoke("set_setting", { key, value }),

    on: (event, handler) => listen(event, (e) => handler(e.payload as never)),
    onDrop: (handler, onHover) =>
      getCurrentWebview().onDragDropEvent((event) => {
        const payload = event.payload;
        if (payload.type === "enter" || payload.type === "over") onHover(true);
        else onHover(false);
        if (payload.type === "drop" && payload.paths.length) handler(payload.paths);
      }),
    onCloseRequested: (handler) =>
      window_.onCloseRequested(async () => {
        // Never let a failed save trap the user in a window that won't close.
        await Promise.race([handler().catch(() => {}), new Promise((r) => setTimeout(r, 3000))]);
      }),
    openExternal: (url) => opener.openUrl(url),
    openOtherFile: (path) => invoke("open_other_file", { path }),
    treeMenu: (item) => invoke("tree_menu", { item }),
    assetUrl: (path) => convertFileSrc(path),
    reportError: (message) => void invoke("report_error", { message }).catch(() => {}),
    reportStartup: window.__MARGIN__?.trace
      ? (marks) => void invoke("startup_trace", { marks }).catch(() => {})
      : undefined,
  };
}

export let backend: Backend;

/** Resolve the backend. Call once, before mounting the app. */
export async function connect(): Promise<Backend> {
  if (window.__TAURI_INTERNALS__) {
    backend = await tauriBackend();
  } else {
    const { mockBackend } = await import("./mock");
    backend = mockBackend();
  }
  return backend;
}
