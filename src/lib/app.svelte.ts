/** Window-level state for the main window. */

import { backend } from "./ipc";
import type { Checkpoint } from "./review/checkpoints";
import { emptyTrail, peek, step, visit, type Direction, type Trail } from "./trail";
import type {
  AgentState,
  DiffStyle,
  FileDiff,
  FileDoc,
  FileEntry,
  Mode,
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
  filter = $state("");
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

  sidebarWidth = $state<number>(PANELS.sidebar.standard);
  inspectorWidth = $state<number>(PANELS.inspector.standard);

  /** The reader has put the panel away during this review. A review opens
   * the panel, since that is where a comparison is chosen, but it can be
   * hidden like any other time; the next review opens it again. */
  panelHiddenInReview = $state(false);
  /** The right-hand panel is on screen. */
  panelShown = $derived(this.review !== null ? !this.panelHiddenInReview : this.inspector);
  /** The window is too narrow to show both side panels at once. */
  compact = $state(false);
  /** The sidebar is on screen: in a narrow window it yields to the panel on
   * the right, which is what the reader just asked for. */
  sidebarShown = $derived(this.sidebar && !(this.compact && this.panelShown));

  selected = $derived<FileEntry | null>(
    this.project?.files.find((f) => f.id === this.selectedId) ?? null,
  );
  unread = $derived<FileEntry[]>(this.project?.files.filter((f) => f.unread) ?? []);

  /** The documents visited in this window, for going back and forward. */
  private trail = $state.raw<Trail>(emptyTrail());
  /** The document Back would return to, if there is one. */
  backTarget = $derived<FileEntry | null>(this.destination("back"));
  forwardTarget = $derived<FileEntry | null>(this.destination("forward"));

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

  toggleSidebar() {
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
    else this.toggleInspector();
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
      this.filter = "";
      this.collapsed = new Set();
      this.selectedId = null;
      this.trail = emptyTrail();
      this.agent = null;
      this.choosingSession = false;
    }
    if (this.selectedId !== null && project.files.some((f) => f.id === this.selectedId)) return;
    // Nothing selected (or the selected file is gone): pick somewhere sensible.
    const files = project.files;
    const remembered = restoreSelection ? this.lastFile(project.id) : null;
    const pick =
      files.find((f) => f.relPath === remembered) ??
      files.find((f) => f.unread) ??
      files.find((f) => /^readme\.(md|markdown)$/i.test(f.relPath)) ??
      files[0];
    this.selectedId = pick?.id ?? null;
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
    }
    this.selectedId = id;
    const file = this.project?.files.find((f) => f.id === id);
    if (this.project && file) {
      try {
        localStorage.setItem(`margin:last-file:${this.project.id}`, file.relPath);
      } catch {
        // Remembering the last file is a nicety, not a requirement.
      }
    }
  }

  private lastFile(projectId: string): string | null {
    try {
      return localStorage.getItem(`margin:last-file:${projectId}`);
    } catch {
      return null;
    }
  }

  toggleFolder(path: string) {
    const next = new Set(this.collapsed);
    if (!next.delete(path)) next.add(path);
    this.collapsed = next;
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
