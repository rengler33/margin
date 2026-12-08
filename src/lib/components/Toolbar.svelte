<script lang="ts">
  import { app } from "../app.svelte";
  import { dismissable } from "../actions";
  import { dirName, fileName, shortCommit, stamp } from "../format";
  import type { Checkpoint } from "../review/checkpoints";
  import type { Mode } from "../types";
  import Icon from "./Icon.svelte";
  import TrafficLights from "./TrafficLights.svelte";

  let {
    onReview,
    onRestore,
  }: {
    onReview: () => void;
    /** Put the old version being looked at back on disk. */
    onRestore: (point: Checkpoint) => void;
  } = $props();

  const MODES: Array<{ id: Mode; label: string }> = [
    { id: "read", label: "Read" },
    { id: "live", label: "Edit" },
    { id: "source", label: "Raw" },
  ];

  const title = $derived(app.selected ? fileName(app.selected.relPath) : (app.project?.name ?? ""));

  // An old version can be read, rendered or as source, but not edited.
  const past = $derived(app.asOf !== null);

  /** The folder the file is in, when it isn't the project's own; or, over an
   * old version, what is being looked at, as the review bar says of itself. */
  const subtitle = $derived(
    past ? "Viewing an older version" : app.doc && app.selected ? dirName(app.doc.relPath) : "",
  );
  const modes = $derived(past ? MODES.filter((m) => m.id !== "live") : MODES);
  const mode = $derived<Mode>(past && app.mode === "live" ? "read" : app.mode);

  // What can be done with the old version on screen.
  let confirming = $state(false);
  const when = $derived.by(() => {
    const asOf = app.asOf;
    if (asOf === null) return "";
    if (asOf.type === "commit") return `commit ${shortCommit(asOf.id)}`;
    const turn = app.timeline?.entries.find((e) => e.type === "turn" && e.lastRev === asOf.id);
    return turn?.type === "turn" ? stamp(turn.endedAt) : "";
  });
  function compare() {
    if (app.asOf === null) return;
    app.startReview({ from: app.asOf, to: { type: "now" } });
  }
  $effect(() => {
    if (!past) confirming = false;
  });

  const changes = $derived(app.doc?.unread?.changes ?? 0);
  const back = $derived(app.backTarget);
  const forward = $derived(app.forwardTarget);
</script>

<header
  class="toolbar"
  class:edge={!app.sidebarShown}
  class:past
  data-tauri-drag-region
>
  <div class="lead" data-tauri-drag-region>
    {#if !app.sidebarShown}
      <TrafficLights />
      <div class="glass">
        <button class="icon-button" aria-label="Show sidebar" onclick={() => app.toggleSidebar()}>
          <Icon name="sidebar" size={18} />
        </button>
      </div>
    {/if}

    {#if !past}
      <div class="nav glass" role="group" aria-label="Document history">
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
    {/if}

    <div class="titles" data-tauri-drag-region>
      <span class="title" data-tauri-drag-region>{title}</span>
      {#if subtitle}<span class="subtitle" data-tauri-drag-region>{subtitle}</span>{/if}
    </div>
  </div>

  <!-- The switch doesn't take focus on a click, so the document keeps the
       keyboard, and its cursor, from one mode to the next. -->
  {#if app.selected}
    <div class="segmented glass" role="group" aria-label="View mode">
      {#each modes as option (option.id)}
        <button
          class:edit={option.id === "live"}
          aria-pressed={mode === option.id}
          onmousedown={(e) => e.preventDefault()}
          onclick={() => app.setMode(option.id)}
        >
          {option.label}
        </button>
      {/each}
    </div>
  {:else}
    <!-- No document, no mode to show it in. The bar keeps its three columns. -->
    <div></div>
  {/if}

  <div class="actions" class:past data-tauri-drag-region>
    {#if past}
      <!-- Where the review bar keeps Restore and Done. -->
      <button class="plain" onclick={compare}>Compare with now</button>
      <div class="anchor">
        <button class="plain" aria-expanded={confirming} onclick={() => (confirming = !confirming)}>
          Restore this version
        </button>
        {#if confirming}
          <div class="confirm" role="dialog" aria-label="Restore this version" use:dismissable={() => (confirming = false)}>
            <p>
              Replace the file on disk with the version from <strong>{when}</strong>? What’s there
              now stays in history.
            </p>
            <div class="confirm-actions">
              <button class="plain" onclick={() => (confirming = false)}>Cancel</button>
              <button
                class="primary"
                onclick={() => {
                  confirming = false;
                  if (app.asOf !== null) onRestore(app.asOf);
                }}
              >
                Restore
              </button>
            </div>
          </div>
        {/if}
      </div>
      <button class="primary" onclick={() => app.done()}>Done</button>
    {:else}
      {#if changes > 0}
        <button
          class="changes glass"
          onclick={onReview}
          aria-label="Changes"
          title="Review what changed since you last read"
        >
          <Icon name="changes" />
          <span class="word">Changes</span>
          <span class="badge">{changes}</span>
        </button>
      {/if}
      <!-- Once open, the panel carries its own button, as the sidebar does. -->
      {#if !app.panelShown && app.selected}
        <div class="glass">
          <button
            class="icon-button"
            aria-label="Show threads, changes and history"
            onclick={() => app.togglePanel()}
          >
            <Icon name="inspector" size={18} />
          </button>
        </div>
      {/if}
    {/if}
  </div>
</header>

<style>
  /* The bar spans the document alone, between the two panels, and the mode
     switch stays centred over it: two equal columns flank it. The review
     bar does the same, so the middle doesn't move between the two. */
  .toolbar {
    container-type: inline-size;
    height: var(--toolbar-height);
    flex-shrink: 0;
    display: grid;
    grid-template-columns: minmax(min-content, 1fr) auto minmax(min-content, 1fr);
    align-items: center;
    position: relative;
    z-index: 6;
    background: var(--bg);
  }
  /* No rule under the bar: the document fades out as it scrolls up to the
     glass, the way content meets a toolbar on macOS. */
  .toolbar::after {
    content: "";
    position: absolute;
    top: 100%;
    left: 0;
    right: 0;
    z-index: -1;
    height: 16px;
    background: linear-gradient(var(--bg), transparent);
    pointer-events: none;
  }

  /* Looking at an old version is a mode of its own, as reviewing is, and the
     bar takes the same tone to say so. */
  .past:not(.edge) .lead {
    padding-left: 20px;
  }
  .lead {
    height: 100%;
    min-width: 0;
    display: flex;
    align-items: center;
    gap: 12px;
    padding-left: 14px;
  }
  /* With the sidebar hidden the bar reaches the window edge, where the
     traffic lights sit on macOS. */
  .edge .lead {
    padding-left: 0;
    gap: 8px;
  }
  :global(:root:not([data-platform="macos"])) .edge .lead {
    padding-left: 12px;
  }

  .nav {
    display: flex;
    flex-shrink: 0;
  }
  .nav .icon-button {
    width: 30px;
  }

  .titles {
    /* Takes what room there is without asking for any: the title gives way
       before the switch is pushed off centre. */
    flex: 1 1 0;
    width: 0;
    min-width: 0;
    display: flex;
    flex-direction: column;
  }
  .segmented {
    margin: 0 12px;
  }
  /* While you are editing, the switch wears your colour: what you type
     will go into the history as yours. */
  .segmented > .edit[aria-pressed="true"] {
    background: var(--you);
    color: var(--on-accent);
    box-shadow: none;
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
    grid-column: 3;
    justify-self: end;
    display: flex;
    align-items: center;
    gap: 8px;
    padding-right: 14px;
    /* In a narrow window the title gives way, never these. */
    min-width: max-content;
  }
  .actions.past {
    gap: 8px;
  }
  .anchor {
    position: relative;
  }
  .plain,
  .primary {
    height: 28px;
    padding: 0 14px;
    border-radius: var(--radius-control);
    font-size: 12px;
    white-space: nowrap;
    transition: background-color 120ms;
  }
  .plain {
    border: 1px solid var(--border-strong);
    background: var(--bg-raised);
  }
  .plain:hover {
    background: var(--fill-hover);
  }
  /* In the bar itself they are glass, like the controls beside them. */
  .actions > .plain,
  .actions > .anchor > .plain {
    height: var(--control-height);
    padding: 0 16px;
    border: 0;
    background: var(--glass);
    box-shadow: var(--glass-shadow);
    -webkit-backdrop-filter: var(--glass-blur);
    backdrop-filter: var(--glass-blur);
    font-size: 13px;
  }
  .actions > .plain:hover,
  .actions > .anchor > .plain:hover {
    background: color-mix(in srgb, var(--glass), var(--text) 5%);
  }
  .actions > .primary {
    height: var(--control-height);
    padding: 0 18px;
    font-size: 13px;
  }
  .primary {
    background: var(--accent-fill);
    color: var(--on-accent);
    font-weight: 500;
  }
  .primary:hover {
    background: var(--accent-hover);
  }
  .confirm {
    position: absolute;
    top: calc(100% + 8px);
    right: 0;
    z-index: 30;
    width: 300px;
    padding: 14px;
    background: var(--bg-raised);
    border: 1px solid var(--border-strong);
    border-radius: 16px;
    box-shadow: var(--shadow-popover);
    animation: pop 160ms var(--ease-out);
  }
  @keyframes pop {
    from {
      opacity: 0;
      transform: translateY(-4px);
    }
  }
  .confirm p {
    margin: 0 0 12px;
    line-height: 1.45;
  }
  .confirm strong {
    font-weight: 600;
  }
  .confirm-actions {
    display: flex;
    justify-content: flex-end;
    gap: 6px;
  }
  .changes {
    gap: 6px;
    padding: 0 10px 0 12px;
    white-space: nowrap;
    transition: background-color 120ms;
  }
  .changes:hover {
    background: color-mix(in srgb, var(--glass), var(--text) 5%);
  }
  .changes:active {
    background: color-mix(in srgb, var(--glass), var(--text) 10%);
  }
  /* Beside the panel in a narrow window there is no room left for a title
     once the switch is centred; a sliver of one is worse than none. */
  @container (max-width: 600px) {
    .titles {
      display: none;
    }
  }
  /* As the bar narrows, the title keeps what room there is. */
  @container (max-width: 560px) {
    .word {
      display: none;
    }
  }
  @container (max-width: 460px) {
    .segmented > button {
      padding: 0 10px;
    }
  }
  .badge {
    min-width: 18px;
    padding: 2px 6px;
    border-radius: var(--radius-control);
    background: var(--accent-fill);
    color: var(--on-accent);
    font-size: 11px;
    font-weight: 600;
    line-height: 14px;
    text-align: center;
    font-variant-numeric: tabular-nums;
  }
</style>
