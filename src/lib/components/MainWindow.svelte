<script lang="ts">
  import { onMount } from "svelte";
  import { app, PANELS } from "../app.svelte";
  import { backend } from "../ipc";
  import { finished } from "../agent";
  import type { Checkpoint } from "../review/checkpoints";
  import type { AgentState, FileChange, Moving, NewEntry, ProjectState } from "../types";
  import Editor from "./Editor.svelte";
  import GoToFile from "./GoToFile.svelte";
  import InspectorPanel from "./InspectorPanel.svelte";
  import ProjectMenu from "./ProjectMenu.svelte";
  import ReviewPane from "./ReviewPane.svelte";
  import Resizer from "./Resizer.svelte";
  import ReviewToolbar from "./ReviewToolbar.svelte";
  import SessionSheet from "./SessionSheet.svelte";
  import Sidebar from "./Sidebar.svelte";
  import Toolbar from "./Toolbar.svelte";
  import UnreadBanner from "./UnreadBanner.svelte";
  import VersionPane from "./VersionPane.svelte";

  let editor = $state<Editor>();
  let inspector = $state<InspectorPanel>();
  let projectMenu = $state(false);
  // ── Panel widths ──────────────────────────────────────────────────────────
  let windowWidth = $state(window.innerWidth);
  let resizing = $state(false);

  // Below this width the sidebar and the right-hand panel don't both fit
  // beside a readable document.
  $effect(() => {
    app.compact = windowWidth < app.sidebarWidth + app.inspectorWidth + 456;
  });

  /** Drag a panel, leaving the other one and the document their room. */
  function resize(panel: "sidebar" | "inspector", width: number, done = false) {
    resizing = !done;
    app.resizePanel(panel, width, room(panel));
    if (done) app.keepPanelWidths();
  }
  /** The most a panel can have, leaving the other one and the document their room. */
  function room(panel: "sidebar" | "inspector") {
    const other =
      panel === "sidebar"
        ? showTimeline
          ? app.inspectorWidth
          : 0
        : app.sidebarShown
          ? app.sidebarWidth
          : 0;
    return windowWidth - other - PANELS.document;
  }
  function settle() {
    resizing = false;
    app.keepPanelWidths();
  }

  /** Something other than the live document is in the document area: a
   * comparison, or the file as it was at a checkpoint. */
  const covered = $derived(app.review !== null || app.asOf !== null);
  // The Changes tab is how a comparison is chosen, so it is always there in review.
  const showTimeline = $derived(app.panelShown);
  /** Ticks so "4 min ago" stays true while the window sits open. */
  let now = $state(Date.now());

  async function selectFile(id: number) {
    app.select(id);
  }

  async function markRead() {
    const doc = app.doc;
    if (!doc?.unread) return;
    try {
      await editor?.flush();
      await backend.markRead(doc.fileId);
      if (app.doc?.fileId === doc.fileId) app.doc = { ...app.doc, unread: null };
      editor?.clearChanges();
      if (app.review?.from.type === "lastRead") app.endReview();
    } catch (e) {
      app.fail(e);
    }
  }

  /** Review what changed since the last read. */
  function review() {
    if (app.doc?.unread) app.startReview();
  }

  /** Bring back the version being looked at from the History tab. */
  async function restoreCheckpoint(point: Checkpoint) {
    const fileId = app.selectedId;
    if (fileId === null) return;
    try {
      await editor?.flush();
      await backend.restoreVersion(fileId, point);
      app.asOf = null;
      await editor?.reloadInfo();
    } catch (e) {
      app.fail(e);
    }
  }

  // Leaving review: the editor catches up with whatever was kept or reverted.
  let wasReviewing = false;
  $effect(() => {
    const reviewing = app.review !== null;
    if (wasReviewing && !reviewing) void editor?.reloadInfo();
    wasReviewing = reviewing;
  });

  // The selected file's history, kept current as revisions arrive.
  $effect(() => {
    const fileId = app.doc?.fileId;
    void app.doc?.revision.id;
    void app.doc?.unread;
    void app.diff;
    if (fileId === undefined) {
      app.timeline = null;
      return;
    }
    let stale = false;
    backend
      .fileTimeline(fileId)
      .then((timeline) => {
        if (!stale) app.timeline = timeline;
      })
      .catch((e) => {
        if (!stale) app.fail(e);
      });
    return () => {
      stale = true;
    };
  });

  // The project's agent: its session and what it is working on.
  $effect(() => {
    const projectId = app.project?.id;
    if (projectId === undefined) return;
    let stale = false;
    backend
      .agentState()
      .then((agent) => {
        if (!stale) app.agent = agent;
      })
      // Sending is an extra: without it the threads still work.
      .catch(() => {});
    return () => {
      stale = true;
    };
  });

  /** An agent replied or was credited with an edit, through the `margin`
   * command or as its run ended: show what the threads and the file say now. */
  function agentWrote() {
    editor?.reloadThreads();
    void editor?.reloadInfo();
  }

  function onAgent(agent: AgentState) {
    const ended = finished(app.agent, agent).length > 0;
    app.agent = agent;
    if (ended) agentWrote();
  }

  /** Anything that swaps the project out from under the editor saves first. */
  async function replaceProject(action: () => Promise<unknown>) {
    try {
      await editor?.flush();
      await action();
    } catch (e) {
      app.fail(e);
    }
  }

  /** A file made in the sidebar is empty and open: it is there to be
   * written in, so the document goes to Edit and takes the keyboard. One
   * gone to from the document with Go to File takes the keyboard too. */
  let writeIn = $state<number | null>(null);
  /** Something was dropped on a folder in the sidebar. What is typed in the
   * open file is saved first, to where it is; if it moved, it is opened
   * again from where it is now. */
  async function moveEntry(item: Moving, into: string) {
    try {
      await editor?.flush();
      await app.move(item, into);
      const doc = app.doc;
      const now = doc && app.project?.files.find((f) => f.id === doc.fileId);
      if (doc && now && now.relPath !== doc.relPath) await editor?.reopen();
    } catch (e) {
      app.fail(e);
    }
  }

  /** Move to Trash, from the sidebar's menu. What was typed in the file is
   * saved first, so the copy in the Trash has it. */
  async function trashFile(fileId: number) {
    try {
      if (app.doc?.fileId === fileId) await editor?.flush();
      await backend.trashFile(fileId);
      app.setProject(await backend.currentProject());
    } catch (e) {
      app.fail(e);
    }
  }

  function fileCreated(id: number) {
    if (app.mode === "read") app.setMode("live");
    writeIn = id;
  }
  $effect(() => {
    if (writeIn === null || app.doc?.fileId !== writeIn) return;
    writeIn = null;
    requestAnimationFrame(() => editor?.focus());
  });

  // ── Go to File ────────────────────────────────────────────────────────────
  let goingToFile = $state(false);
  /** What had the keyboard when Go to File opened, to give it back to. */
  let cameFrom: HTMLElement | null = null;

  function toggleGoToFile() {
    if (goingToFile) return closeGoToFile();
    // A sheet has the window to itself.
    if (!app.project || app.choosingSession) return;
    projectMenu = false;
    cameFrom = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    goingToFile = true;
  }

  /** `taken`: something else took the keyboard from it, and keeps it. */
  function closeGoToFile(taken = false) {
    if (!goingToFile) return;
    goingToFile = false;
    if (!taken && cameFrom?.isConnected) cameFrom.focus();
    cameFrom = null;
  }

  function goTo(id: number) {
    // The keyboard stays in the document if that is where it was, though
    // the document is now another one.
    const typing = cameFrom?.closest(".editor") != null;
    if (typing && id !== app.doc?.fileId) {
      cameFrom = null;
      writeIn = id;
    }
    closeGoToFile();
    app.select(id);
  }

  function onMenu(id: string) {
    switch (id) {
      case "new-file":
        app.startNew("file");
        break;
      case "new-folder":
        app.startNew("folder");
        break;
      case "toggle-all-folders":
        app.toggleAllFolders();
        break;
      case "toggle-all-files":
        app.toggleAllFiles();
        break;
      case "toggle-vim":
        app.toggleVim();
        break;
      case "toggle-code-wrap":
        app.toggleCodeWrap();
        break;
      case "collapse-section":
        if (!covered) editor?.foldSections("collapse");
        break;
      case "expand-section":
        if (!covered) editor?.foldSections("expand");
        break;
      case "collapse-all":
        if (!covered) editor?.foldSections("collapseAll");
        break;
      case "expand-all":
        if (!covered) editor?.foldSections("expandAll");
        break;
      case "save":
        void editor?.flush();
        break;
      case "mode-read":
        app.setMode("read");
        break;
      case "mode-live":
        app.setMode("live");
        editor?.focus();
        break;
      case "mode-source":
        app.setMode("source");
        editor?.focus();
        break;
      case "toggle-sidebar":
        app.toggleSidebar();
        break;
      case "toggle-inspector":
        app.togglePanel();
        break;
      case "go-to-file":
        toggleGoToFile();
        break;
      case "reading-settings":
        if (!app.selected) break;
        // The control lives at the foot of the right-hand panel.
        if (!app.panelShown) app.togglePanel();
        inspector?.openSettings();
        break;
      case "mark-read":
        void markRead();
        break;
      case "find":
        if (!covered) editor?.find();
        break;
      case "comment":
        if (covered) break;
        if (!editor?.comment()) app.fail("Select some text to comment on.");
        break;
      case "show-history":
        if (!app.selected) break;
        // The file's checkpoints, in the panel.
        if (!app.inspector) app.toggleInspector();
        app.showTab("history");
        break;
      case "go-back":
        app.go("back");
        break;
      case "go-forward":
        app.go("forward");
        break;
      case "review-changes":
        if (app.review) app.endReview();
        else review();
        break;
      case "open-folder":
        void replaceProject(() => backend.pickProjectFolder());
        break;
      case "open-file":
        void replaceProject(() => backend.pickSingleFile());
        break;
      case "close-project":
        void replaceProject(() => backend.closeProject());
        break;
    }
  }

  // In the app the native menu owns these shortcuts. In a browser there is
  // no menu, so the same ids are driven from the keyboard.
  const KEYS: Record<string, string> = {
    s: "save",
    "1": "mode-read",
    "2": "mode-live",
    "3": "mode-source",
    p: "go-to-file",
    ",": "reading-settings",
    y: "show-history",
    f: "find",
  };
  function onKey(event: KeyboardEvent) {
    // Escape is Done.
    if (event.key === "Escape" && !event.defaultPrevented && (app.review || app.asOf !== null)) {
      app.done();
      return;
    }
    if (!backend.mock) return;
    if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
      // ⌃⌘← / ⌃⌘→ on a Mac, Alt+← / Alt+→ elsewhere.
      const held =
        backend.platform === "macos"
          ? event.metaKey && event.ctrlKey
          : event.altKey && !event.metaKey && !event.ctrlKey;
      if (!held) return;
      event.preventDefault();
      onMenu(event.key === "ArrowLeft" ? "go-back" : "go-forward");
      return;
    }
    if (!(event.metaKey || event.ctrlKey)) return;
    if (event.altKey) {
      // ⌥⌘M; with Option held, macOS reports the key as "µ".
      if (event.code === "KeyM") {
        event.preventDefault();
        onMenu("comment");
      }
      // ⌥⌘[ and ⌥⌘]; likewise reported as quote marks.
      if (event.code === "BracketLeft" || event.code === "BracketRight") {
        event.preventDefault();
        onMenu(event.code === "BracketLeft" ? "collapse-section" : "expand-section");
      }
      return;
    }
    const id = KEYS[event.key.toLowerCase()];
    if (!id) return;
    event.preventDefault();
    onMenu(id);
  }

  onMount(() => {
    const subscriptions = [
      backend.on<ProjectState>("project:updated", (project) => {
        // A late update for a project that has since been replaced is noise.
        if (project.id === app.project?.id) app.setProject(project);
      }),
      backend.on<ProjectState>("project:opened", (project) => app.setProject(project, true)),
      backend.on<FileChange>("file:changed", (change) => {
        if (change.fileId === app.selectedId && change.kind.type !== "deleted") {
          void editor?.refresh();
        }
      }),
      backend.on<AgentState>("agent:updated", onAgent),
      backend.on<null>("store:changed", agentWrote),
      backend.on<[string, string]>("settings:changed", ([key, value]) => {
        // Only this window sets the mode, so one coming back is its own, and
        // may be old by now: a new file opens in Read and is then put in
        // Edit to type in, and the first of the two would undo the second.
        if (key !== "mode") app.applySetting(key, value);
      }),
      backend.on<string>("menu", onMenu),
      backend.on<NewEntry>("tree:new", (entry) => app.startNew(entry.kind, entry.folder)),
      backend.on<number>("tree:trash", (fileId) => void trashFile(fileId)),
      backend.on<string>("app:error", (message) => app.fail(message)),
      backend.onCloseRequested(() => editor?.flush() ?? Promise.resolve()),
    ];

    // Losing focus is the cue that an agent may be about to read the file.
    const onBlur = () => void editor?.flush();
    window.addEventListener("blur", onBlur);
    // The back and forward buttons on the side of a mouse.
    const onMouseUp = (event: MouseEvent) => {
      if (event.button !== 3 && event.button !== 4) return;
      event.preventDefault();
      onMenu(event.button === 3 ? "go-back" : "go-forward");
    };
    window.addEventListener("mouseup", onMouseUp);
    window.addEventListener("keydown", onKey);
    const clock = setInterval(() => (now = Date.now()), 30_000);
    const onResize = () => (windowWidth = window.innerWidth);
    window.addEventListener("resize", onResize);

    return () => {
      window.removeEventListener("blur", onBlur);
      window.removeEventListener("mouseup", onMouseUp);
      window.removeEventListener("keydown", onKey);
      clearInterval(clock);
      window.removeEventListener("resize", onResize);
      for (const s of subscriptions) void s.then((off) => off());
    };
  });
</script>

<div
  class="window"
  class:resizing
  style:--sidebar-width="{app.sidebarWidth}px"
  style:--inspector-width="{app.inspectorWidth}px"
>
  <div class="slot left" class:closed={!app.sidebarShown} inert={!app.sidebarShown}>
    <Sidebar
      onSelect={selectFile}
      onSwitchProject={() => (projectMenu = true)}
      onCreated={fileCreated}
      onMove={moveEntry}
    />
    <Resizer
      edge="right"
      label="Sidebar width"
      width={app.sidebarWidth}
      min={PANELS.sidebar.min}
      max={Math.max(PANELS.sidebar.min, Math.min(PANELS.sidebar.max, room("sidebar")))}
      onResize={(width) => resize("sidebar", width)}
      onCommit={settle}
      onReset={() => resize("sidebar", PANELS.sidebar.standard, true)}
    />
  </div>

  <div class="main">
    {#if app.review}
      <ReviewToolbar {now} onMarkRead={markRead} />
    {:else}
      <Toolbar onReview={review} onRestore={restoreCheckpoint} />
    {/if}
    <div class="body">
      <main>
        {#if !covered}
          <UnreadBanner onReview={review} onMarkRead={markRead} />
        {/if}
        <!-- The editor stays mounted under a review so its session keeps
             following the file. -->
        <div class="editor" class:covered inert={covered || !app.selected}>
          <Editor bind:this={editor} />
        </div>
        {#if app.review}
          <ReviewPane prepare={() => editor?.flush() ?? Promise.resolve()} onChanged={() => void editor?.reloadInfo()} />
        {:else if app.asOf !== null}
          <VersionPane />
        {/if}
        {#if app.loadError}
          <div class="placeholder" role="alert">
            <p class="placeholder-title">This file can’t be shown</p>
            <p>{app.loadError}</p>
          </div>
        {:else if app.project && !app.project.files.length}
          <div class="placeholder">
            <p class="placeholder-title">No markdown files yet</p>
            <p>
              When a <code>.md</code> file appears in {app.project.name}, it shows up here — no need to
              reopen the project.
            </p>
          </div>
        {:else if app.project && !app.selected}
          <!-- No file is chosen for the reader (spec 008). -->
          <div class="placeholder">
            {#if app.sidebarShown}
              <p>Choose a file from the sidebar.</p>
            {:else}
              <button class="open" onclick={() => app.browse()}>Open a file</button>
            {/if}
          </div>
        {/if}
      </main>
    </div>
  </div>

  <div class="slot right" class:closed={!showTimeline} inert={!showTimeline}>
    <InspectorPanel
      bind:this={inspector}
      {now}
      onShowThread={(id) => editor?.showThread(id)}
      onPrompt={(id) => editor?.promptFor(id) ?? null}
    />
    <Resizer
      edge="left"
      label="Panel width"
      width={app.inspectorWidth}
      min={PANELS.inspector.min}
      max={Math.max(PANELS.inspector.min, Math.min(PANELS.inspector.max, room("inspector")))}
      onResize={(width) => resize("inspector", width)}
      onCommit={settle}
      onReset={() => resize("inspector", PANELS.inspector.standard, true)}
    />
  </div>

  {#if projectMenu}
    <ProjectMenu onClose={() => (projectMenu = false)} onOpen={replaceProject} />
  {/if}

  {#if goingToFile}
    <GoToFile onSelect={goTo} onClose={closeGoToFile} />
  {/if}

  {#if app.choosingSession}
    <SessionSheet {now} />
  {/if}

  {#if app.error}
    <div class="toast" role="alert">
      <span>{app.error}</span>
      <button onclick={() => app.dismissError()}>Dismiss</button>
    </div>
  {/if}
</div>

<style>
  .window {
    position: relative;
    height: 100%;
    display: flex;
    overflow: hidden;
  }
  /* While a panel is being dragged, everything follows the pointer at once.
     (Its edge keeps the pointer's shape: see Resizer.) */
  .window.resizing :global(*) {
    transition: none !important;
  }

  /* A popover or menu open in a panel lies over the panel's edge, which
     otherwise sits above the panel and could be grabbed through it. */
  .slot:has(:global([role="dialog"]), :global([role="menu"])) > :global(.themed) {
    z-index: 16;
  }

  /* Panels slide rather than pop. The slot keeps the panel's width so its
     content doesn't reflow mid-animation. */
  .slot {
    position: relative;
    flex-shrink: 0;
    display: flex;
    min-height: 0;
    transition:
      margin 260ms var(--ease-out),
      visibility 0s linear 0s;
  }
  /* The sidebar floats: a gap of the document's own surface on three sides. */
  .slot.left {
    padding: var(--panel-gap) 0 var(--panel-gap) var(--panel-gap);
  }
  .slot.left.closed {
    margin-left: calc(var(--sidebar-width) * -1 - var(--panel-gap));
    visibility: hidden;
    transition-delay: 0s, 260ms;
  }
  /* The right-hand panel floats too, and is opaque: its slot paints the gap
     around it, which on macOS would otherwise show the window through. */
  .slot.right {
    background: var(--bg);
  }
  .slot.right.closed {
    margin-right: calc(var(--inspector-width) * -1);
    visibility: hidden;
    transition-delay: 0s, 260ms;
  }

  .main {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    background: var(--bg);
  }
  .body {
    flex: 1;
    min-height: 0;
    display: flex;
    overflow: hidden;
  }
  main {
    position: relative;
    flex: 1;
    min-width: 0;
  }
  .editor {
    height: 100%;
  }
  .editor.covered {
    visibility: hidden;
  }

  .placeholder {
    position: absolute;
    inset: 0;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 6px;
    padding: 40px;
    text-align: center;
    color: var(--text-2);
    background: var(--bg);
    line-height: 1.5;
  }
  .placeholder p {
    margin: 0;
    max-width: 380px;
    user-select: text;
    -webkit-user-select: text;
  }
  .placeholder-title {
    font-weight: 600;
    color: var(--text);
  }
  .open {
    height: var(--control-height);
    padding: 0 18px;
    border-radius: var(--radius-control);
    background: var(--accent-fill);
    color: var(--on-accent);
    font-size: 13px;
    font-weight: 500;
    transition: background-color 120ms;
  }
  .open:hover {
    background: var(--accent-hover);
  }
  code {
    font-family: var(--font-mono);
    font-size: 12px;
  }

  .toast {
    position: absolute;
    left: 50%;
    bottom: 20px;
    z-index: 40;
    max-width: min(560px, calc(100% - 40px));
    display: flex;
    align-items: center;
    gap: 12px;
    padding: 8px 8px 8px 16px;
    border-radius: var(--radius-control);
    background: var(--ink);
    color: var(--on-ink);
    box-shadow: var(--shadow-popover);
    line-height: 1.4;
    transform: translateX(-50%);
    animation: rise 260ms var(--ease-out);
    user-select: text;
    -webkit-user-select: text;
  }
  @keyframes rise {
    from {
      opacity: 0;
      transform: translate(-50%, 8px);
    }
  }
  .toast button {
    flex-shrink: 0;
    height: 24px;
    padding: 0 10px;
    border-radius: 12px;
    font-size: 12px;
    font-weight: 500;
    background: color-mix(in srgb, var(--on-ink) 16%, transparent);
  }
</style>
