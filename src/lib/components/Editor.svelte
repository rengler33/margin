<script lang="ts">
  import { onMount, untrack } from "svelte";
  import type { EditorState } from "@codemirror/state";
  import { EditorView } from "@codemirror/view";

  import { app, docInfo } from "../app.svelte";
  import { backend } from "../ipc";
  import * as startup from "../startup";
  import { frontmatterLines } from "../markdown/frontmatter";
  import { sectionAt } from "../markdown/sections";
  import { resolveRelative } from "../format";
  import { rememberFolds, rememberedFolds } from "../folds";
  import { pageSelection } from "../editor/preview";
  import { changedLines, fromRaw } from "../editor/rawdoc";
  import { DocSession, type SessionHost } from "../editor/session";
  import { revealInCode } from "../editor/codescroll";
  import * as fold from "../editor/fold";
  import {
    createState,
    hasKeyboard,
    openFind,
    setChanged,
    setCodeWrap,
    setMode,
    setVim,
    takeKeyboard,
  } from "../editor/setup";
  import { tableMenu, type TableMenu as TableMenuRequest } from "../editor/tableedit";
  import { startInsert } from "../editor/vim";
  import { locate, makeSelector } from "../threads/anchor";
  import { setThreadMarks, threadClick, threadMarks, threadRanges, type ThreadMark } from "../threads/marks";
  import { threadPrompt } from "../threads/prompt";
  import type { FileDoc, ThreadKind, ThreadPlace } from "../types";
  import CommentPopover from "./CommentPopover.svelte";
  import TableMenu from "./TableMenu.svelte";
  import Icon from "./Icon.svelte";

  let pane = $state<HTMLDivElement>();
  let host = $state<HTMLDivElement>();
  let view: EditorView | undefined;
  /** Set once the editor exists, so effects wait for it. */
  let ready = $state(false);
  let session: DocSession | null = null;
  /** Bumped on every open so a slow load can't land on top of a newer one. */
  let generation = 0;
  /** Where each file was left, to come back to: how far down, and the cursor. */
  const leftAt = new Map<number, { scrollTop: number; anchor: number; head: number }>();

  /** A box in the pane's own coordinates. */
  interface Box {
    left: number;
    top: number;
    bottom: number;
    width: number;
  }
  /** The reader's current text selection, when there is one. */
  let selection = $state<{ from: number; to: number; box: Box } | null>(null);
  /** The selection a comment is being written about. */
  let composing = $state<{ from: number; to: number; quote: string; box: Box } | null>(null);

  const sessionHost: SessionHost = {
    save: (id, content, baseHash) => backend.saveFile(id, content, baseHash),
    read: (id) => backend.readFile(id),
    onSynced({ revision }) {
      if (app.doc?.fileId === revision.fileId) app.doc = { ...app.doc, revision };
      syncPlaces();
    },
    onMerged(doc) {
      if (app.doc?.fileId !== doc.fileId) return;
      app.doc = docInfo(doc);
      void markChanges(doc);
      // The text moved under the threads; find each one again.
      placeThreads();
    },
    onError: (message) => app.fail(message),
  };

  function followLink(href: string) {
    if (/^(https?:|mailto:)/i.test(href)) {
      backend.openExternal(href).catch((e) => app.fail(e));
      return;
    }
    if (href.startsWith("#") || !app.doc || !app.project) return;
    const target = resolveRelative(app.doc.relPath, href);
    const file = app.project.files.find((f) => f.relPath === target);
    if (file) app.select(file.id);
    else app.fail(`${target} isn't a markdown file in this project`);
  }

  /** Images are loaded from the project folder only, never the network. */
  function resolveImage(src: string, relPath: string | null): string | null {
    if (/^data:image\//i.test(src)) return src;
    if (/^[a-z][a-z0-9+.-]*:/i.test(src) || relPath === null || !app.project) return null;
    const project = app.project;
    const root = project.kind === "file" ? project.path.replace(/[\\/][^\\/]*$/, "") : project.path;
    return backend.assetUrl(`${root}/${resolveRelative(relPath, src)}`);
  }

  /** `relPath` is the file the text belongs to, for resolving what it links to. */
  const stateFor = (
    text: string,
    relPath: string | null = null,
    selection?: { anchor: number; head: number },
  ) =>
    createState({
      text,
      mode: app.mode,
      vim: app.vim,
      wrapCode: app.reading.wrapCode,
      selection,
      onEdit: () => session?.noteEdit(),
      onBlur: () => void session?.flush(),
      onSave: () => void session?.flush(),
      onLink: followLink,
      resolveImage: (src) => resolveImage(src, relPath),
      extra: [
        threadMarks,
        threadClick.of((id) => app.focusThread(id)),
        tableMenu.of(showTableMenu),
        fold.folding,
        EditorView.updateListener.of((update) => {
          if (fold.foldsChanged(update)) keepFolds();
        }),
      ],
    });

  /** The menu of a table's row or column, and where in the pane it is. */
  let tableMenuAt = $state<{ menu: TableMenuRequest; left: number; top: number } | null>(null);
  /** When the menu for which handle was last put away. */
  let tableMenuClosed = { label: "", at: 0 };

  function closeTableMenu() {
    if (tableMenuAt) tableMenuClosed = { label: tableMenuAt.menu.label, at: Date.now() };
    tableMenuAt = null;
  }

  /** Show a row's or a column's menu under its handle (spec 013). */
  function showTableMenu(menu: TableMenuRequest) {
    // The press on its handle that put the menu away is not one to open it.
    if (!pane || (tableMenuClosed.label === menu.label && Date.now() - tableMenuClosed.at < 300)) return;
    const frame = pane.getBoundingClientRect();
    const rules = menu.items.filter((item) => item.rule).length;
    const height = menu.items.length * 26 + rules * 9 + 12;
    const below = menu.anchor.bottom + 4 - frame.top;
    tableMenuAt = {
      menu,
      left: Math.max(8, Math.min(menu.anchor.left - frame.left, frame.width - 210)),
      top: below + height > frame.height - 8 ? Math.max(8, menu.anchor.top - 4 - height - frame.top) : below,
    };
  }

  /** What is stored of the open file's collapsed sections (spec 012). */
  let foldsKept = "[]";

  /** Store which sections are collapsed, if that has changed. Asked on
   * every edit while any are, since a heading is found again by its text. */
  function keepFolds() {
    const fileId = session?.fileId;
    if (!view || fileId === undefined) return;
    const folds = fold.foldKeys(view.state);
    const now = JSON.stringify(folds);
    if (now === foldsKept) return;
    foldsKept = now;
    rememberFolds(fileId, folds);
  }

  /**
   * Show another document. The keyboard stays in the document if that is
   * where it was, with the caret at the new document's cursor: left alone,
   * the page's caret is wherever the old document's lines were, which the
   * editor knows nothing of.
   */
  function show(state: EditorState, typing: boolean) {
    if (!view) return;
    // From the top. CodeMirror keeps what is on screen in place as it learns
    // the lines' heights, and would hold the new document to how far down
    // the old one was; `open` then scrolls to where this one was left.
    view.scrollDOM.scrollTop = 0;
    view.setState(state);
    // Not in Read, where there is nothing to type into.
    if (typing && state.facet(EditorView.editable) && !typingElsewhere()) takeKeyboard(view);
  }

  async function open(id: number | null) {
    if (!view) return;
    const mine = ++generation;
    selection = composing = null;
    const typing = hasKeyboard(view);

    const previous = session;
    session = null;
    if (previous) {
      const { anchor, head } = view.state.selection.main;
      leftAt.set(previous.fileId, { scrollTop: view.scrollDOM.scrollTop, anchor, head });
      await previous.flush();
      previous.dispose();
    }
    if (mine !== generation) return;

    app.threads = [];
    app.places = {};
    if (id === null) {
      app.doc = null;
      app.loadError = null;
      show(stateFor(""), typing);
      // Nothing to open is as far as startup goes.
      startup.finished();
      return;
    }

    let doc: FileDoc;
    try {
      doc = await backend.readFile(id);
    } catch (e) {
      if (mine !== generation) return;
      app.doc = null;
      app.loadError = e instanceof Error ? e.message : String(e);
      show(stateFor(""), typing);
      return;
    }
    if (mine !== generation) return;

    const left = leftAt.get(id);
    const state = fold.withFolds(stateFor(DocSession.textOf(doc), doc.relPath, left), rememberedFolds(id));
    foldsKept = JSON.stringify(fold.foldKeys(state));
    show(state, typing);
    startup.finished();
    session = new DocSession(view, id, doc, sessionHost);
    app.doc = docInfo(doc);
    app.loadError = null;

    const top = left?.scrollTop ?? 0;
    requestAnimationFrame(() => {
      if (mine === generation && view) view.scrollDOM.scrollTop = top;
    });
    await Promise.all([markChanges(doc), loadThreads(id)]);
  }

  /** Put a bar beside every line that differs from the last-read version. */
  async function markChanges(doc: FileDoc) {
    const mine = generation;
    let ranges: Array<{ from: number; to: number }> = [];
    const unread = doc.unread;
    if (unread?.sinceRev != null) {
      try {
        // The read baseline, which includes any changes already kept.
        const seen = await backend.contentAt(doc.fileId, { type: "lastRead" });
        const before = fromRaw(seen, "").text;
        if (mine !== generation || !view) return;
        // Whole lines, each stretch ending at its last line's own end.
        ranges = changedLines(before, view.state.doc.toString()).map((lines) => ({
          from: lines.fromB,
          to: Math.max(lines.fromB, lines.toB - 1),
        }));
      } catch {
        ranges = [];
      }
    }
    if (mine !== generation || !view) return;
    const kinds = new Set(unread?.authors.map((a) => a.kind));
    const author = kinds.size === 1 ? [...kinds][0] : "external";
    view.dispatch({ effects: setChanged.of({ ranges, author }) });
  }

  // ── Threads ───────────────────────────────────────────────────────────────

  async function loadThreads(fileId: number) {
    const mine = generation;
    try {
      const threads = await backend.listThreads(fileId);
      if (mine !== generation) return;
      app.threads = threads;
      placeThreads();
    } catch (e) {
      if (mine === generation) app.fail(e);
    }
  }

  /** Line numbers and section for a range of the open document. */
  function describe(from: number, to: number, exact: boolean): ThreadPlace {
    const doc = view!.state.doc;
    const first = doc.lineAt(from);
    const frontmatter = frontmatterLines(doc.sliceString(0, 70_000));
    const section = sectionAt((i) => doc.line(i + 1).text, first.number - 1, frontmatter);
    return { from, to, lineFrom: first.number, lineTo: doc.lineAt(to).number, section, exact };
  }

  /** Find every open thread's text in the document as it is now. */
  function placeThreads() {
    if (!view) return;
    const text = view.state.doc.toString();
    const marks: ThreadMark[] = [];
    const places: Record<number, ThreadPlace | null> = {};
    const moved: Array<[number, number]> = [];
    for (const thread of app.threads) {
      if (thread.status !== "open") continue;
      const anchor = locate(text, thread);
      places[thread.id] = anchor ? describe(anchor.from, anchor.to, anchor.exact) : null;
      if (!anchor) continue;
      marks.push({ id: thread.id, from: anchor.from, to: anchor.to, kind: thread.kind });
      if (anchor.from !== thread.offsetHint) moved.push([thread.id, anchor.from]);
    }
    app.places = places;
    showMarks(marks);
    const fileId = session?.fileId;
    if (moved.length && fileId !== undefined) {
      backend.rememberAnchors(fileId, moved).catch(() => {});
      for (const [id, offset] of moved) {
        const thread = app.threads.find((t) => t.id === id);
        if (thread) thread.offsetHint = offset;
      }
    }
  }

  function showMarks(marks: ThreadMark[]) {
    if (!view) return;
    const all = composing
      ? [...marks, { id: 0, from: composing.from, to: composing.to, kind: "draft" as ThreadKind }]
      : marks;
    view.dispatch({ effects: setThreadMarks.of({ marks: all, active: app.activeThread }) });
  }

  /** Marks as they stand, after edits have carried them along. */
  function currentMarks(): ThreadMark[] {
    if (!view) return [];
    const kinds = new Map(app.threads.map((t) => [t.id, t.kind]));
    return [...threadRanges(view.state)]
      .filter(([id]) => kinds.has(id))
      .map(([id, range]) => ({ id, ...range, kind: kinds.get(id)! }));
  }

  /** Refresh line numbers after an edit, without searching again. */
  function syncPlaces() {
    if (!view) return;
    const places = { ...app.places };
    for (const [id, range] of threadRanges(view.state)) {
      if (places[id]) places[id] = describe(range.from, range.to, places[id]!.exact);
    }
    app.places = places;
  }

  /** Scroll a thread's text into view. */
  export function showThread(id: number) {
    const range = view && threadRanges(view.state).get(id);
    if (!view || !range) return;
    // Out of a collapsed section first, if it is in one.
    view.dispatch({
      effects: [...fold.unfoldAt(view.state, range.from), EditorView.scrollIntoView(range.from, { y: "center" })],
    });
    revealInCode(view, range.from);
  }

  /** The text for "Copy as prompt" on an existing thread. */
  export function promptFor(id: number): string | null {
    const thread = app.threads.find((t) => t.id === id);
    if (!thread || !app.doc) return null;
    syncPlaces();
    const place = app.places[id];
    return threadPrompt({
      relPath: app.doc.relPath,
      kind: thread.kind,
      quote: thread.quote,
      lines: place ? { from: place.lineFrom, to: place.lineTo } : null,
      messages: thread.comments.map((c) => c.body),
    });
  }

  // Threads were added, resolved or removed: redraw the highlights.
  $effect(() => {
    const signature = app.threads.map((t) => `${t.id}:${t.status}`).join(",");
    void signature;
    if (ready) untrack(placeThreads);
  });
  $effect(() => {
    void app.activeThread;
    if (ready) untrack(() => showMarks(currentMarks()));
  });

  // ── Selection: formatting and commenting ──────────────────────────────────

  let dragging = false;
  let settle: ReturnType<typeof setTimeout>;

  function readSelection() {
    if (!view || !pane || composing || dragging) return;
    // Read from the page, not the editor: in a rendered table only the page
    // knows what is selected.
    const selected = pageSelection(view);
    if (!selected || !view.state.sliceDoc(selected.from, selected.to).trim()) {
      selection = null;
      return;
    }
    const { from, to, box: rect } = selected;
    const origin = pane.getBoundingClientRect();
    selection = {
      from,
      to,
      box: {
        left: rect.left - origin.left,
        top: rect.top - origin.top,
        bottom: rect.bottom - origin.top,
        width: rect.width,
      },
    };
  }

  function onSelectionChange() {
    clearTimeout(settle);
    settle = setTimeout(readSelection, 120);
  }

  /** Wrap the selection in a markdown mark, or unwrap it if it already is. */
  function wrap(mark: string) {
    if (!view || !selection) return;
    const { from, to } = selection;
    const doc = view.state.doc;
    const n = mark.length;
    const inside = doc.sliceString(from, to);
    if (inside.length >= 2 * n && inside.startsWith(mark) && inside.endsWith(mark)) {
      view.dispatch({
        changes: [
          { from, to: from + n },
          { from: to - n, to },
        ],
        selection: { anchor: from, head: to - 2 * n },
        userEvent: "input.format",
      });
    } else if (doc.sliceString(from - n, from) === mark && doc.sliceString(to, to + n) === mark) {
      view.dispatch({
        changes: [
          { from: from - n, to: from },
          { from: to, to: to + n },
        ],
        selection: { anchor: from - n, head: to - n },
        userEvent: "input.format",
      });
    } else {
      view.dispatch({
        changes: [
          { from, insert: mark },
          { from: to, insert: mark },
        ],
        selection: { anchor: from + n, head: to + n },
        userEvent: "input.format",
      });
    }
    view.focus();
  }

  /** Turn the selection into a link and leave the cursor where the URL goes. */
  function link() {
    if (!view || !selection) return;
    const { from, to } = selection;
    view.dispatch({
      changes: [
        { from, insert: "[" },
        { from: to, insert: "]()" },
      ],
      selection: { anchor: to + 3 },
      userEvent: "input.format",
    });
    view.focus();
    // The URL is typed next. With vim keys the selection was a visual one,
    // and what is typed would be taken for commands.
    startInsert(view);
    selection = null;
  }

  /** Start a comment on the selection. Returns false if there is none. */
  export function comment(): boolean {
    readSelection();
    if (!view || !selection) return false;
    const { from, to, box } = selection;
    composing = { from, to, box, quote: view.state.sliceDoc(from, to) };
    selection = null;
    showMarks(currentMarks());
    return true;
  }

  function cancelComment() {
    if (!composing) return;
    composing = null;
    showMarks(currentMarks());
  }

  async function submitComment(kind: ThreadKind, body: string) {
    const fileId = session?.fileId;
    if (!view || !composing || fileId === undefined) return;
    const selector = makeSelector(view.state.doc.toString(), composing.from, composing.to);
    try {
      const thread = await backend.createThread(fileId, { ...selector, kind, body });
      composing = null;
      app.threads = [...app.threads, thread];
      app.focusThread(thread.id);
    } catch (e) {
      app.fail(e);
    }
  }

  async function copyDraftPrompt(kind: ThreadKind, body: string) {
    if (!view || !composing || !app.doc) return;
    const doc = view.state.doc;
    const prompt = threadPrompt({
      relPath: app.doc.relPath,
      kind,
      quote: composing.quote,
      lines: { from: doc.lineAt(composing.from).number, to: doc.lineAt(composing.to).number },
      messages: [body.trim()],
    });
    try {
      await navigator.clipboard.writeText(prompt);
    } catch (e) {
      app.fail(e);
    }
  }

  // Where the floating pieces go, kept inside the pane.
  const TOOLBAR_WIDTH = 252;
  const POPOVER_WIDTH = 420;
  const clampLeft = (left: number, width: number) =>
    Math.max(8, Math.min(left, (pane?.clientWidth ?? 800) - width - 8));
  const toolbarAt = $derived.by(() => {
    if (!selection) return null;
    const { box } = selection;
    const width = app.mode === "read" ? 104 : TOOLBAR_WIDTH;
    return {
      left: clampLeft(box.left + box.width / 2 - width / 2, width),
      // Above the selection unless that would leave the pane.
      top: box.top > 52 ? box.top - 44 : box.bottom + 8,
    };
  });
  const popoverAt = $derived.by(() => {
    if (!composing) return null;
    const { box } = composing;
    const below = box.bottom + 12;
    const above = below + 250 > (pane?.clientHeight ?? 600) && box.top > 270;
    return { left: clampLeft(box.left, POPOVER_WIDTH), top: above ? box.top - 12 : below, above };
  });

  // ── Hooks for the window ──────────────────────────────────────────────────

  /** Save anything pending. Resolves once it is on disk. */
  export function flush(): Promise<void> {
    return session?.flush() ?? Promise.resolve();
  }

  /** The open file changed on disk. */
  /** Open the open file afresh: it has moved, and what it links to is
   * found from where it is now. */
  export function reopen(): Promise<void> {
    const id = session?.fileId;
    return id === undefined ? Promise.resolve() : open(id);
  }

  export function refresh(): Promise<void> {
    return session?.refresh() ?? Promise.resolve();
  }

  /** Re-read what is unread about the open file, after a review changed it. */
  export async function reloadInfo() {
    const id = session?.fileId;
    if (id === undefined) return;
    const mine = generation;
    try {
      await session?.refresh();
      const doc = await backend.readFile(id);
      if (mine !== generation) return;
      app.doc = docInfo(doc);
      await markChanges(doc);
    } catch (e) {
      app.fail(e);
    }
  }

  /** Threads changed somewhere other than this window: an agent replied. */
  export function reloadThreads() {
    const id = session?.fileId;
    if (id !== undefined) void loadThreads(id);
  }

  export function clearChanges() {
    view?.dispatch({ effects: setChanged.of({ ranges: [], author: "external" }) });
  }

  export function focus() {
    view?.focus();
  }

  export function find() {
    if (view) openFind(view);
  }

  /** Collapse or expand sections of the document (spec 012). */
  export function foldSections(how: "collapse" | "expand" | "collapseAll" | "expandAll") {
    if (!view) return;
    if (how === "collapse") fold.collapseSection(view);
    else if (how === "expand") fold.expandSection(view);
    else if (how === "collapseAll") fold.collapseAll(view);
    else fold.expandAll(view);
  }

  onMount(() => {
    view = new EditorView({ parent: host!, state: stateFor("") });
    const scroller = view.scrollDOM;
    const onScroll = () => {
      const scrolled = scroller.scrollTop > 24;
      if (scrolled !== app.scrolled) app.scrolled = scrolled;
      // The toolbar is pinned to the selection; let it catch up.
      if (selection) onSelectionChange();
      // A table's menu is pinned to nothing, and its handle has moved.
      closeTableMenu();
    };
    const onDown = () => {
      dragging = true;
      selection = null;
    };
    const onUp = () => {
      dragging = false;
      onSelectionChange();
    };
    // Capturing: a code block scrolled sideways moves a selection in it
    // too, and that scroll, of something inside the document, doesn't bubble.
    scroller.addEventListener("scroll", onScroll, { passive: true, capture: true });
    scroller.addEventListener("mousedown", onDown);
    window.addEventListener("mouseup", onUp);
    document.addEventListener("selectionchange", onSelectionChange);
    ready = true;
    // Raw's typeface is loaded when first used, which would lay Raw out
    // twice, moving its lines, the first time it is shown. Load it once
    // startup is done instead.
    const fonts = setTimeout(() => void document.fonts?.load('16px "JetBrains Mono Variable"').catch(() => {}), 500);
    return () => {
      scroller.removeEventListener("scroll", onScroll, { capture: true });
      scroller.removeEventListener("mousedown", onDown);
      window.removeEventListener("mouseup", onUp);
      document.removeEventListener("selectionchange", onSelectionChange);
      clearTimeout(settle);
      clearTimeout(fonts);
      generation++;
      session?.dispose();
      view?.destroy();
      view = undefined;
    };
  });

  $effect(() => {
    const id = app.selectedId;
    if (ready) untrack(() => void open(id));
  });

  /** Someone is typing in a field outside the document, such as a reply. */
  function typingElsewhere(): boolean {
    const active = document.activeElement;
    if (!(active instanceof HTMLElement) || view?.dom.contains(active)) return false;
    return active.isContentEditable || active.matches("input, textarea, select");
  }

  // Switching to Edit or Raw shows the cursor where it was, unless that would
  // take the keyboard from a field.
  $effect(() => {
    const mode = app.mode;
    if (!ready || !view) return;
    untrack(() => {
      // Another file is on its way, and comes in this mode (`open`). The one
      // on screen is left as it is: switching it would be seen, and keeping
      // its place would move the new file's.
      if ((session?.fileId ?? null) !== app.selectedId) return;
      void setMode(view!, mode, { focus: !typingElsewhere() });
    });
  });

  // Vim keys were turned on or off. A document opened from now on has them
  // from `stateFor`.
  $effect(() => {
    const vim = app.vim;
    if (ready && view) setVim(view, vim);
  });

  // Code wrapping was turned on or off, likewise.
  $effect(() => {
    const wrapCode = app.reading.wrapCode;
    if (ready && view) setCodeWrap(view, wrapCode);
  });

  const fonts = {
    serif: "var(--font-serif)",
    sans: "var(--font-ui)",
    mono: "var(--font-mono)",
  } as const;
</script>

<div class="pane" bind:this={pane}>
  <div
    class="md-editor"
    bind:this={host}
    style:--reading-font={fonts[app.reading.font]}
    style:--reading-size="{app.reading.size}px"
    style:--reading-width="{app.reading.width}px"
    style:--reading-leading={app.reading.lineHeight}
    style:--source-font={app.reading.sourceFont === "system"
      ? "var(--font-mono-system)"
      : "var(--font-mono)"}
    style:--source-size="{app.reading.sourceSize}px"
  ></div>

  {#if toolbarAt && !composing}
    <!-- Buttons keep the selection alive by not taking focus on mousedown. -->
    <div
      class="selection-bar"
      role="toolbar"
      aria-label="Selection"
      tabindex="-1"
      style:left="{toolbarAt.left}px"
      style:top="{toolbarAt.top}px"
      onmousedown={(e) => e.preventDefault()}
    >
      {#if app.mode !== "read"}
        <button aria-label="Bold" class="bold" onclick={() => wrap("**")}>B</button>
        <button aria-label="Italic" class="italic" onclick={() => wrap("*")}>i</button>
        <button aria-label="Code" class="code" onclick={() => wrap("`")}>&lt;/&gt;</button>
        <button aria-label="Link" onclick={link}><Icon name="link" size={15} stroke={1.7} /></button>
        <span class="rule"></span>
      {/if}
      <button class="comment" onclick={() => comment()}>
        <Icon name="comment" size={14} stroke={1.6} />
        Comment
      </button>
    </div>
  {/if}

  {#if tableMenuAt}
    <TableMenu menu={tableMenuAt.menu} left={tableMenuAt.left} top={tableMenuAt.top} onClose={closeTableMenu} />
  {/if}

  {#if composing && popoverAt}
    <CommentPopover
      quote={composing.quote}
      left={popoverAt.left}
      top={popoverAt.top}
      above={popoverAt.above}
      onSubmit={submitComment}
      onCopyPrompt={copyDraftPrompt}
      onCancel={cancelComment}
    />
  {/if}
</div>

<style>
  .pane {
    position: relative;
    height: 100%;
  }
  .selection-bar {
    position: absolute;
    z-index: 12;
    display: flex;
    align-items: center;
    gap: 2px;
    padding: 4px;
    /* Glass, like everything else that floats over the document. */
    border-radius: var(--radius-control);
    background: var(--glass);
    color: var(--text);
    box-shadow: var(--glass-shadow);
    -webkit-backdrop-filter: var(--glass-blur);
    backdrop-filter: var(--glass-blur);
    animation: rise 140ms var(--ease-out);
  }
  @keyframes rise {
    from {
      opacity: 0;
      transform: translateY(4px);
    }
  }
  .selection-bar button {
    min-width: 30px;
    height: 28px;
    border-radius: var(--radius-control);
    display: flex;
    align-items: center;
    justify-content: center;
    color: inherit;
  }
  .selection-bar button:hover {
    background: var(--glass-hover);
  }
  .bold {
    font-weight: 700;
    font-size: 14px;
  }
  .italic {
    font-style: italic;
    font-family: var(--font-serif);
    font-size: 15px;
  }
  .code {
    font-family: var(--font-mono);
    font-size: 12px;
  }
  .rule {
    width: 1px;
    height: 18px;
    margin: 0 4px;
    background: var(--border-strong);
  }
  .selection-bar .comment {
    gap: 6px;
    padding: 0 12px;
    background: var(--accent-fill);
    color: var(--on-accent);
    font-size: 12px;
    font-weight: 500;
  }
  .selection-bar .comment:hover {
    background: var(--accent-hover);
  }
</style>
