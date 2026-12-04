<script lang="ts">
  import { app } from "../app.svelte";
  import Checkpoints from "./Checkpoints.svelte";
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

  const open = $derived(app.threads.filter((t) => t.status === "open").length);
  // Review is driven from the timeline, so history is what shows there.
  const tab = $derived(app.review ? "changes" : app.inspectorTab);
</script>

<aside class="inspector" aria-label="Threads and history">
  <div class="tabs">
    <div class="segmented" role="tablist">
      <button
        role="tab"
        aria-selected={tab === "threads"}
        disabled={app.review !== null}
        onclick={() => app.showTab("threads")}
      >
        Threads{open ? ` · ${open}` : ""}
      </button>
      <button role="tab" aria-selected={tab === "changes"} onclick={() => app.showTab("changes")}>
        Changes
      </button>
      <button
        role="tab"
        aria-selected={tab === "history"}
        disabled={app.review !== null}
        onclick={() => app.showTab("history")}
      >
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
</aside>

<style>
  .inspector {
    width: var(--inspector-width);
    flex-shrink: 0;
    display: flex;
    flex-direction: column;
    min-height: 0;
    background: var(--bg-inspector);
    border-left: 1px solid var(--border);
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
  .segmented button:disabled {
    opacity: 0.5;
  }
</style>
