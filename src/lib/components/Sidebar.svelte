<script lang="ts">
  import { app } from "../app.svelte";
  import { backend } from "../ipc";
  import { fileName, plural, shortcut } from "../format";
  import { buildTree, filterFiles, type FolderNode } from "../tree";
  import type { FileEntry } from "../types";
  import Icon from "./Icon.svelte";
  import TrafficLights from "./TrafficLights.svelte";

  let {
    onSelect,
    onSwitchProject,
  }: { onSelect: (id: number) => void; onSwitchProject: () => void } = $props();

  let filterInput = $state<HTMLInputElement>();

  const project = $derived(app.project);
  const files = $derived(project?.files ?? []);
  const tree = $derived(buildTree(files));
  const filtered = $derived(app.filter.trim() ? filterFiles(files, app.filter) : null);

  export function focusFilter() {
    filterInput?.focus();
    filterInput?.select();
  }

  function onFilterKey(event: KeyboardEvent) {
    if (event.key === "Escape") {
      app.filter = "";
      filterInput?.blur();
    } else if (event.key === "Enter" && filtered?.length) {
      onSelect(filtered[0].id);
      app.filter = "";
      filterInput?.blur();
    }
  }

  // Where there are no traffic lights, the panel's top row is free for the
  // project switcher; on macOS it sits under them.
  const lights = backend.platform === "macos";

  /** The file whose right-click menu is up: its row stays marked, as a
   * file in Finder does, so it is clear what the menu acts on. */
  let menuFor = $state<number | null>(null);
  async function fileMenu(event: MouseEvent, file: FileEntry) {
    event.preventDefault();
    menuFor = file.id;
    try {
      await backend.fileMenu(file.id);
    } catch (e) {
      app.fail(e);
    } finally {
      if (menuFor === file.id) menuFor = null;
    }
  }

  const gitTitle = (file: FileEntry) =>
    file.gitStatus === "untracked" ? "Not committed yet" : "Uncommitted changes";

  /** How far each level of the tree steps in. */
  const INDENT = 10;
  /** Where a file's name starts within its folder's level: a little way in
   * from the folder's icon, so it reads as inside the folder. */
  const FILE_INSET = 34;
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

{#snippet fileRow(file: FileEntry, indent: number, label: string, git: boolean)}
  <button
    class="row file"
    class:selected={file.id === app.selectedId}
    class:unread={file.unread}
    class:menu={file.id === menuFor}
    style:padding-left="{indent}px"
    style:--indent="{indent}px"
    aria-current={file.id === app.selectedId ? "page" : undefined}
    title={file.relPath}
    onclick={() => onSelect(file.id)}
    oncontextmenu={(event) => fileMenu(event, file)}
  >
    <!-- In the gutter to the left of the name, where source control marks a
         file in an editor's tree; it takes no room, so names stay aligned. -->
    {#if git && file.gitStatus}
      <span class="git {file.gitStatus}" title={gitTitle(file)} aria-label={gitTitle(file)}>
        {file.gitStatus === "untracked" ? "U" : "M"}
      </span>
    {/if}
    <span class="label">{label}</span>
    {@render signals(file)}
  </button>
{/snippet}

{#snippet folderRows(node: FolderNode, depth: number)}
  {#each node.folders as folder (folder.path)}
    {@const closed = app.collapsed.has(folder.path)}
    <button
      class="row folder"
      style:padding-left="{8 + depth * INDENT}px"
      aria-expanded={!closed}
      onclick={() => app.toggleFolder(folder.path)}
    >
      <span class="chevron"><Icon name={closed ? "chevron-right" : "chevron-down"} size={12} stroke={2} /></span>
      <span class="glyph folder-glyph"><Icon name="folder" stroke={1.4} /></span>
      <span class="label">{folder.name}</span>
      {#if closed}<span class="tally">{folder.count}</span>{/if}
    </button>
    {#if !closed}
      {@render folderRows(folder, depth + 1)}
      {#each folder.files as file (file.id)}
        {@render fileRow(file, FILE_INSET + depth * INDENT, fileName(file.relPath), true)}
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

    <nav aria-label="Markdown files">
      {#if filtered}
        {#each filtered as file (file.id)}
          {@render fileRow(file, GUTTER, file.relPath, true)}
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

        <h2 class:spaced={app.unread.length > 0}>{project.kind === "file" ? "File" : "Project"}</h2>
        {@render folderRows(tree, 0)}
        {#each tree.files as file (file.id)}
          {@render fileRow(file, ROOT_INSET, fileName(file.relPath), true)}
        {/each}
        {#if !files.length}
          <p class="none">No markdown files in this folder yet.</p>
        {/if}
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
    background: var(--bg-sidebar);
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
  .chrome {
    /* Level with the toolbar's controls, given the gap above the panel. */
    height: calc(var(--toolbar-height) - var(--panel-gap) * 2);
    --lights-inset: calc(22px - var(--panel-gap));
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
  h2.spaced {
    padding-top: 14px;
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
  .row.selected {
    background: var(--fill-selected);
    font-weight: 500;
  }
  /* The row a right-click menu is for. */
  .row.menu {
    box-shadow: inset 0 0 0 2px var(--accent);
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
