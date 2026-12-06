<script lang="ts">
  import { app } from "../app.svelte";
  import { backend } from "../ipc";
  import { fileName, plural, shortcut } from "../format";
  import { buildTree, canMove, extraFolders, filterFiles, foldersIn, highlighted, type FolderNode } from "../tree";
  import type { FileEntry, Moving, NewEntry, TreeItem } from "../types";
  import Icon from "./Icon.svelte";
  import NameField from "./NameField.svelte";
  import TrafficLights from "./TrafficLights.svelte";

  let {
    onSelect,
    onSwitchProject,
    onCreated,
    onMove,
  }: {
    onSelect: (id: number) => void;
    onSwitchProject: () => void;
    /** A file was made here and is now the open document. */
    onCreated: (id: number) => void;
    /** A file or folder was dropped on a folder (`""`: the top). */
    onMove: (item: Moving, into: string) => void;
  } = $props();

  let filterInput = $state<HTMLInputElement>();

  const project = $derived(app.project);
  const files = $derived(project?.files ?? []);
  const tree = $derived(
    buildTree(files, extraFolders(project?.folders ?? [], app.allFolders, app.made)),
  );
  const filtered = $derived(app.filter.trim() ? filterFiles(files, app.filter) : null);
  const folders = $derived(foldersIn(tree));
  /** Whether any folder in the list is open, for Collapse Folders. */
  const anyOpen = $derived(folders.some((f) => !app.folderClosed(f.path, f.count === 0)));

  export function focusFilter() {
    filterInput?.focus();
    filterInput?.select();
  }

  function onFilterKey(event: KeyboardEvent) {
    if (event.key === "Escape") {
      app.filter = "";
      filterInput?.blur();
    } else if (event.key === "Enter" && filtered?.length) {
      onSelect(filtered[0].file.id);
      app.filter = "";
      filterInput?.blur();
    }
  }

  // Where there are no traffic lights, the panel's top row is free for the
  // project switcher; on macOS it sits under them.
  const lights = backend.platform === "macos";

  /** What the right-click menu that is up is for: its row stays marked, as
   * a file in Finder does, so it is clear what the menu acts on. */
  let menuFor = $state<string | null>(null);
  const keyOf = (item: TreeItem) =>
    item.type === "file" ? `file:${item.id}` : item.type === "folder" ? `folder:${item.path}` : item.type === "add" ? "add" : "list";
  async function menu(event: MouseEvent, item: TreeItem) {
    event.preventDefault();
    // A row's menu, not also the list's that it sits in.
    event.stopPropagation();
    const key = keyOf(item);
    menuFor = key;
    try {
      await backend.treeMenu(item);
    } catch (e) {
      app.fail(e);
    } finally {
      if (menuFor === key) menuFor = null;
    }
  }

  // ── Dragging to move ──────────────────────────────────────────────────
  //
  // Done with the pointer rather than the web view's own drag and drop,
  // which the window takes over for files dropped on it from Finder.

  /** How far the pointer goes, held down on a row, before it is a drag. */
  const DRAG_START = 4;
  /** How long a closed folder is held over before it opens. */
  const SPRING = 700;
  /** How near the list's top or bottom edge it scrolls by itself. */
  const EDGE = 28;

  let list = $state<HTMLElement>();
  /** A row held down that may become a drag. */
  let press: { item: Moving; row: HTMLElement; x: number; y: number } | null = null;
  /** What is being dragged, and its name. */
  let drag = $state<{ item: Moving; label: string } | null>(null);
  /** The image that follows the pointer. Moved by writing its transform
   * straight to it, once a frame: a layer of its own, so moving it paints
   * nothing, neither it nor the glass and the document beneath it. */
  let image = $state<HTMLElement>();
  /** Where the pointer is; not reactive, as it changes on every move. */
  let pointer = { x: 0, y: 0 };
  /** The folder it would go into if let go now; `""` is the top. */
  let dropInto = $state<string | null>(null);
  let spring: { path: string; timer: ReturnType<typeof setTimeout> } | null = null;
  let frame = 0;

  const dragKey = $derived(
    drag ? (drag.item.type === "file" ? `file:${drag.item.id}` : `folder:${drag.item.path}`) : null,
  );

  function onRowDown(event: PointerEvent, item: Moving) {
    // Control-click is a right-click on a Mac.
    // While filtering there are no folders to drop on.
    if (event.button !== 0 || event.ctrlKey || project?.kind !== "folder" || filtered) return;
    press = { item, row: event.currentTarget as HTMLElement, x: event.clientX, y: event.clientY };
    window.addEventListener("pointermove", onDragMove);
    window.addEventListener("pointerup", onDragEnd);
    window.addEventListener("pointercancel", cancelDrag);
    window.addEventListener("keydown", onDragKey, true);
  }

  function onDragMove(event: PointerEvent) {
    if (!press) return;
    if (!drag) {
      if (Math.hypot(event.clientX - press.x, event.clientY - press.y) < DRAG_START) return;
      drag = { item: press.item, label: press.row.querySelector(".label")?.textContent ?? "" };
      // Nothing but the list reacts to the pointer while it drags.
      document.documentElement.classList.add("moving");
    }
    pointer = { x: event.clientX, y: event.clientY };
    // A trackpad can report many moves a frame; the work is done once.
    if (!frame) frame = requestAnimationFrame(onFrame);
  }

  /** Once a frame while dragging: follow the pointer, scroll near an
   * edge, and find where it would go. */
  function onFrame() {
    frame = 0;
    if (!drag) return;
    image?.style.setProperty("transform", `translate3d(${pointer.x + 6}px, ${pointer.y + 14}px, 0)`);
    const step = edgeStep();
    if (step && list) list.scrollTop += step;
    aim();
    // Near an edge the list goes on scrolling while the pointer is still.
    if (step) frame = requestAnimationFrame(onFrame);
  }

  /** Find the folder under the pointer, and open a closed one held over. */
  function aim() {
    if (!drag) return;
    const hit = document.elementFromPoint(pointer.x, pointer.y)?.closest<HTMLElement>("[data-into]");
    const into = hit?.dataset.into;
    dropInto = into !== undefined && canMove(drag.item, into) ? into : null;

    const closed = hit?.matches(".row.folder[aria-expanded='false']") ? hit.dataset.into : undefined;
    if (spring?.path === closed) return;
    if (spring) clearTimeout(spring.timer);
    spring = null;
    if (closed !== undefined) {
      const path = closed;
      spring = { path, timer: setTimeout(() => app.openFolder(path), SPRING) };
    }
  }

  /** Near the list's top or bottom edge, how far to scroll it this frame:
   * the nearer the edge, the faster. */
  function edgeStep(): number {
    if (!list) return 0;
    const { top, bottom } = list.getBoundingClientRect();
    const y = pointer.y;
    if (y < top + EDGE) return -Math.ceil((top + EDGE - y) / 3);
    if (y > bottom - EDGE) return Math.ceil((y - bottom + EDGE) / 3);
    return 0;
  }

  function onDragEnd(event: PointerEvent) {
    // Let go before the frame after the last move: aim where it was let go.
    if (drag) {
      pointer = { x: event.clientX, y: event.clientY };
      aim();
    }
    const dropped = drag && dropInto !== null ? { item: drag.item, into: dropInto } : null;
    const dragged = drag !== null;
    cancelDrag();
    // The press that ended a drag is not also a click on what it ended over.
    if (dragged) {
      const swallow = (event: Event) => {
        event.stopPropagation();
        event.preventDefault();
      };
      window.addEventListener("click", swallow, { capture: true, once: true });
      setTimeout(() => window.removeEventListener("click", swallow, { capture: true }));
    }
    if (dropped) onMove(dropped.item, dropped.into);
  }

  function onDragKey(event: KeyboardEvent) {
    if (event.key !== "Escape" || !drag) return;
    // Not the window's Escape as well, which leaves a review.
    event.preventDefault();
    event.stopPropagation();
    cancelDrag();
  }

  function cancelDrag() {
    press = null;
    drag = null;
    dropInto = null;
    if (spring) clearTimeout(spring.timer);
    spring = null;
    cancelAnimationFrame(frame);
    frame = 0;
    document.documentElement.classList.remove("moving");
    window.removeEventListener("pointermove", onDragMove);
    window.removeEventListener("pointerup", onDragEnd);
    window.removeEventListener("pointercancel", cancelDrag);
    window.removeEventListener("keydown", onDragKey, true);
  }

  $effect(() => cancelDrag);

  async function create(name: string) {
    const id = await app.create(name);
    if (id !== null) onCreated(id);
  }

  const gitTitle = (file: FileEntry) =>
    file.gitStatus === "untracked" ? "Not committed yet" : "Uncommitted changes";

  /** How far each level of the tree steps in. */
  const INDENT = 10;
  /** Where a file's name starts within its folder's level: a little past
   * the folder's name, so the file and its git mark, in the 17px before
   * the name, both sit clearly inside the folder. */
  const FILE_INSET = 51;
  /* Files have no icon of their own: only folders do. A flat list of files
   * still leaves room on the left for a git mark. */
  const GUTTER = 20;
  /* Files at the top of the project start where the folders' icons do. */
  const ROOT_INSET = 26;
</script>

{#snippet signals(file: FileEntry)}
  <!-- The thread count belongs to the name and sits beside it; the unread
       dot keeps the row's far edge, where the eye runs down the list. -->
  {#if file.openThreads > 0}
    <span class="count" aria-label={plural(file.openThreads, "open thread")}>{file.openThreads}</span>
  {/if}
  {#if file.unread}
    <span class="dot" role="img" aria-label="Changed since you last read"></span>
  {/if}
{/snippet}

<!-- `into`: the folder a drop on the row goes into, for a row in the tree;
     `null` elsewhere. -->
{#snippet fileRow(
  file: FileEntry,
  indent: number,
  label: string,
  git: boolean,
  into: string | null = null,
  hits: number[] = [],
)}
  <button
    class="row file"
    class:selected={file.id === app.selectedId}
    class:unread={file.unread}
    class:menu={menuFor === `file:${file.id}`}
    class:dragged={dragKey === `file:${file.id}`}
    data-into={into}
    onpointerdown={(event) => onRowDown(event, { type: "file", id: file.id, path: file.relPath })}
    style:padding-left="{indent}px"
    style:--indent="{indent}px"
    aria-current={file.id === app.selectedId ? "page" : undefined}
    title={file.relPath}
    onclick={() => onSelect(file.id)}
    oncontextmenu={(event) => menu(event, { type: "file", id: file.id })}
  >
    <!-- In the gutter to the left of the name, where source control marks a
         file in an editor's tree; it takes no room, so names stay aligned. -->
    {#if git && file.gitStatus}
      <span class="git {file.gitStatus}" title={gitTitle(file)} aria-label={gitTitle(file)}>
        {file.gitStatus === "untracked" ? "U" : "M"}
      </span>
    {/if}
    <!-- What the filter matched, in bold. -->
    <span class="label"
      >{#if hits.length}{#each highlighted(label, hits) as part, i (i)}{#if part.hit}<b>{part.text}</b
          >{:else}{part.text}{/if}{/each}{:else}{label}{/if}</span
    >
    {@render signals(file)}
  </button>
{/snippet}

<!-- The field a new file or folder is named in, where it will sit: a
     folder among the folders of the one it goes in, a file among its files. -->
{#snippet naming(entry: NewEntry, into: string, kind: NewEntry["kind"], indent: number)}
  {#if entry.kind === kind && entry.folder === into}
    <div class="row naming" style:padding-left="{indent}px">
      {#if kind === "folder"}
        <span class="chevron"><Icon name="chevron-right" size={12} stroke={2} /></span>
        <span class="glyph folder-glyph"><Icon name="folder" stroke={1.4} /></span>
      {/if}
      <NameField {kind} onCommit={create} onCancel={() => (app.naming = null)} />
    </div>
  {/if}
{/snippet}

{#snippet folderRows(node: FolderNode, depth: number)}
  {#each node.folders as folder (folder.path)}
    <!-- Nothing to read in it or under it: there to show where things are. -->
    {@const bare = folder.count === 0}
    {@const closed = app.folderClosed(folder.path, bare)}
    <button
      class="row folder"
      class:bare
      class:menu={menuFor === `folder:${folder.path}`}
      class:dragged={dragKey === `folder:${folder.path}`}
      class:drop={dropInto === folder.path}
      data-into={folder.path}
      onpointerdown={(event) => onRowDown(event, { type: "folder", path: folder.path })}
      style:padding-left="{8 + depth * INDENT}px"
      aria-expanded={!closed}
      title={folder.path}
      onclick={() => app.toggleFolder(folder.path, bare)}
      oncontextmenu={(event) => menu(event, { type: "folder", path: folder.path })}
    >
      <span class="chevron"><Icon name={closed ? "chevron-right" : "chevron-down"} size={12} stroke={2} /></span>
      <span class="glyph folder-glyph"><Icon name="folder" stroke={1.4} /></span>
      <span class="label">{folder.name}</span>
      {#if closed && !bare}<span class="tally">{folder.count}</span>{/if}
    </button>
    {#if !closed}
      {#if app.naming}
        {@render naming(app.naming, folder.path, "folder", 8 + (depth + 1) * INDENT)}
      {/if}
      {@render folderRows(folder, depth + 1)}
      {#if app.naming}
        {@render naming(app.naming, folder.path, "file", FILE_INSET + depth * INDENT - 7)}
      {/if}
      {#each folder.files as file (file.id)}
        {@render fileRow(file, FILE_INSET + depth * INDENT, fileName(file.relPath), true, folder.path)}
      {/each}
    {/if}
  {/each}
{/snippet}

{#snippet projectSwitch()}
  {#if project}
    <button class="project" onclick={onSwitchProject} title="Switch project">
      <span class="project-meta">
        <span class="project-name">{project.name}</span>
        <span class="project-path">{project.displayPath}</span>
      </span>
      <span class="updown"><Icon name="updown" size={14} stroke={1.6} /></span>
    </button>
  {/if}
{/snippet}

{#snippet hideButton()}
  <button class="icon-button" aria-label="Hide sidebar" onclick={() => app.toggleSidebar()}>
    <Icon name="sidebar" size={18} />
  </button>
{/snippet}

<aside class="sidebar" class:lights>
  <div class="chrome" data-tauri-drag-region>
    {#if lights}
      <TrafficLights />
      <span class="grow" data-tauri-drag-region></span>
    {:else}
      {@render projectSwitch()}
      {@render hideButton()}
    {/if}
  </div>

  {#if project}
    <div class="head">
      <!-- Under the traffic lights, which stay put when the sidebar goes:
           the button that hides it belongs with what it hides. -->
      {#if lights}
        <div class="switch-row">
          {@render projectSwitch()}
          {@render hideButton()}
        </div>
      {/if}

      {#if project.kind === "folder"}
        <label class="filter">
          <Icon name="search" size={14} stroke={1.6} />
          <input
            bind:this={filterInput}
            bind:value={app.filter}
            onkeydown={onFilterKey}
            placeholder="Filter markdown files"
            aria-label="Filter markdown files"
            spellcheck="false"
            autocomplete="off"
          />
          {#if !app.filter}<kbd>{shortcut(backend.platform, "⌘P")}</kbd>{/if}
        </label>
      {/if}
    </div>

    <!-- svelte-ignore a11y_no_noninteractive_element_interactions (the list's
         own menu, for the top of the project) -->
    <nav
      bind:this={list}
      aria-label="Markdown files"
      class:menu={menuFor === "list"}
      class:dragging={drag !== null}
      oncontextmenu={(event) => menu(event, { type: "project" })}
    >
      {#if filtered}
        {#each filtered as match (match.file.id)}
          {@render fileRow(match.file, GUTTER, match.file.relPath, true, null, match.positions)}
        {:else}
          <p class="none">No files match “{app.filter.trim()}”</p>
        {/each}
      {:else}
        {#if app.unread.length}
          <h2>Needs your attention</h2>
          {#each app.unread as file (file.id)}
            {@render fileRow(file, 8, fileName(file.relPath), false)}
          {/each}
        {/if}

        <!-- The project's tree; a drop anywhere on it that isn't on a folder
             or in one goes to the top. -->
        <div class="tree" class:drop={dropInto === ""} data-into={project.kind === "folder" ? "" : null}>
          <div class="heading" class:spaced={app.unread.length > 0}>
            <h2>{project.kind === "file" ? "File" : "Project"}</h2>
            {#if project.kind === "folder"}
              <button
                class="tool"
                aria-label="Collapse folders"
                title="Collapse Folders"
                disabled={!anyOpen}
                onclick={() => app.collapseFolders(folders.map((f) => f.path))}
              >
                <Icon name="collapse" size={14} stroke={1.6} />
              </button>
              <button
                class="tool"
                class:on={app.allFolders}
                aria-pressed={app.allFolders}
                aria-label="Show all folders"
                title={app.allFolders ? "Hide Folders Without Markdown" : "Show All Folders"}
                onclick={() => app.toggleAllFolders()}
              >
                <Icon name="folders" size={15} stroke={1.5} />
              </button>
              <button
                class="tool"
                aria-label="New file or folder"
                title="New File or Folder"
                aria-expanded={menuFor === "add"}
                onclick={(event) => menu(event, { type: "add" })}
              >
                <Icon name="plus" size={14} stroke={1.8} />
              </button>
            {/if}
          </div>
          {#if app.naming}
            {@render naming(app.naming, "", "folder", 8)}
          {/if}
          {@render folderRows(tree, 0)}
          {#if app.naming}
            {@render naming(app.naming, "", "file", ROOT_INSET - 7)}
          {/if}
          {#each tree.files as file (file.id)}
            {@render fileRow(file, ROOT_INSET, fileName(file.relPath), true, "")}
          {/each}
          {#if !files.length && !app.naming}
            <p class="none">No markdown files in this folder yet.</p>
          {/if}
        </div>
      {/if}
    </nav>

    {#if project.git}
      <footer>
        <div class="branch">
          <Icon name="branch" size={14} stroke={1.6} />
          <span class="branch-name">{project.git.branch ?? project.git.head ?? "No commits yet"}</span>
        </div>
      </footer>
    {/if}
  {/if}

  {#if drag}
    <!-- What is being dragged, by the pointer and below the row it is
         over, so the folder it would go into stays in sight. -->
    <div class="drag-image" bind:this={image} aria-hidden="true">
      <span class="glyph">
        <Icon name={drag.item.type === "folder" ? "folder" : "file"} size={14} stroke={1.4} />
      </span>
      <span class="label">{drag.label}</span>
    </div>
  {/if}
</aside>

<style>
  .sidebar {
    width: var(--sidebar-width);
    flex-shrink: 0;
    display: flex;
    flex-direction: column;
    min-height: 0;
    /* A panel of glass floating in the window, a gap in from its edge. */
    position: relative;
    isolation: isolate;
    background-color: var(--bg-sidebar);
    /* The theme's colours, over a base that makes the glass more solid the
       stronger they are (src/lib/theme.ts). */
    background-image: var(--theme-sidebar, none);
    border-radius: var(--radius-panel);
    box-shadow:
      inset 0 0 0 1px var(--panel-edge),
      var(--panel-shadow);
  }
  /* Paints that gap, and the corners the panel's rounding leaves, in the
     document's colour: on macOS the window behind is see-through, and only
     the panel should be. Nothing is painted on the document's side. */
  .sidebar::before {
    content: "";
    position: absolute;
    inset: 0;
    z-index: -1;
    border-radius: inherit;
    box-shadow: 0 0 0 calc(var(--panel-gap) + var(--radius-panel)) var(--bg);
    clip-path: inset(
      calc(var(--panel-gap) * -1) 0 calc(var(--panel-gap) * -1) calc(var(--panel-gap) * -1)
    );
    pointer-events: none;
  }
  /* The theme's grain, over the colours and under everything else. */
  .sidebar::after {
    content: "";
    position: absolute;
    inset: 0;
    z-index: -1;
    border-radius: inherit;
    background-image: var(--theme-grain, none);
    /* A tile pixel to a screen pixel on a Retina display. */
    background-size: 64px 64px;
    opacity: var(--theme-grain-opacity, 0);
    mix-blend-mode: var(--theme-grain-blend, normal);
    pointer-events: none;
  }
  .chrome {
    /* Level with the toolbar's controls, given the gap above the panel. */
    height: calc(var(--toolbar-height) - var(--panel-gap) * 2);
    --lights-inset: calc(21px - var(--panel-gap));
    flex-shrink: 0;
    display: flex;
    align-items: center;
    padding-right: 12px;
  }
  .grow {
    flex: 1;
    align-self: stretch;
  }

  /* The switcher in the top row: beside the hide button, a little tighter
     so two lines fit the row. */
  .sidebar:not(.lights) .chrome {
    gap: 4px;
    padding: 0 8px 0 12px;
  }
  .switch-row {
    display: flex;
    align-items: center;
    gap: 4px;
  }
  .switch-row .project {
    flex: 1;
    min-width: 0;
  }
  .chrome .project {
    flex: 1;
    min-width: 0;
    padding: 3px 8px;
    line-height: 1.25;
  }
  .sidebar:not(.lights) .head {
    padding-top: 6px;
  }
  .head:empty {
    display: none;
  }
  .head {
    padding: 0 12px 10px;
    display: flex;
    flex-direction: column;
    gap: 10px;
  }
  .project {
    display: flex;
    align-items: center;
    gap: 10px;
    padding: 8px;
    border-radius: var(--radius-row);
    text-align: left;
    transition: background-color 120ms;
  }
  .project:hover {
    background: var(--fill-hover);
  }
  .project-meta {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
  }
  .project-name {
    font-weight: 600;
  }
  .project-name,
  .project-path {
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .project-path {
    font-size: 11px;
    color: var(--text-2);
  }
  .updown {
    color: var(--text-2);
  }

  .filter {
    display: flex;
    align-items: center;
    gap: 6px;
    height: 28px;
    padding: 0 9px;
    border-radius: var(--radius-control);
    background: var(--fill-quiet);
    color: var(--text-2);
  }
  .filter:focus-within {
    outline: 2px solid var(--accent);
    outline-offset: -1px;
  }
  .filter input {
    flex: 1;
    min-width: 0;
    border: 0;
    outline: none;
    background: transparent;
    color: var(--text);
    cursor: text;
  }
  .filter input::placeholder {
    color: var(--text-2);
  }
  kbd {
    font: inherit;
    font-size: 11px;
  }

  nav {
    flex: 1;
    min-height: 0;
    overflow-y: auto;
    /* The room a scrollbar takes is kept whether or not it is there, so
       nothing moves when one appears. An overlay scrollbar takes none. */
    scrollbar-gutter: stable;
    padding: 4px 10px 12px;
    display: flex;
    flex-direction: column;
    gap: 1px;
  }
  h2 {
    margin: 0;
    padding: 8px 8px 4px;
    font-size: 11px;
    font-weight: 600;
    color: var(--text-3);
  }
  .heading.spaced h2 {
    padding-top: 14px;
  }
  /* The Project heading, with its buttons. */
  .heading {
    display: flex;
    align-items: center;
    gap: 2px;
    padding-right: 2px;
  }
  .heading h2 {
    flex: 1;
  }
  /* Collapse Folders, Show All Folders, and New File or Folder. */
  .tool {
    width: 22px;
    height: 22px;
    /* Level with the heading's text, which sits low in its row. */
    align-self: flex-end;
    flex-shrink: 0;
    display: flex;
    align-items: center;
    justify-content: center;
    border-radius: 6px;
    color: var(--text-3);
    transition: background-color 120ms;
  }
  .tool:hover:not(:disabled),
  .tool[aria-expanded="true"] {
    background: var(--fill-hover);
    color: var(--text);
  }
  /* Nothing to collapse: dimmed, as a toolbar button with nothing to do. */
  .tool:disabled {
    opacity: 0.4;
  }
  /* On, as a toggle in a toolbar is: in the accent. */
  .tool.on,
  .tool.on:hover {
    color: var(--accent);
  }

  .tree {
    /* Takes the rest of the list, so a drop below the last row lands in it. */
    flex: 1 0 auto;
    position: relative;
    display: flex;
    flex-direction: column;
    gap: 1px;
  }
  /* Dropping at the top of the project: drawn over the rows in it. */
  .tree.drop::after {
    content: "";
    position: absolute;
    inset: 0;
    border-radius: var(--radius-row);
    box-shadow: inset 0 0 0 2px var(--accent-fill);
    pointer-events: none;
  }

  .row {
    height: 28px;
    flex-shrink: 0;
    display: flex;
    align-items: center;
    gap: 8px;
    padding-right: 8px;
    border-radius: var(--radius-row);
    text-align: left;
    color: var(--text);
  }
  .row.folder {
    gap: 6px;
  }
  .row:hover {
    background: var(--fill-hover);
  }
  /* While dragging, only where it would go is marked. */
  nav.dragging .row:hover {
    background: none;
  }
  nav.dragging .row.selected {
    background: var(--fill-selected);
  }
  .row.dragged {
    opacity: 0.45;
  }
  /* The folder it would go into, marked as Finder marks it. */
  .row.folder.drop,
  nav.dragging .row.folder.drop {
    background: var(--accent-fill);
  }
  .row.folder.drop .label,
  .row.folder.drop .glyph,
  .row.folder.drop .chevron,
  .row.folder.drop .tally {
    color: var(--on-accent);
  }
  .row.selected {
    background: var(--fill-selected);
    font-weight: 500;
  }
  /* The row a right-click menu is for. */
  .row.menu {
    box-shadow: inset 0 0 0 2px var(--accent);
  }
  /* A folder with no markdown anywhere in it. */
  .row.bare .label,
  .row.bare .glyph {
    color: var(--text-3);
  }
  /* Where a new file or folder is being named. The field takes the place of
     the name, set back by its own padding so the text lines up with the
     names around it; a reason it couldn't be made goes on a line below. */
  .row.naming {
    height: auto;
    min-height: 28px;
    flex-wrap: wrap;
    row-gap: 0;
    padding-right: 4px;
  }
  .row.naming:hover {
    background: none;
  }
  .label {
    flex: 1;
    min-width: 0;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .chevron {
    color: var(--text-3);
    display: flex;
  }
  /* Sidebar icons take the accent, as they do in Finder and Mail. */
  .glyph {
    color: var(--accent-fill);
    display: flex;
  }
  .dot {
    width: 7px;
    height: 7px;
    border-radius: 50%;
    flex-shrink: 0;
    background: var(--unread);
  }
  /* Open threads, in the colour their text is marked with in the document. */
  .count {
    flex-shrink: 0;
    min-width: 18px;
    padding: 1px 6px;
    border-radius: var(--radius-control);
    background: var(--thread-q-bg);
    font-size: 11px;
    font-weight: 600;
    text-align: center;
    font-variant-numeric: tabular-nums;
  }
  .tally {
    flex-shrink: 0;
    font-size: 11px;
    color: var(--text-2);
  }
  .row.file {
    position: relative;
  }
  /* The letters the filter matched, as Spotlight marks them. */
  .label b {
    font-weight: 650;
  }
  .row.file .label {
    flex: 0 1 auto;
  }
  .row.file .dot {
    margin-left: auto;
  }
  .git {
    position: absolute;
    left: max(3px, calc(var(--indent) - 17px));
    width: 12px;
    text-align: center;
    font-size: 10.5px;
    font-weight: 700;
    color: var(--git-modified);
  }
  .git.untracked {
    color: var(--git-untracked);
  }
  .none {
    margin: 0;
    padding: 8px;
    color: var(--text-2);
    line-height: 1.45;
  }

  /* While dragging, only the list reacts to the pointer: no hover, cursor
     or handler anywhere else has work to do on every move. */
  :global(html.moving body) {
    pointer-events: none;
  }
  :global(html.moving) nav {
    pointer-events: auto;
  }

  .drag-image {
    position: fixed;
    left: 0;
    top: 0;
    /* Off screen until the first frame places it by the pointer. */
    transform: translate3d(-1000px, 0, 0);
    will-change: transform;
    z-index: 100;
    max-width: 240px;
    height: 24px;
    display: flex;
    align-items: center;
    gap: 5px;
    padding: 0 10px 0 8px;
    border-radius: 7px;
    background: var(--bg);
    box-shadow:
      0 0 0 0.5px var(--border-strong),
      var(--shadow-pill);
    font-size: 12px;
    font-weight: 500;
    pointer-events: none;
  }

  footer {
    flex-shrink: 0;
    padding: 10px 18px 12px;
  }
  .branch {
    display: flex;
    align-items: center;
    gap: 6px;
    color: var(--text-2);
    min-width: 0;
  }
  .branch-name {
    font-weight: 500;
    color: var(--text);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
</style>
