<script lang="ts">
  import { onMount } from "svelte";
  import { backend } from "../ipc";
  import { dayLabel, shortcut } from "../format";
  import { rememberFile } from "../lastfile";
  import type { RecentFile, RecentProject } from "../types";
  import AppIcon from "./AppIcon.svelte";
  import Icon from "./Icon.svelte";
  import TrafficLights from "./TrafficLights.svelte";

  let recents = $state<RecentProject[]>([]);
  let files = $state<RecentFile[]>([]);
  /** Every project, not only the newest few. */
  let allProjects = $state(false);
  let loaded = $state(false);
  let dropping = $state(false);
  let busy = $state(false);
  let error = $state<string | null>(null);

  const mac = backend.platform === "macos";

  async function refresh() {
    try {
      // A file opened on its own is listed with the files.
      [recents, files] = await Promise.all([
        backend.recentProjects().then((list) => list.filter((p) => p.kind === "folder")),
        backend.recentFiles(),
      ]);
    } catch (e) {
      error = String(e);
    } finally {
      loaded = true;
    }
  }

  /** Run an action that ends with this window being replaced by the project. */
  async function run(action: () => Promise<unknown>) {
    if (busy) return;
    busy = true;
    error = null;
    try {
      await action();
    } catch (e) {
      error = e instanceof Error ? e.message : String(e);
    } finally {
      busy = false;
    }
  }

  const openFolder = () => run(() => backend.pickProjectFolder());
  const openFile = () => run(() => backend.pickSingleFile());

  /** Projects listed before Show More. */
  const FEW = 4;
  const projects = $derived(allProjects ? recents : recents.slice(0, FEW));

  /** Open the file's project, at the file. */
  function openRecentFile(file: RecentFile) {
    if (file.missing) {
      void run(async () => {
        if (await backend.relinkProject(file.projectId)) await refresh();
      });
      return;
    }
    rememberFile(file.projectId, file.relPath);
    void run(() => backend.openProject(file.projectPath));
  }

  /** Off the list until it is next opened; its history stays. */
  async function removeRecent(project: RecentProject) {
    error = null;
    try {
      await backend.removeRecentProject(project.id);
      await refresh();
    } catch (e) {
      error = e instanceof Error ? e.message : String(e);
    }
  }

  /** Off the list until it is edited, or opened on its own, again. */
  async function removeRecentFile(file: RecentFile) {
    error = null;
    try {
      await backend.removeRecentFile(file.path);
      await refresh();
    } catch (e) {
      error = e instanceof Error ? e.message : String(e);
    }
  }

  function openRecent(project: RecentProject) {
    if (project.missing) {
      void run(async () => {
        if (await backend.relinkProject(project.id)) await refresh();
      });
    } else {
      void run(() => backend.openProject(project.path));
    }
  }


  onMount(() => {
    void refresh();
    const unlisten = [
      backend.onDrop(
        (paths) => run(() => backend.openProject(paths[0])),
        (over) => (dropping = over),
      ),
      backend.on<string>("app:error", (message) => (error = message)),
    ];
    // macOS has an app menu that owns these; elsewhere this window has none.
    const onKey = (event: KeyboardEvent) => {
      if (mac && !backend.mock) return;
      if (!(event.metaKey || event.ctrlKey) || event.key.toLowerCase() !== "o") return;
      event.preventDefault();
      if (event.shiftKey) void openFile();
      else void openFolder();
    };
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("keydown", onKey);
      for (const u of unlisten) void u.then((off) => off());
    };
  });
</script>

<div class="welcome" class:dropping>
  <section class="intro" data-tauri-drag-region>
    <div class="chrome" data-tauri-drag-region>
      <TrafficLights />
    </div>

    <div class="hero" data-tauri-drag-region>
      <AppIcon size={88} />
      <h1>Margin</h1>

      <div class="actions">
        <button class="primary" onclick={openFolder} disabled={busy}>
          <Icon name="folder" />
          <span>Open Project Folder…</span>
          <kbd>{shortcut(backend.platform, "⌘O")}</kbd>
        </button>
        <button class="secondary" onclick={openFile} disabled={busy}>
          <Icon name="file" />
          <span>Open a Single File…</span>
          <kbd>{shortcut(backend.platform, "⇧⌘O")}</kbd>
        </button>
      </div>

      {#if error}
        <p class="error" role="alert">{error}</p>
      {/if}
    </div>
  </section>

  <section class="recents" aria-label="Recent projects and files">
    {#if recents.length || files.length}
      <div class="lists">
        {#if recents.length}
          <h2>Recent projects</h2>
          <ul>
            {#each projects as project (project.id)}
              <li class="item">
                <button class="recent" onclick={() => openRecent(project)} disabled={busy}>
                  <span class="meta">
                    <span class="name">{project.name}</span>
                    {#if project.missing}
                      <span class="path moved">Folder moved · Relink…</span>
                    {:else}
                      <span class="path">{project.displayPath}</span>
                    {/if}
                  </span>
                  {#if project.unread > 0 && !project.missing}
                    <span class="unread"><span class="dot"></span>{project.unread} unread</span>
                  {:else}
                    <span class="when">{dayLabel(project.lastOpenedAt)}</span>
                  {/if}
                </button>
                <!-- Where the date is; shown in its place while the row is
                     pointed at. -->
                <button
                  class="remove"
                  aria-label="Remove {project.name} from Recents"
                  title="Remove from Recents"
                  onclick={() => removeRecent(project)}
                  disabled={busy}
                >
                  <Icon name="close" size={12} stroke={1.8} />
                </button>
              </li>
            {/each}
            {#if recents.length > FEW}
              <li>
                <button class="more" onclick={() => (allProjects = !allProjects)}>
                  {allProjects ? "Show Fewer" : `Show ${recents.length - FEW} More`}
                </button>
              </li>
            {/if}
          </ul>
        {/if}

        {#if files.length}
          <h2 class:after={recents.length > 0}>Recent files</h2>
          <ul>
            {#each files as file (file.path)}
              <li class="item">
                <button class="recent" title={file.path} onclick={() => openRecentFile(file)} disabled={busy}>
                  <span class="meta">
                    <span class="name">{file.name}</span>
                    {#if file.missing}
                      <span class="path moved">File moved · Relink…</span>
                    {:else}
                      <span class="path">{file.displayFolder}</span>
                    {/if}
                  </span>
                  {#if file.unread && !file.missing}
                    <span class="unread"><span class="dot"></span>Unread</span>
                  {:else}
                    <span class="when">{dayLabel(file.at)}</span>
                  {/if}
                </button>
                <button
                  class="remove"
                  aria-label="Remove {file.name} from Recents"
                  title="Remove from Recents"
                  onclick={() => removeRecentFile(file)}
                  disabled={busy}
                >
                  <Icon name="close" size={12} stroke={1.8} />
                </button>
              </li>
            {/each}
          </ul>
        {/if}
      </div>
    {:else if loaded}
      <div class="empty">
        <p class="empty-title">No projects yet</p>
        <p>Open the folder where your specs and plans live. Margin lists every markdown file in it.</p>
      </div>
    {/if}

    <div class="spacer"></div>

    <div class="dropzone" class:active={dropping}>
      <Icon name="folder" />
      {dropping ? "Drop to open" : "Or drop a folder here"}
    </div>
  </section>
</div>

<style>
  .welcome {
    height: 100%;
    display: flex;
  }

  /* Only this half is opaque: on macOS the recents pane lets the window's
     vibrancy through, like the sidebar in the main window. */
  .intro {
    background: var(--bg);
    width: 50%;
    min-width: 400px;
    flex-shrink: 0;
    display: flex;
    flex-direction: column;
    padding: 0 48px 36px;
  }
  .chrome {
    height: var(--toolbar-height);
    align-self: stretch;
    margin: 0 -48px;
    display: flex;
    align-items: center;
    flex-shrink: 0;
  }
  .hero {
    flex: 1;
    display: flex;
    flex-direction: column;
    justify-content: center;
    align-items: center;
    gap: 16px;
    /* The icon and the name sit on the window's optical centre. */
    padding-bottom: var(--toolbar-height);
  }
  h1 {
    margin: 0;
    font-size: 30px;
    font-weight: 700;
    letter-spacing: -0.015em;
    line-height: 1.1;
  }

  .actions {
    display: flex;
    flex-direction: column;
    gap: 8px;
    width: 280px;
    margin-top: 12px;
  }
  .actions button {
    height: 36px;
    display: flex;
    align-items: center;
    gap: 10px;
    padding: 0 16px;
    border-radius: var(--radius-control);
    font-size: 13px;
    transition:
      background-color 120ms,
      transform 120ms var(--ease-out);
  }
  .actions button:active {
    transform: scale(0.985);
  }
  .actions span {
    flex: 1;
    text-align: left;
  }
  kbd {
    font: inherit;
    font-size: 12px;
  }
  .primary {
    background: var(--accent-fill);
    color: var(--on-accent);
    font-weight: 500;
  }
  .primary:hover {
    background: var(--accent-hover);
  }
  .primary kbd {
    opacity: 0.85;
  }
  .secondary {
    background: var(--fill);
  }
  .secondary:hover {
    background: var(--fill-selected);
  }
  .secondary kbd {
    color: var(--text-2);
  }
  button:disabled {
    opacity: 0.6;
    cursor: default;
  }

  .error {
    margin: 0;
    max-width: 340px;
    text-align: center;
    font-size: 12px;
    line-height: 1.45;
    color: var(--del-text);
    user-select: text;
    -webkit-user-select: text;
  }

  .recents {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    /* The same floating glass as the main window's sidebar; see there for
       what the pseudo-element is doing. */
    position: relative;
    isolation: isolate;
    margin: var(--panel-gap) var(--panel-gap) var(--panel-gap) 0;
    padding: 20px 12px 12px;
    background: var(--bg-sidebar);
    border-radius: var(--radius-panel);
    box-shadow:
      inset 0 0 0 1px var(--panel-edge),
      var(--panel-shadow);
  }
  .recents::before {
    content: "";
    position: absolute;
    inset: 0;
    z-index: -1;
    border-radius: inherit;
    box-shadow: 0 0 0 calc(var(--panel-gap) + var(--radius-panel)) var(--bg);
    clip-path: inset(
      calc(var(--panel-gap) * -1) calc(var(--panel-gap) * -1) calc(var(--panel-gap) * -1) 0
    );
    pointer-events: none;
  }
  h2 {
    margin: 0;
    padding: 0 12px 8px;
    font-size: 11px;
    font-weight: 600;
    color: var(--text-3);
  }
  /* Both lists scroll together, above the drop target. */
  .lists {
    min-height: 0;
    overflow-y: auto;
    /* The room a scrollbar takes is kept whether or not it is there, so
       nothing moves when one appears. An overlay scrollbar takes none. */
    scrollbar-gutter: stable;
    margin: 0 -12px;
    padding: 0 12px 16px;
    /* What scrolls under the drop target fades out, not cut off. */
    mask-image: linear-gradient(to bottom, #000 calc(100% - 20px), transparent);
  }
  h2.after {
    padding-top: 20px;
  }
  ul {
    list-style: none;
    margin: 0;
    padding: 0;
    display: flex;
    flex-direction: column;
    gap: 2px;
  }
  .recent {
    width: 100%;
    display: flex;
    align-items: center;
    gap: 12px;
    padding: 8px 12px;
    border-radius: var(--radius-row);
    text-align: left;
    transition: background-color 120ms;
  }
  .recent:hover,
  .recent:focus-visible,
  .item:hover .recent {
    background: var(--fill-selected);
  }
  /* Remove from Recents: at the row's end, while the row is pointed at. */
  .item {
    position: relative;
  }
  .remove {
    position: absolute;
    right: 8px;
    top: 50%;
    width: 22px;
    height: 22px;
    margin-top: -11px;
    display: flex;
    align-items: center;
    justify-content: center;
    border-radius: 50%;
    color: var(--text-2);
    opacity: 0;
    transition: background-color 120ms;
  }
  .item:hover .remove,
  .remove:focus-visible {
    opacity: 1;
  }
  .remove:hover {
    background: var(--fill-hover);
    color: var(--text);
  }
  .item:hover .recent .when,
  .item:hover .recent .unread,
  .item:has(.remove:focus-visible) .recent .when,
  .item:has(.remove:focus-visible) .recent .unread {
    visibility: hidden;
  }
  .more {
    padding: 6px 12px;
    border-radius: var(--radius-row);
    font-size: 12px;
    color: var(--text-2);
    transition: background-color 120ms;
  }
  .more:hover,
  .more:focus-visible {
    background: var(--fill-selected);
    color: var(--text);
  }
  .meta {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 1px;
  }
  .name {
    font-weight: 600;
  }
  .path {
    font-size: 11px;
    color: var(--text-2);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .path.moved {
    color: var(--warning-text);
  }
  .when,
  .unread {
    flex-shrink: 0;
    font-size: 11px;
    color: var(--text-2);
  }
  .unread {
    display: flex;
    align-items: center;
    gap: 5px;
    font-weight: 500;
    color: var(--text);
  }
  .dot {
    width: 7px;
    height: 7px;
    border-radius: 50%;
    background: var(--unread);
  }

  .empty {
    padding: 0 12px;
    max-width: 320px;
    color: var(--text-2);
    line-height: 1.5;
  }
  .empty p {
    margin: 0;
  }
  .empty-title {
    font-weight: 600;
    color: var(--text);
    padding-bottom: 4px;
  }

  .spacer {
    flex: 1;
    min-height: 12px;
  }
  .dropzone {
    flex-shrink: 0;
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 8px;
    padding: 18px;
    border: 1.5px dashed var(--border-strong);
    border-radius: 12px;
    font-size: 12px;
    color: var(--text-2);
    transition:
      border-color 160ms,
      background-color 160ms,
      color 160ms;
  }
  .dropzone.active {
    border-color: var(--accent);
    background: var(--accent-soft);
    color: var(--text);
  }
</style>
