<script lang="ts">
  import { app } from "../app.svelte";
  import { dismissable } from "../actions";
  import { fileName, pointKey, pointLabel, pointOptions } from "../format";
  import type { DiffStyle, Point } from "../types";
  import Icon from "./Icon.svelte";
  import PointPicker from "./PointPicker.svelte";
  import TrafficLights from "./TrafficLights.svelte";

  let {
    now,
    onMarkRead,
    onRestore,
  }: { now: number; onMarkRead: () => void; onRestore: () => void } = $props();

  const STYLES: Array<{ id: DiffStyle; label: string }> = [
    { id: "redline", label: "Redline" },
    { id: "split", label: "Side by side" },
    { id: "source", label: "Source" },
  ];

  let confirming = $state(false);

  const review = $derived(app.review!);
  const options = $derived(pointOptions(app.timeline, now));
  const label = (point: Point) => {
    const info = app.diff && [app.diff.from, app.diff.to].find((i) => pointKey(i.point) === pointKey(point));
    if (info) return pointLabel(info, now);
    return options.find((o) => pointKey(o.point) === pointKey(point))?.label ?? "…";
  };

  const sinceLastRead = $derived(review.from.type === "lastRead" && review.to.type === "now");
  // An older version on the right-hand side can be brought back.
  const restorable = $derived(review.to.type !== "now");

  const pick = (end: "from" | "to") => (point: Point) => app.startReview({ ...review, [end]: point });
</script>

<header class="toolbar" class:edge={!app.sidebarShown} data-tauri-drag-region>
  {#if !app.sidebarShown}
    <TrafficLights />
    <!-- In a narrow window the timeline has taken the sidebar's room. -->
    {#if !app.compact}
      <button class="icon-button" aria-label="Show sidebar" onclick={() => app.toggleSidebar()}>
        <Icon name="sidebar" size={18} />
      </button>
    {/if}
  {/if}

  <div class="titles" data-tauri-drag-region>
    <span class="title" data-tauri-drag-region>{app.selected ? fileName(app.selected.relPath) : ""}</span>
    <span class="subtitle" data-tauri-drag-region>Reviewing changes</span>
  </div>

  <div class="compare" data-tauri-drag-region>
    <span class="word">Compare</span>
    <PointPicker name="From" label={label(review.from)} current={review.from} {options} onPick={pick("from")} />
    <span class="arrow"><Icon name="arrow-right" /></span>
    <PointPicker name="To" label={label(review.to)} current={review.to} {options} onPick={pick("to")} />
    <span class="rule"></span>
    <div class="segmented" role="group" aria-label="Diff style">
      {#each STYLES as style (style.id)}
        <button aria-pressed={app.diffStyle === style.id} onclick={() => app.setDiffStyle(style.id)}>
          {style.label}
        </button>
      {/each}
    </div>
  </div>

  <div class="actions">
    {#if restorable}
      <div class="anchor">
        <button class="plain" aria-expanded={confirming} onclick={() => (confirming = !confirming)}>
          Restore this version…
        </button>
        {#if confirming}
          <div class="confirm" role="dialog" aria-label="Restore this version" use:dismissable={() => (confirming = false)}>
            <p>
              Replace the file on disk with <strong>{label(review.to)}</strong>? What’s there now stays
              in history.
            </p>
            <div class="confirm-actions">
              <button class="plain" onclick={() => (confirming = false)}>Cancel</button>
              <button
                class="primary"
                onclick={() => {
                  confirming = false;
                  onRestore();
                }}
              >
                Restore
              </button>
            </div>
          </div>
        {/if}
      </div>
    {/if}
    {#if sinceLastRead && app.doc?.unread}
      <button class="plain" onclick={() => app.endReview()}>Done</button>
      <button class="primary" onclick={onMarkRead}>Mark as read</button>
    {:else}
      <button class="primary" onclick={() => app.endReview()}>Done</button>
    {/if}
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
    padding: 0 12px 0 20px;
    background: var(--bg-bar);
    border-bottom: 1px solid var(--border);
  }
  .toolbar.edge {
    padding-left: 0;
    gap: 8px;
  }
  :global(:root:not([data-platform="macos"])) .toolbar.edge {
    padding-left: 12px;
  }
  .titles {
    display: flex;
    flex-direction: column;
    min-width: 0;
    flex: 0 2 auto;
  }
  /* As the bar narrows: drop the label, then the title. */
  @container (max-width: 860px) {
    .word,
    .rule {
      display: none;
    }
  }
  @container (max-width: 720px) {
    .titles {
      display: none;
    }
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
  .compare {
    flex: 1;
    min-width: 0;
    display: flex;
    justify-content: center;
    align-items: center;
    gap: 8px;
  }
  .compare :global(.picker) {
    flex: 0 1 auto;
    min-width: 68px;
  }
  .compare .segmented,
  .arrow,
  .word {
    flex-shrink: 0;
  }
  .compare .segmented button {
    padding: 0 10px;
  }
  .word {
    font-size: 12px;
    color: var(--text-2);
  }
  .arrow {
    color: var(--text-2);
    display: flex;
  }
  .rule {
    width: 1px;
    height: 20px;
    margin: 0 6px;
    background: var(--border-strong);
  }
  .actions {
    display: flex;
    align-items: center;
    gap: 6px;
    flex-shrink: 0;
  }
  .anchor {
    position: relative;
  }
  .plain,
  .primary {
    height: 28px;
    padding: 0 12px;
    border-radius: 7px;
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
    border-radius: 12px;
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
</style>
