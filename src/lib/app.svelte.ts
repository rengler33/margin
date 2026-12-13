/** Window-level state for the main window. */

import { backend } from "./ipc";
import { visited } from "./gotofile";
import { fileToResume, rememberedFile, rememberFile } from "./lastfile";
import { applyTheme, applyThemeSoon, DEFAULT_THEME, parseLooks, parseTheme, type Look, type Theme } from "./theme";
import type { Checkpoint } from "./review/checkpoints";
import { emptyTrail, peek, step, visit, type Direction, type Trail } from "./trail";
import { folderOf, movedPath, withParents } from "./tree";
import type {
  AgentState,
  DiffStyle,
  FileDiff,
  FileDoc,
  FileEntry,
  Mode,
  Moving,
  NewEntry,
  ProjectState,
  ReadingSettings,
  Review,
  RevisionInfo,
  ThreadInfo,
  ThreadPlace,
  Timeline,
  UnreadInfo,
} from "./types";

/** What the chrome needs to know about the document in the editor. */
export interface DocInfo {
  fileId: number;
  relPath: string;
  revision: RevisionInfo;
  unread: UnreadInfo | null;
}

export const docInfo = (doc: FileDoc): DocInfo => ({
  fileId: doc.fileId,
  relPath: doc.relPath,
  revision: doc.revision,
  unread: doc.unread,
});

export const DEFAULT_READING: ReadingSettings = {
  font: "serif",
  size: 18,
  width: 680,
  lineHeight: 1.6,
  sourceFont: "jetbrains",
  sourceSize: 13.5,
  wrapCode: true,
};

export const READING_LIMITS = {
  size: { min: 14, max: 26, step: 1 },
  sourceSize: { min: 11, max: 18, step: 0.5 },
  widths: [
    { label: "Narrow", value: 560 },
    { label: "Medium", value: 680 },
    { label: "Wide", value: 820 },
  ],
  lineHeights: [
    { label: "Tight", value: 1.45 },
    { label: "Normal", value: 1.6 },
    { label: "Relaxed", value: 1.8 },
  ],
} as const;

/** How wide the two side panels are, and may be dragged to. */
export const PANELS = {
  sidebar: { standard: 264, min: 200, max: 480 },
  inspector: { standard: 320, min: 260, max: 520 },
  /** What the document is always left with. */
  document: 360,
} as const;

class App {
  project = $state<ProjectState | null>(null);
  selectedId = $state<number | null>(null);
  mode = $state<Mode>("read");
  sidebar = $state(true);
  inspector = $state(false);
  reading = $state<ReadingSettings>({ ...DEFAULT_READING });
  /** The window's colours; see theme.ts. */
  theme = $state<Theme>(DEFAULT_THEME);
  /** Themes saved to come back to, in the colour editor. */
  looks = $state<Look[]>([]);
  /** The stored theme as last read or written, so a save coming back from
   * the backend doesn't undo a change made since. */
  private storedTheme: string | undefined;
  /** The document currently loaded in the editor. */
  doc = $state<DocInfo | null>(null);
  /** The comparison being reviewed, when the window is in review. */
  review = $state<Review | null>(null);
  diffStyle = $state<DiffStyle>("redline");
  /** The loaded result of `review`. */
  diff = $state<FileDiff | null>(null);
  /** History of the selected file. */
  timeline = $state<Timeline | null>(null);
  /** Threads on the selected file, resolved ones included. */
  threads = $state<ThreadInfo[]>([]);
  /** Where each open thread's text is now; `null` when it can't be found. */
  places = $state<Record<number, ThreadPlace | null>>({});
  activeThread = $state<number | null>(null);
  /** The project's agent, its session and its runs; `null` until loaded. */
  agent = $state<AgentState | null>(null);
  /** "Start from an Existing Session" is being chosen. */
  choosingSession = $state(false);
  inspectorTab = $state<"threads" | "changes" | "history">("threads");
  /** The checkpoint of the selected file being looked at in place of the
   * live document: a revision the file was at, or a commit of it. `null` is
   * the present. */
  asOf = $state<Checkpoint | null>(null);
  /** The document is scrolled away from its top. */
  scrolled = $state(false);
  /** Why the selected file couldn't be shown, if it couldn't. */
  loadError = $state<string | null>(null);
  error = $state<string | null>(null);
  /** Folder paths the user has collapsed in the sidebar. */
  collapsed = $state<Set<string>>(new Set());
  /** Folders with no markdown in them start closed; these have been opened. */
  opened = $state<Set<string>>(new Set());
  /** The sidebar lists the folders with no markdown in them too. */
  allFolders = $state(false);
  /** The sidebar lists the files that aren't markdown too. */
  allFiles = $state(false);
  /** Edit and Raw take vim keys (spec 009). */
  vim = $state(false);
  /** Folders made in this window. They are listed although they hold no
   * markdown yet: otherwise they would vanish as they were made. */
  made = $state<Set<string>>(new Set());
  /** The file or folder being named in the sidebar. */
  naming = $state<NewEntry | null>(null);

  sidebarWidth = $state<number>(PANELS.sidebar.standard);
  inspectorWidth = $state<number>(PANELS.inspector.standard);

  /** The reader has put the panel away during this review. A review opens
   * the panel, since that is where a comparison is chosen, but it can be
   * hidden like any other time; the next review opens it again. */
  panelHiddenInReview = $state(false);
  /** The project was opened with no file to go back to, as one is the first
   * time: both panels stay hidden, whatever their settings, until the
   * sidebar is asked for or a file is opened (spec 008). */
  starting = $state(false);
  /** The right-hand panel is on screen. Everything in it is about one file,
   * so with none open it isn't. */
  panelShown = $derived(
    this.review !== null ? !this.panelHiddenInReview : this.inspector && this.selectedId !== null,
  );
  /** The window is too narrow to show both side panels at once. */
  compact = $state(false);
  /** The sidebar is on screen: in a narrow window it yields to the panel on
   * the right, which is what the reader just asked for. */
  sidebarShown = $derived(this.sidebar && !this.starting && !(this.compact && this.panelShown));

  selected = $derived<FileEntry | null>(
    this.project?.files.find((f) => f.id === this.selectedId) ?? null,
  );
  unread = $derived<FileEntry[]>(this.project?.files.filter((f) => f.unread) ?? []);

  /** The documents visited in this window, for going back and forward. */
  private trail = $state.raw<Trail>(emptyTrail());
  /** The document Back would return to, if there is one. */
  backTarget = $derived<FileEntry | null>(this.destination("back"));
  forwardTarget = $derived<FileEntry | null>(this.destination("forward"));

  /** The files visited in this window, the latest first: what Go to File
   * lists before the rest. */
  recent = $state.raw<number[]>([]);

  /** The mode each file visited in this window was left in. A file comes
   * back in its own; one not opened before opens in Read (spec 008). */
  private modes = new Map<number, Mode>();

  private errorTimer: ReturnType<typeof setTimeout> | null = null;

  /** Load persisted preferences. */
  async loadSettings() {
    const stored = await backend.getSettings();
    this.applySetting("reading", stored.reading);
    this.applySetting("mode", stored.mode);
    this.applySetting("sidebar", stored.sidebar);
    this.applySetting("inspector", stored.inspector);
    this.applySetting("diffStyle", stored.diffStyle);
    this.applySetting("sidebarWidth", stored.sidebarWidth);
    this.applySetting("inspectorWidth", stored.inspectorWidth);
    this.applySetting("allFolders", stored.allFolders);
    this.applySetting("allFiles", stored.allFiles);
    this.applySetting("vim", stored.vim);
    this.applySetting("theme", stored.theme);
    this.applySetting("looks", stored.looks);
  }

  /** Load only the theme: all Welcome needs. */
  async loadTheme() {
    this.applySetting("theme", (await backend.getSettings()).theme);
  }

  /** Apply one stored setting; unknown or malformed values are ignored. */
  applySetting(key: string, value: string | undefined) {
    if (value === undefined) return;
    try {
      switch (key) {
        case "reading":
          this.reading = { ...DEFAULT_READING, ...JSON.parse(value) };
          break;
        case "mode":
          if (value === "read" || value === "live" || value === "source") this.mode = value;
          break;
        case "sidebar":
          this.sidebar = value === "true";
          break;
        case "inspector":
          this.inspector = value === "true";
          break;
        case "diffStyle":
          if (value === "redline" || value === "split" || value === "source") this.diffStyle = value;
          break;
        case "sidebarWidth":
          this.sidebarWidth = within(PANELS.sidebar, Number(value));
          break;
        case "inspectorWidth":
          this.inspectorWidth = within(PANELS.inspector, Number(value));
          break;
        case "allFolders":
          this.allFolders = value === "true";
          break;
        case "allFiles":
          this.allFiles = value === "true";
          break;
        case "vim":
          this.vim = value === "true";
          break;
        case "theme":
          if (value === this.storedTheme) break;
          this.storedTheme = value;
          this.theme = parseTheme(value);
          applyTheme(this.theme);
          break;
        case "looks":
          this.looks = parseLooks(value);
          break;
      }
    } catch {
      // A corrupt setting falls back to its default.
    }
  }

  private persist(key: string, value: string) {
    backend.setSetting(key, value).catch((e) => this.fail(e));
  }

  setMode(mode: Mode) {
    if (this.mode === mode) return;
    this.mode = mode;
    this.persist("mode", mode);
  }

  /** Drag a side panel to a width. `room` is what the window can spare it
   * once the other panel and the document have theirs. */
  resizePanel(panel: "sidebar" | "inspector", width: number, room = Infinity) {
    const fitted = within(PANELS[panel], Math.min(width, room));
    if (panel === "sidebar") this.sidebarWidth = fitted;
    else this.inspectorWidth = fitted;
  }

  /** Remember the panels' widths, once a drag has ended. */
  keepPanelWidths() {
    this.persist("sidebarWidth", String(this.sidebarWidth));
    this.persist("inspectorWidth", String(this.inspectorWidth));
  }

  /** Show the sidebar, to choose a file from: what Open a file does. */
  browse() {
    this.starting = false;
    if (this.sidebar) return;
    this.sidebar = true;
    this.persist("sidebar", "true");
  }

  toggleSidebar() {
    // Held back, not turned off: asking for it shows it.
    if (this.starting) return this.browse();
    if (this.sidebar && !this.sidebarShown) {
      // It is on, just crowded out: make room for it instead.
      if (this.panelShown) this.togglePanel();
      return;
    }
    this.sidebar = !this.sidebar;
    this.persist("sidebar", String(this.sidebar));
  }

  toggleInspector() {
    this.inspector = !this.inspector;
    this.persist("inspector", String(this.inspector));
  }

  /** Show or hide the right-hand panel, as its button does. During a review
   * that is for the review only: the setting kept is for the document. */
  togglePanel() {
    if (this.review !== null) this.panelHiddenInReview = !this.panelHiddenInReview;
    // With no file open there is no panel to show, and no button for it.
    else if (this.selectedId !== null) this.toggleInspector();
  }

  /** Show a thread in the panel (opening it if need be). */
  focusThread(id: number | null) {
    this.activeThread = id;
    if (id === null) return;
    // Threads are anchored in the document as it is now.
    this.asOf = null;
    this.inspectorTab = "threads";
    if (!this.inspector) this.toggleInspector();
  }

  /** Enter review. With no argument: what changed since the last read. */
  startReview(review: Review = { from: { type: "lastRead" }, to: { type: "now" } }) {
    this.asOf = null;
    this.review = review;
  }

  /** Which of the panel's tabs is showing. A comparison belongs to the
   * Changes tab and an old version to the History tab: choosing another tab
   * leaves it and returns to the document. */
  showTab(tab: App["inspectorTab"]) {
    if (tab !== "history") this.asOf = null;
    if (tab !== "changes" && this.review) {
      this.endReview();
      // A review shows the panel whether or not it was open; having picked
      // a tab, the reader means to keep looking at it.
      if (!this.inspector) this.toggleInspector();
    }
    this.inspectorTab = tab;
  }

  endReview() {
    this.review = null;
    this.panelHiddenInReview = false;
    this.diff = null;
  }

  /** The reader is finished with a comparison or an old version: back to
   * the document, and to its threads in the panel. */
  done() {
    this.endReview();
    this.asOf = null;
    this.inspectorTab = "threads";
  }

  setDiffStyle(style: DiffStyle) {
    this.diffStyle = style;
    this.persist("diffStyle", style);
  }

  setReading(patch: Partial<ReadingSettings>) {
    this.reading = { ...this.reading, ...patch };
    this.persist("reading", JSON.stringify(this.reading));
  }

  /** Show a theme while it is being chosen (during a drag), without keeping it. */
  previewTheme(theme: Theme) {
    this.theme = theme;
    applyThemeSoon(theme);
  }

  /** Show a theme and keep it, for every window. */
  saveTheme(theme: Theme) {
    this.theme = theme;
    applyTheme(theme);
    this.storedTheme = JSON.stringify(theme);
    this.persist("theme", this.storedTheme);
  }

  /** Keep the saved themes, for every window. */
  setLooks(looks: Look[]) {
    this.looks = looks;
    this.persist("looks", JSON.stringify(looks));
  }

  /** Adopt a project (newly opened, or refreshed after a change on disk). */
  setProject(project: ProjectState | null, restoreSelection = false) {
    const switched = project?.id !== this.project?.id;
    this.project = project;
    if (!project) {
      this.selectedId = null;
      return;
    }
    if (switched) {
      this.endReview();
      this.asOf = null;
      this.timeline = null;
      this.collapsed = new Set();
      this.opened = new Set();
      this.made = new Set();
      this.naming = null;
      this.selectedId = null;
      this.trail = emptyTrail();
      this.recent = [];
      this.modes.clear();
      this.agent = null;
      this.choosingSession = false;
      this.starting = false;
    }
    // The folder something was being named in has gone.
    const into = this.naming?.folder;
    if (into && !project.folders.includes(into)) this.naming = null;
    const open = project.files.find((f) => f.id === this.selectedId);
    if (open) {
      // Renamed or moved, it is still the file to come back to.
      if (rememberedFile(project.id) !== open.relPath) rememberFile(project.id, open.relPath);
      return;
    }
    // Nothing is open, or the open file is gone. Back to where the project
    // was left, if it was left anywhere; no file is chosen for the reader.
    const pick = fileToResume(project, restoreSelection ? rememberedFile(project.id) : null);
    this.selectedId = pick?.id ?? null;
    if (switched && !pick) this.starting = true;
  }

  /** Open a document the reader chose: from the sidebar, a link, history. */
  select(id: number) {
    this.trail = visit(this.trail, this.selectedId, id);
    this.show(id);
  }

  /** Step back or forward through the documents visited. */
  go(direction: Direction) {
    const next = step(this.trail, this.selectedId, direction, (id) => this.hasFile(id));
    if (!next) return;
    this.trail = next.trail;
    this.show(next.target);
  }

  private hasFile(id: number): boolean {
    return this.project?.files.some((f) => f.id === id) ?? false;
  }

  private destination(direction: Direction): FileEntry | null {
    const id = peek(this.trail, this.selectedId, direction, (id) => this.hasFile(id));
    return this.project?.files.find((f) => f.id === id) ?? null;
  }

  private show(id: number) {
    if (id !== this.selectedId) {
      this.endReview();
      this.activeThread = null;
      this.asOf = null;
      // A file is read before it is edited: a new one opens in Read, and
      // one being gone back to in the mode it was left in.
      if (this.selectedId !== null) this.modes.set(this.selectedId, this.mode);
      this.setMode(this.modes.get(id) ?? "read");
    }
    this.recent = visited(this.recent, this.selectedId, id);
    this.selectedId = id;
    this.starting = false;
    const file = this.project?.files.find((f) => f.id === id);
    if (this.project && file) rememberFile(this.project.id, file.relPath);
  }

  /** Whether a folder's contents are put away. One with markdown in it is
   * open until closed; one without is closed until opened. */
  folderClosed(path: string, bare: boolean): boolean {
    return bare ? !this.opened.has(path) : this.collapsed.has(path);
  }

  toggleFolder(path: string, bare = false) {
    const next = new Set(bare ? this.opened : this.collapsed);
    if (!next.delete(path)) next.add(path);
    if (bare) this.opened = next;
    else this.collapsed = next;
  }

  /** Open a folder and every folder it is inside, whatever is in them. */
  openFolder(path: string) {
    const collapsed = new Set(this.collapsed);
    const opened = new Set(this.opened);
    for (const folder of withParents(path)) {
      collapsed.delete(folder);
      opened.add(folder);
    }
    this.collapsed = collapsed;
    this.opened = opened;
  }

  /** Close every folder listed, and every folder inside them. */
  collapseFolders(paths: readonly string[]) {
    this.collapsed = new Set(paths);
    this.opened = new Set();
  }

  toggleAllFolders() {
    this.allFolders = !this.allFolders;
    this.persist("allFolders", String(this.allFolders));
  }

  toggleAllFiles() {
    this.allFiles = !this.allFiles;
    this.persist("allFiles", String(this.allFiles));
  }

  toggleVim() {
    this.vim = !this.vim;
    this.persist("vim", String(this.vim));
  }

  /** Wrap long lines of code, or scroll their blocks sideways (spec 011). */
  toggleCodeWrap() {
    this.setReading({ wrapCode: !this.reading.wrapCode });
  }

  /** Start naming a new file or folder in the sidebar. With no folder
   * given it goes beside the open document. */
  startNew(kind: NewEntry["kind"], folder?: string) {
    if (this.project?.kind !== "folder") return;
    const into = folder ?? folderOf(this.selected?.relPath ?? "");
    if (this.starting) this.browse();
    // Twice, when it is on but crowded out by the panel on the right.
    if (!this.sidebar) this.toggleSidebar();
    if (!this.sidebarShown) this.toggleSidebar();
    this.openFolder(into);
    this.naming = { kind, folder: into };
  }

  /** Make what is being named. Resolves to the new file's id (`null` for a
   * folder); rejects with the reason if it couldn't be made, and the naming
   * goes on. */
  async create(name: string): Promise<number | null> {
    const entry = this.naming;
    if (!entry) return null;
    if (entry.kind === "folder") {
      const path = await backend.createFolder(entry.folder, name);
      this.made = new Set(this.made).add(path);
      this.naming = null;
      this.setProject(await backend.currentProject());
      return null;
    }
    const id = await backend.createFile(entry.folder, name);
    this.naming = null;
    this.setProject(await backend.currentProject());
    this.select(id);
    return id;
  }

  /** Move a file or folder into another folder (`""`: the top of the
   * project), which opens to show it there. Rejects with the reason if it
   * couldn't be moved. */
  async move(item: Moving, into: string) {
    const to =
      item.type === "file"
        ? await backend.moveFile(item.id, into)
        : await backend.moveFolder(item.path, into);
    if (item.type === "folder") {
      // Its folders stay open or closed, and listed, where they are now.
      const carry = (paths: Set<string>) =>
        new Set([...paths].map((path) => movedPath(path, item.path, to) ?? path));
      this.collapsed = carry(this.collapsed);
      this.opened = carry(this.opened);
      this.made = carry(this.made);
    }
    this.openFolder(into);
    this.setProject(await backend.currentProject());
  }

  /** Show an error briefly. */
  fail(error: unknown) {
    this.error = error instanceof Error ? error.message : String(error);
    if (this.errorTimer) clearTimeout(this.errorTimer);
    this.errorTimer = setTimeout(() => (this.error = null), 6000);
  }

  dismissError() {
    this.error = null;
  }
}

/** `width` held inside a panel's limits; its standard width if it isn't a number. */
function within(limits: { standard: number; min: number; max: number }, width: number): number {
  if (!Number.isFinite(width)) return limits.standard;
  return Math.round(Math.min(limits.max, Math.max(limits.min, width)));
}

export const app = new App();
