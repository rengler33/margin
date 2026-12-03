<script lang="ts">
  import { onMount } from "svelte";
  import { app } from "../app.svelte";
  import { backend } from "../ipc";
  import type { FileChange, ProjectState } from "../types";
  import Editor from "./Editor.svelte";
  import Inspector from "./Inspector.svelte";
  import ProjectMenu from "./ProjectMenu.svelte";
  import Sidebar from "./Sidebar.svelte";
  import Toolbar from "./Toolbar.svelte";
  import UnreadBanner from "./UnreadBanner.svelte";

  let editor = $state<Editor>();
  let sidebar = $state<Sidebar>();
  let toolbar = $state<Toolbar>();
  let projectMenu = $state(false);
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
    } catch (e) {
      app.fail(e);
    }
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

  function onMenu(id: string) {
    switch (id) {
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
        app.toggleInspector();
        break;
      case "filter-files":
        if (!app.sidebar) app.toggleSidebar();
        requestAnimationFrame(() => sidebar?.focusFilter());
        break;
      case "reading-settings":
        toolbar?.openSettings();
        break;
      case "mark-read":
        void markRead();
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
    p: "filter-files",
    ",": "reading-settings",
  };
  function onKey(event: KeyboardEvent) {
    if (!backend.mock || !(event.metaKey || event.ctrlKey) || event.altKey) return;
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
      backend.on<[string, string]>("settings:changed", ([key, value]) =>
        app.applySetting(key, value),
      ),
      backend.on<string>("menu", onMenu),
      backend.on<string>("app:error", (message) => app.fail(message)),
      backend.onCloseRequested(() => editor?.flush() ?? Promise.resolve()),
    ];

    // Losing focus is the cue that an agent may be about to read the file.
    const onBlur = () => void editor?.flush();
    window.addEventListener("blur", onBlur);
    window.addEventListener("keydown", onKey);
    const clock = setInterval(() => (now = Date.now()), 30_000);

    return () => {
      window.removeEventListener("blur", onBlur);
      window.removeEventListener("keydown", onKey);
      clearInterval(clock);
      for (const s of subscriptions) void s.then((off) => off());
    };
  });
</script>

<div class="window">
  <div class="slot left" class:closed={!app.sidebar} inert={!app.sidebar}>
    <Sidebar bind:this={sidebar} onSelect={selectFile} onSwitchProject={() => (projectMenu = true)} />
  </div>

  <div class="main">
    <Toolbar bind:this={toolbar} onNextChange={() => editor?.nextChange()} {now} />
    <div class="body">
      <main>
        <UnreadBanner onReview={() => editor?.nextChange()} onMarkRead={markRead} />
        <Editor bind:this={editor} />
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
        {/if}
      </main>
      <div class="slot right" class:closed={!app.inspector} inert={!app.inspector}>
        <Inspector {now} />
      </div>
    </div>
  </div>

  {#if projectMenu}
    <ProjectMenu onClose={() => (projectMenu = false)} onOpen={replaceProject} />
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

  /* Panels slide rather than pop. The slot keeps the panel's width so its
     content doesn't reflow mid-animation. */
  .slot {
    flex-shrink: 0;
    display: flex;
    min-height: 0;
    transition:
      margin 260ms var(--ease-out),
      visibility 0s linear 0s;
  }
  .slot.left.closed {
    margin-left: calc(var(--sidebar-width) * -1);
    visibility: hidden;
    transition-delay: 0s, 260ms;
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
    padding: 8px 8px 8px 14px;
    border-radius: 12px;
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
