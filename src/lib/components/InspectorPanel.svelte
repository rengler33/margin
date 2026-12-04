<script lang="ts">
  import { app } from "../app.svelte";
  import Checkpoints from "./Checkpoints.svelte";
  import Icon from "./Icon.svelte";
  import ReadingSettings from "./ReadingSettings.svelte";
  import Threads from "./Threads.svelte";
  import Timeline from "./Timeline.svelte";

  let {
    now,
    onShowThread,
    onPrompt,
  }: {
    now: number;
    /** Bring a thread's text into view in the editor. */
    onShowThread: (id: number) => void;
    /** Build the "copy as prompt" text for a thread. */
    onPrompt: (id: number) => string | null;
  } = $props();

  let settingsOpen = $state(false);
  export function openSettings() {
    settingsOpen = true;
  }

  const open = $derived(app.threads.filter((t) => t.status === "open").length);
  // A comparison is chosen and shown from the Changes tab.
  const tab = $derived(app.review ? "changes" : app.inspectorTab);
</script>

<aside class="inspector" aria-label="Threads and history">
  <div class="tabs">
    <div class="segmented" role="tablist">
      <button role="tab" aria-selected={tab === "threads"} onclick={() => app.showTab("threads")}>
        Threads{open ? ` · ${open}` : ""}
      </button>
      <button role="tab" aria-selected={tab === "changes"} onclick={() => app.showTab("changes")}>
        Changes
      </button>
      <button role="tab" aria-selected={tab === "history"} onclick={() => app.showTab("history")}>
        History
      </button>
    </div>
    <!-- A review keeps the panel open: it is how the comparison is chosen. -->
    {#if !app.review}
      <button class="icon-button" aria-label="Hide the panel" onclick={() => app.toggleInspector()}>
        <Icon name="inspector" size={18} />
      </button>
    {/if}
  </div>
  {#if tab === "threads"}
    <Threads {now} {onShowThread} {onPrompt} />
  {:else if tab === "changes"}
    <Timeline {now} />
  {:else}
    <Checkpoints {now} />
  {/if}

  <footer>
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
  </footer>
</aside>

<style>
  .inspector {
    /* A floating panel, the sidebar's counterpart: the window's full
       height, a gap in from its edge. */
    width: calc(var(--inspector-width) - var(--panel-gap));
    margin: var(--panel-gap) var(--panel-gap) var(--panel-gap) 0;
    flex-shrink: 0;
    display: flex;
    flex-direction: column;
    min-height: 0;
    background: var(--bg-inspector);
    border-radius: var(--radius-panel);
    box-shadow: var(--panel-shadow);
  }

  /* Level with the toolbar's controls, as the sidebar's top row is. */
  .tabs {
    flex-shrink: 0;
    height: calc(var(--toolbar-height) - var(--panel-gap) * 2);
    display: flex;
    align-items: center;
    gap: 6px;
    padding: 0 8px 0 12px;
  }
  .segmented {
    flex: 1;
    min-width: 0;
    display: flex;
  }
  .segmented button {
    flex: 1;
    padding: 0 8px;
  }
  footer {
    flex-shrink: 0;
    display: flex;
    padding: 8px 12px;
    border-top: 1px solid var(--border);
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
