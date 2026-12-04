<script lang="ts">
  // The History tab: the selected file as it stood after each change, back
  // to when Margin first saw it. Where the Changes tab lists what was done,
  // this lists what the file was; picking one shows it whole, in place of
  // the live document.
  import { app } from "../app.svelte";
  import { authorLabel, clockTime, dayLabel } from "../format";
  import type { TurnInfo } from "../types";

  let { now }: { now: number } = $props();

  const timeline = $derived(app.timeline);
  /** Newest first. Every turn left the file at a version worth returning to. */
  const points = $derived(
    (timeline?.entries ?? []).filter((e): e is { type: "turn" } & TurnInfo => e.type === "turn"),
  );
  const days = $derived.by(() => {
    const out: Array<{ label: string; points: TurnInfo[] }> = [];
    for (const point of points) {
      const label = dayLabel(point.endedAt, now);
      const day = out[out.length - 1];
      if (day && day.label === label) day.points.push(point);
      else out.push({ label, points: [point] });
    }
    return out;
  });

  const current = (point: TurnInfo) => point.lastRev === timeline?.currentRev;
  const showing = (point: TurnInfo) => (app.asOf === null ? current(point) : app.asOf === point.lastRev);
  const who = (point: TurnInfo) =>
    point.baseline ? "First seen" : authorLabel(point.authorKind, point.authorName);
</script>

<div class="checkpoints">
  {#if !app.doc}
    <p class="note">Open a file to see its history.</p>
  {:else if timeline}
    {#each days as day (day.label)}
      <h3>{day.label}</h3>
      {#each day.points as point (point.id)}
        <button
          class="row"
          aria-current={showing(point) ? "true" : undefined}
          onclick={() => (app.asOf = current(point) ? null : point.lastRev)}
        >
          <span class="mark">
            {#if point.baseline}
              <span class="ring"></span>
            {:else if point.authorKind === "git"}
              <span class="diamond"></span>
            {:else}
              <span class="dot {point.authorKind}"></span>
            {/if}
          </span>
          <span class="who {point.baseline ? '' : point.authorKind}">{who(point)}</span>
          <span class="time">{clockTime(point.endedAt)}</span>
          {#if current(point)}
            <span class="grow"></span>
            <span class="time">Current</span>
          {/if}
        </button>
      {/each}
    {/each}
  {/if}
</div>

<style>
  .checkpoints {
    flex: 1;
    min-height: 0;
    overflow-y: auto;
    padding: 0 8px 12px;
    display: flex;
    flex-direction: column;
    gap: 1px;
  }
  h3 {
    margin: 0;
    padding: 6px 12px 6px;
    font-size: 11px;
    font-weight: 600;
    color: var(--text-2);
  }
  .row {
    display: flex;
    align-items: baseline;
    gap: 6px;
    padding: 8px 12px;
    border-radius: 9px;
    text-align: left;
    width: 100%;
    min-width: 0;
    transition: background-color 120ms;
  }
  .row:hover {
    background: var(--fill-hover);
  }
  .row[aria-current="true"],
  .row[aria-current="true"]:hover {
    background: var(--fill-selected);
  }
  .mark {
    width: 14px;
    margin-right: 6px;
    flex-shrink: 0;
    align-self: center;
    display: flex;
    justify-content: center;
  }
  .dot,
  .ring {
    width: 10px;
    height: 10px;
    border-radius: 50%;
  }
  .dot {
    background: var(--external);
  }
  .dot.user {
    background: var(--you);
  }
  .dot.ai {
    background: var(--ai);
  }
  .ring {
    box-shadow: inset 0 0 0 2px var(--text-2);
  }
  .diamond {
    width: 9px;
    height: 9px;
    border-radius: 1px;
    background: var(--git);
    transform: rotate(45deg);
  }
  .who {
    font-size: 12px;
    font-weight: 600;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .who.user {
    color: var(--you);
  }
  .who.ai {
    color: var(--ai-text);
  }
  .who.external {
    color: var(--text-2);
  }
  .time {
    flex-shrink: 0;
    font-size: 11px;
    color: var(--text-2);
    font-variant-numeric: tabular-nums;
  }
  .grow {
    flex: 1;
  }
  .note {
    margin: 0;
    padding: 10px 12px;
    color: var(--text-2);
  }
</style>
