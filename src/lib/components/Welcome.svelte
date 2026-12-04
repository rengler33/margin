<script lang="ts">
  import { onMount } from "svelte";
  import { backend } from "../ipc";
  import { avatarColor, dayLabel, initials, plural, shortcut, thisMachine } from "../format";
  import type { RecentProject } from "../types";
  import AppIcon from "./AppIcon.svelte";
  import Icon from "./Icon.svelte";
  import TrafficLights from "./TrafficLights.svelte";

  let recents = $state<RecentProject[]>([]);
  let loaded = $state(false);
  let dropping = $state(false);
  let busy = $state(false);
  let error = $state<string | null>(null);

  const mac = backend.platform === "macos";

  async function refresh() {
    try {
      recents = await backend.recentProjects();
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

  function openRecent(project: RecentProject) {
    if (project.missing) {
      void run(async () => {
        if (await backend.relinkProject(project.id)) await refresh();
      });
    } else {
      void run(() => backend.openProject(project.path));
    }
  }

  function subtitle(project: RecentProject): string {
    if (project.kind === "file") return project.displayPath;
    return `${project.displayPath} · ${plural(project.markdownFiles, "markdown file")}`;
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
      <div class="title">
        <h1>Margin</h1>
        <p>Read, edit and review the specs you write with AI, one turn at a time.</p>
      </div>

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

    <p class="promise">
      Comments and history stay on {thisMachine(backend.platform)}. Your repository only ever gets
      your markdown.
    </p>
  </section>

  <section class="recents" aria-label="Recent projects">
    {#if recents.length}
      <h2>Recent projects</h2>
      <ul>
        {#each recents as project (project.id)}
          <li>
            <button class="recent" onclick={() => openRecent(project)} disabled={busy}>
              {#if project.missing}
                <span class="avatar missing"><Icon name="relink" stroke={1.6} /></span>
              {:else}
                <span class="avatar" style:background={avatarColor(project.name)}>
                  {initials(project.name)}
                </span>
              {/if}
              <span class="meta">
                <span class="name">{project.name}</span>
                {#if project.missing}
                  <span class="path moved">
                    {project.kind === "file" ? "File" : "Folder"} moved · Relink…
                  </span>
                {:else}
                  <span class="path">{subtitle(project)}</span>
                {/if}
              </span>
              {#if project.unread > 0 && !project.missing}
                <span class="unread"><span class="dot"></span>{project.unread} unread</span>
              {:else}
                <span class="when">{dayLabel(project.lastOpenedAt)}</span>
              {/if}
            </button>
          </li>
        {/each}
      </ul>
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
    align-items: flex-start;
    gap: 20px;
  }
  .title {
    display: flex;
    flex-direction: column;
    gap: 8px;
  }
  h1 {
    margin: 0;
    font-family: var(--font-serif);
    font-size: 40px;
    font-weight: 600;
    letter-spacing: -0.01em;
    line-height: 1.1;
  }
  .title p {
    margin: 0;
    max-width: 340px;
    font-size: 15px;
    line-height: 1.5;
    color: var(--text-quiet);
  }

  .actions {
    display: flex;
    flex-direction: column;
    gap: 8px;
    width: 300px;
    margin-top: 8px;
  }
  .actions button {
    height: 36px;
    display: flex;
    align-items: center;
    gap: 10px;
    padding: 0 14px;
    border-radius: 9px;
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
    background: var(--bg-raised);
    border: 1px solid var(--border-strong);
  }
  .secondary:hover {
    background: var(--fill-hover);
  }
  .secondary kbd {
    color: var(--text-2);
  }
  button:disabled {
    opacity: 0.6;
  }

  .error {
    margin: 0;
    max-width: 340px;
    font-size: 12px;
    line-height: 1.45;
    color: var(--del-text);
    user-select: text;
    -webkit-user-select: text;
  }
  .promise {
    margin: 0;
    max-width: 360px;
    font-size: 12px;
    line-height: 1.5;
    color: var(--text-2);
  }

  .recents {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    padding: var(--toolbar-height) 20px 20px;
    background: var(--bg-sidebar);
    border-left: 1px solid var(--border);
  }
  h2 {
    margin: 0;
    padding: 0 12px 8px;
    font-size: 11px;
    font-weight: 600;
    letter-spacing: 0.02em;
    color: var(--text-2);
  }
  ul {
    list-style: none;
    margin: 0;
    padding: 0;
    display: flex;
    flex-direction: column;
    gap: 2px;
    overflow-y: auto;
    min-height: 0;
  }
  .recent {
    width: 100%;
    display: flex;
    align-items: center;
    gap: 12px;
    padding: 10px 12px;
    border-radius: 10px;
    text-align: left;
    transition: background-color 120ms;
  }
  .recent:hover,
  .recent:focus-visible {
    background: var(--fill-selected);
  }
  .avatar {
    width: 32px;
    height: 32px;
    border-radius: 8px;
    flex-shrink: 0;
    display: flex;
    align-items: center;
    justify-content: center;
    color: #ffffff;
    font-weight: 600;
    font-size: 12px;
  }
  .avatar.missing {
    background: var(--bg-raised);
    border: 1px dashed var(--text-4);
    color: var(--text-2);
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
