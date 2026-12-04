<script lang="ts">
  import { app } from "../app.svelte";
  import Checkpoints from "./Checkpoints.svelte";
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

<aside class="inspector" class:ruled={app.review !== null || app.asOf !== null} aria-label="Threads and history">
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
    /* A floating panel, the sidebar's counterpart: under the toolbar, a gap
       in from the window's edge. Its slot keeps the full width, which the
       toolbar's last column stands over. */
    width: calc(var(--inspector-width) - var(--panel-gap));
    margin: 0 var(--panel-gap) var(--panel-gap) 0;
    flex-shrink: 0;
    display: flex;
    flex-direction: column;
    min-height: 0;
    background: var(--bg-inspector);
    border-radius: var(--radius-panel);
    box-shadow: var(--panel-shadow);
  }
  /* Under a bar with a rule (a review, an older version) it stands clear
     of the rule. */
  .inspector.ruled {
    margin-top: var(--panel-gap);
  }
  .tabs {
    flex-shrink: 0;
    padding: 12px 16px 8px;
  }
  .segmented {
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
