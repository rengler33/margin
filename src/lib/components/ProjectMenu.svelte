<script lang="ts">
  import { onMount } from "svelte";
  import { app } from "../app.svelte";
  import { backend } from "../ipc";
  import { dismissable } from "../actions";
  import { avatarColor, initials, shortcut } from "../format";
  import type { RecentProject } from "../types";
  import Icon from "./Icon.svelte";

  let {
    onClose,
    onOpen,
  }: {
    onClose: () => void;
    /** Run an action that replaces the open project. */
    onOpen: (action: () => Promise<unknown>) => void;
  } = $props();

  let recents = $state<RecentProject[]>([]);

  onMount(() => {
    backend
      .recentProjects()
      .then((list) => {
        recents = list.filter((p) => p.id !== app.project?.id && !p.missing).slice(0, 6);
      })
      .catch(() => {});
  });

  const pick = (action: () => Promise<unknown>) => {
    onClose();
    onOpen(action);
  };
</script>

<div class="menu" role="menu" aria-label="Projects" use:dismissable={onClose}>
  {#if recents.length}
    <div class="label">Recent projects</div>
    {#each recents as project (project.id)}
      <button role="menuitem" onclick={() => pick(() => backend.openProject(project.path))}>
        <span class="avatar" style:background={avatarColor(project.name)}>{initials(project.name)}</span>
        <span class="name">{project.name}</span>
        {#if project.unread > 0}<span class="dot" aria-label="Has unread changes"></span>{/if}
      </button>
    {/each}
    <hr />
  {/if}
  <button role="menuitem" onclick={() => pick(() => backend.pickProjectFolder())}>
    <span class="glyph"><Icon name="folder" /></span>
    <span class="name">Open Project Folder…</span>
    <kbd>{shortcut(backend.platform, "⌘O")}</kbd>
  </button>
  <button role="menuitem" onclick={() => pick(() => backend.pickSingleFile())}>
    <span class="glyph"><Icon name="file" /></span>
    <span class="name">Open a Single File…</span>
    <kbd>{shortcut(backend.platform, "⇧⌘O")}</kbd>
  </button>
  <hr />
  <button role="menuitem" onclick={() => pick(() => backend.closeProject())}>
    <span class="glyph"><Icon name="close" /></span>
    <span class="name">Close Project</span>
  </button>
</div>

<style>
  .menu {
    position: absolute;
    top: 100px;
    left: 12px;
    z-index: 30;
    width: 280px;
    padding: 6px;
    display: flex;
    flex-direction: column;
    background: var(--bg-raised);
    border: 1px solid var(--border-strong);
    border-radius: 12px;
    box-shadow: var(--shadow-popover);
    transform-origin: top left;
    animation: pop 180ms var(--ease-out);
  }
  @keyframes pop {
    from {
      opacity: 0;
      transform: scale(0.96) translateY(-4px);
    }
  }
  .label {
    padding: 6px 8px 4px;
    font-size: 11px;
    font-weight: 600;
    letter-spacing: 0.02em;
    color: var(--text-2);
  }
  button {
    height: 30px;
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 0 8px;
    border-radius: 7px;
    text-align: left;
  }
  button:hover,
  button:focus-visible {
    background: var(--accent-fill);
    color: var(--on-accent);
    outline: none;
  }
  button:hover kbd,
  button:hover .glyph,
  button:focus-visible kbd,
  button:focus-visible .glyph {
    color: inherit;
  }
  .avatar {
    width: 18px;
    height: 18px;
    border-radius: 5px;
    flex-shrink: 0;
    display: flex;
    align-items: center;
    justify-content: center;
    color: #ffffff;
    font-size: 8px;
    font-weight: 700;
  }
  .glyph {
    width: 18px;
    display: flex;
    justify-content: center;
    color: var(--text-2);
  }
  .name {
    flex: 1;
    min-width: 0;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  kbd {
    font: inherit;
    font-size: 12px;
    color: var(--text-2);
  }
  .dot {
    width: 7px;
    height: 7px;
    border-radius: 50%;
    background: var(--unread);
  }
  hr {
    height: 1px;
    margin: 5px 8px;
    border: 0;
    background: var(--border);
  }
</style>
