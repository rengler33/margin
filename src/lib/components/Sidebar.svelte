<script lang="ts">
  import { app } from "../app.svelte";
  import { backend } from "../ipc";
  import { avatarColor, fileName, initials, plural, shortcut, thisMachine } from "../format";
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

  const gitTitle = (file: FileEntry) =>
    file.gitStatus === "untracked" ? "Not committed yet" : "Uncommitted changes";
</script>

{#snippet signals(file: FileEntry)}
  {#if file.unread}
    <span class="dot" role="img" aria-label="Changed since you last read"></span>
  {/if}
  {#if file.openThreads > 0}
    <span class="count" aria-label={plural(file.openThreads, "open thread")}>{file.openThreads}</span>
  {/if}
{/snippet}

{#snippet fileRow(file: FileEntry, indent: number, icon: boolean, label: string, git: boolean)}
  <button
    class="row file"
    class:selected={file.id === app.selectedId}
    class:unread={file.unread}
    style:padding-left="{indent}px"
    aria-current={file.id === app.selectedId ? "page" : undefined}
    title={file.relPath}
    onclick={() => onSelect(file.id)}
  >
    {#if icon}<span class="glyph"><Icon name="file" stroke={1.4} /></span>{/if}
    <span class="label">{label}</span>
    {@render signals(file)}
    {#if git && file.gitStatus}
      <span class="git" title={gitTitle(file)} aria-label={gitTitle(file)}>M</span>
    {/if}
  </button>
{/snippet}

{#snippet folderRows(node: FolderNode, depth: number)}
  {#each node.folders as folder (folder.path)}
    {@const closed = app.collapsed.has(folder.path)}
    <button
      class="row folder"
      style:padding-left="{8 + depth * 16}px"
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
        {@render fileRow(file, 34 + depth * 16, false, fileName(file.relPath), true)}
      {/each}
    {/if}
  {/each}
{/snippet}

<aside class="sidebar">
  <div class="chrome" data-tauri-drag-region>
    <TrafficLights />
    <span class="grow" data-tauri-drag-region></span>
    <button class="icon-button" aria-label="Hide sidebar" onclick={() => app.toggleSidebar()}>
      <Icon name="sidebar" size={18} />
    </button>
  </div>

  {#if project}
    <div class="head">
      <button class="project" onclick={onSwitchProject} title="Switch project">
        <span class="avatar" style:background={avatarColor(project.name)}>{initials(project.name)}</span>
        <span class="project-meta">
          <span class="project-name">{project.name}</span>
          <span class="project-path">{project.displayPath}</span>
        </span>
        <span class="updown"><Icon name="updown" size={14} stroke={1.6} /></span>
      </button>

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
          {@render fileRow(file, 8, true, file.relPath, true)}
        {:else}
          <p class="none">No files match “{app.filter.trim()}”</p>
        {/each}
      {:else}
        {#if app.unread.length}
          <h2>Needs your attention</h2>
          {#each app.unread as file (file.id)}
            {@render fileRow(file, 8, true, fileName(file.relPath), false)}
          {/each}
        {/if}

        <h2 class:spaced={app.unread.length > 0}>{project.kind === "file" ? "File" : "Project"}</h2>
        {@render folderRows(tree, 0)}
        {#each tree.files as file (file.id)}
          {@render fileRow(file, 18, true, fileName(file.relPath), true)}
        {/each}
        {#if !files.length}
          <p class="none">No markdown files in this folder yet.</p>
        {/if}
      {/if}
    </nav>

    <footer>
      {#if project.git}
        <div class="branch">
          <Icon name="branch" size={14} stroke={1.6} />
          <span class="branch-name">{project.git.branch ?? project.git.head ?? "No commits yet"}</span>
          {#if project.git.uncommitted > 0}
            <span class="quiet">· {plural(project.git.uncommitted, "file")} uncommitted</span>
          {/if}
        </div>
      {/if}
      <div class="saved">
        History saved on {thisMachine(backend.platform)} · {plural(project.revisionCount, "revision")}
      </div>
    </footer>
  {/if}
</aside>

<style>
  .sidebar {
    width: var(--sidebar-width);
    flex-shrink: 0;
    display: flex;
    flex-direction: column;
    background: var(--bg-sidebar);
    border-right: 1px solid var(--border);
    min-height: 0;
  }
  .chrome {
    height: var(--toolbar-height);
    flex-shrink: 0;
    display: flex;
    align-items: center;
    padding-right: 12px;
  }
  .grow {
    flex: 1;
    align-self: stretch;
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
    border-radius: 8px;
    text-align: left;
    transition: background-color 120ms;
  }
  .project:hover {
    background: var(--fill-hover);
  }
  .avatar {
    width: 28px;
    height: 28px;
    border-radius: 7px;
    flex-shrink: 0;
    display: flex;
    align-items: center;
    justify-content: center;
    color: #ffffff;
    font-weight: 600;
    font-size: 12px;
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
    padding: 0 8px;
    border-radius: 7px;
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
    padding: 4px 12px 12px;
    display: flex;
    flex-direction: column;
    gap: 1px;
  }
  h2 {
    margin: 0;
    padding: 8px 8px 4px;
    font-size: 11px;
    font-weight: 600;
    letter-spacing: 0.02em;
    color: var(--text-2);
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
    border-radius: 6px;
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
  }
  .label {
    flex: 1;
    min-width: 0;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .glyph,
  .chevron {
    color: var(--text-2);
    display: flex;
  }
  .folder-glyph {
    color: var(--accent);
  }
  .dot {
    width: 7px;
    height: 7px;
    border-radius: 50%;
    flex-shrink: 0;
    background: var(--unread);
  }
  .count {
    flex-shrink: 0;
    padding: 1px 6px;
    border-radius: 9px;
    background: var(--fill-selected);
    font-size: 11px;
    font-weight: 600;
  }
  .git,
  .tally {
    flex-shrink: 0;
    font-size: 11px;
    color: var(--text-2);
  }
  .git {
    width: 12px;
    text-align: center;
    font-weight: 500;
  }
  .none {
    margin: 0;
    padding: 8px;
    color: var(--text-2);
    line-height: 1.45;
  }

  footer {
    flex-shrink: 0;
    display: flex;
    flex-direction: column;
    gap: 4px;
    padding: 10px 20px 14px;
    border-top: 1px solid var(--border);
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
  .quiet {
    white-space: nowrap;
  }
  .saved {
    font-size: 11px;
    color: var(--text-2);
  }
</style>
