<script lang="ts">
  import { app } from "../app.svelte";
  import Checkpoints from "./Checkpoints.svelte";
  import Icon from "./Icon.svelte";
  import ReadingSettings from "./ReadingSettings.svelte";
  import ThemeEditor from "./ThemeEditor.svelte";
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
  let coloursOpen = $state(false);
  const colours = $derived(
    app.theme.colors.length > 1
      ? `linear-gradient(155deg, ${app.theme.colors.join(", ")})`
      : app.theme.colors[0],
  );
  export function openSettings() {
    settingsOpen = true;
  }

  const open = $derived(app.threads.filter((t) => t.status === "open").length);
  // A comparison is chosen and shown from the Changes tab.
  const tab = $derived(app.review ? "changes" : app.inspectorTab);
</script>

<aside class="inspector themed" aria-label="Threads and history">
  <div class="tabs">
    <!-- On the panel's inner edge, as the sidebar's is. -->
    <button class="icon-button" aria-label="Hide the panel" onclick={() => app.togglePanel()}>
      <Icon name="inspector" size={18} />
    </button>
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
    <button
      class="icon-button vim"
      class:on={app.vim}
      aria-label="Vim mode"
      aria-pressed={app.vim}
      title={app.vim ? "Turn Vim Mode Off" : "Turn Vim Mode On"}
      onclick={() => app.toggleVim()}
    >
      vim
    </button>
    <div class="anchor">
      <button
        class="icon-button"
        aria-label="Colours"
        title="Colours"
        aria-expanded={coloursOpen}
        onclick={() => (coloursOpen = !coloursOpen)}
      >
        <span class="colours" class:off={app.theme.intensity === 0} style:background={colours}></span>
      </button>
      {#if coloursOpen}
        <ThemeEditor onClose={() => (coloursOpen = false)} />
      {/if}
    </div>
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
    background-color: var(--bg-inspector);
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
    padding: 0 12px 0 8px;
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
    justify-content: flex-end;
    gap: 2px;
    padding: 8px 12px;
    border-top: 1px solid var(--border);
  }
  .anchor {
    position: relative;
  }
  .colours {
    width: 16px;
    height: 16px;
    border-radius: 50%;
    box-shadow: inset 0 0 0 1px var(--border-strong);
  }
  /* The colours, not yet put on the window. */
  .colours.off {
    opacity: 0.45;
  }
  /* A word in the face of what it changes: the keys, as Aa is in the face
     of the reading. The accent while it is on, as the sidebar's toggles. */
  .vim {
    width: auto;
    padding: 0 9px;
    font-family: var(--font-mono);
    font-size: 12px;
    font-weight: 500;
  }
  .vim.on,
  .vim.on:hover {
    color: var(--accent);
  }
  .aa {
    width: auto;
    padding: 0 10px;
    font-family: var(--font-serif);
    font-size: 16px;
    color: var(--text);
  }
</style>
