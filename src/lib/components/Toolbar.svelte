<script lang="ts">
  import { app } from "../app.svelte";
  import { authorLabel, dirName, fileName, relativeTime } from "../format";
  import type { Mode } from "../types";
  import Icon from "./Icon.svelte";
  import ReadingSettings from "./ReadingSettings.svelte";
  import TrafficLights from "./TrafficLights.svelte";

  let { onReview, now }: { onReview: () => void; now: number } = $props();

  let settingsOpen = $state(false);
  export function openSettings() {
    settingsOpen = true;
  }

  const MODES: Array<{ id: Mode; label: string }> = [
    { id: "read", label: "Read" },
    { id: "live", label: "Live" },
    { id: "source", label: "Source" },
  ];

  const title = $derived(app.selected ? fileName(app.selected.relPath) : (app.project?.name ?? ""));

  const subtitle = $derived.by(() => {
    const doc = app.doc;
    if (!doc || !app.selected) return "";
    const parts: string[] = [];
    const dir = dirName(doc.relPath);
    if (dir) parts.push(dir);
    const when = relativeTime(doc.revision.createdAt, now);
    if (doc.revision.baseline) {
      parts.push(`First seen ${when}`);
    } else {
      const who = authorLabel(doc.revision.authorKind, doc.revision.authorName);
      parts.push(`Edited by ${who === "You" ? "you" : who} ${when}`);
    }
    return parts.join(" · ");
  });

  const changes = $derived(app.doc?.unread?.changes ?? 0);
  const back = $derived(app.backTarget);
  const forward = $derived(app.forwardTarget);
</script>

<header class="toolbar" class:edge={!app.sidebarShown} data-tauri-drag-region>
  {#if !app.sidebarShown}
    <TrafficLights />
    <button class="icon-button" aria-label="Show sidebar" onclick={() => app.toggleSidebar()}>
      <Icon name="sidebar" size={18} />
    </button>
  {/if}

  <div class="nav" role="group" aria-label="Document history">
    <button
      class="icon-button"
      aria-label="Back"
      title={back ? `Back to ${fileName(back.relPath)}` : "Back"}
      disabled={!back}
      onclick={() => app.go("back")}
    >
      <Icon name="back" size={18} stroke={1.75} />
    </button>
    <button
      class="icon-button"
      aria-label="Forward"
      title={forward ? `Forward to ${fileName(forward.relPath)}` : "Forward"}
      disabled={!forward}
      onclick={() => app.go("forward")}
    >
      <Icon name="forward" size={18} stroke={1.75} />
    </button>
  </div>

  <div class="titles" data-tauri-drag-region>
    <span class="title" data-tauri-drag-region>{title}</span>
    {#if subtitle}<span class="subtitle" data-tauri-drag-region>{subtitle}</span>{/if}
  </div>

  <div class="segmented" role="group" aria-label="View mode">
    {#each MODES as mode (mode.id)}
      <button aria-pressed={app.mode === mode.id} onclick={() => app.setMode(mode.id)}>
        {mode.label}
      </button>
    {/each}
  </div>

  <div class="actions" data-tauri-drag-region>
    {#if changes > 0}
      <button
        class="changes"
        onclick={onReview}
        aria-label="Changes"
        title="Review what changed since you last read"
      >
        <Icon name="changes" />
        <span class="word">Changes</span>
        <span class="badge">{changes}</span>
      </button>
    {/if}
    <button class="icon-button" aria-label="Full history" title="Full history" onclick={() => (app.historyOpen = true)}>
      <Icon name="history" size={18} />
    </button>
    <div class="anchor">
      <button
        class="icon-button aa"
        aria-label="Reading font and size"
        aria-expanded={settingsOpen}
        onclick={() => (settingsOpen = !settingsOpen)}
      >
        Aa
      </button>
      {#if settingsOpen}
        <ReadingSettings onClose={() => (settingsOpen = false)} />
      {/if}
    </div>
    <button
      class="icon-button"
      aria-label={app.inspector ? "Hide history" : "Show history"}
      aria-pressed={app.inspector}
      onclick={() => app.toggleInspector()}
    >
      <Icon name="inspector" size={18} />
    </button>
  </div>
</header>

<style>
  .toolbar {
    container-type: inline-size;
    height: var(--toolbar-height);
    flex-shrink: 0;
    display: flex;
    align-items: center;
    gap: 12px;
    padding: 0 12px 0 10px;
    background: var(--bg);
    border-bottom: 1px solid var(--border);
  }
  /* With the sidebar hidden the bar reaches the window edge, where the
     traffic lights sit on macOS. */
  .toolbar.edge {
    padding-left: 0;
    gap: 8px;
  }
  :global(:root:not([data-platform="macos"])) .toolbar.edge {
    padding-left: 12px;
  }

  .nav {
    display: flex;
    flex-shrink: 0;
  }
  .nav .icon-button {
    width: 28px;
  }
  /* The pair sits beside the sidebar button as one cluster. */
  .edge .nav {
    margin-left: -4px;
  }

  .titles {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
  }
  .title {
    font-weight: 600;
  }
  .subtitle {
    font-size: 11px;
    color: var(--text-2);
  }
  .title,
  .subtitle {
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .actions {
    flex: 1;
    display: flex;
    justify-content: flex-end;
    align-items: center;
    gap: 4px;
    /* In a narrow window the title gives way, never these. */
    min-width: max-content;
  }
  .changes {
    height: 28px;
    display: flex;
    align-items: center;
    gap: 6px;
    padding: 0 10px;
    border-radius: 6px;
    white-space: nowrap;
    transition: background-color 120ms;
  }
  .changes:hover {
    background: var(--fill-hover);
  }
  .changes:active {
    background: var(--fill);
  }
  /* As the bar narrows, the title keeps what room there is. */
  @container (max-width: 640px) {
    .word {
      display: none;
    }
  }
  @container (max-width: 540px) {
    .segmented > button {
      padding: 0 10px;
    }
  }
  .badge {
    padding: 1px 6px;
    border-radius: 9px;
    background: var(--ai-text);
    color: #ffffff;
    font-size: 11px;
    font-weight: 600;
  }
  @media (prefers-color-scheme: dark) {
    .badge {
      color: #1c1c1e;
    }
  }
  .anchor {
    position: relative;
  }
  .aa {
    width: auto;
    padding: 0 10px;
    font-family: var(--font-serif);
    font-size: 16px;
    color: var(--text);
  }
</style>
