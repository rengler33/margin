<script lang="ts">
  // The History tab: the selected file as it stood after each change and at
  // each commit, back past when Margin first saw it. Where the Changes tab
  // lists what was done, this lists what the file was; picking one shows it
  // whole, in place of the live document.
  import { app } from "../app.svelte";
  import { authorLabel, clockTime, dayLabel, pointKey, shortCommit } from "../format";
  import { checkpoints, type Version } from "../review/checkpoints";
  import type { TimelineEntry, TurnInfo } from "../types";

  let { now }: { now: number } = $props();

  const timeline = $derived(app.timeline);
  /** Newest first. */
  const points = $derived(checkpoints(timeline ?? { entries: [], baselineCommit: null }));
  const at = (point: TimelineEntry) => (point.type === "turn" ? point.endedAt : point.at);
  const days = $derived.by(() => {
    const out: Array<{ label: string; points: Version[] }> = [];
    for (const point of points) {
      const label = dayLabel(at(point.entry), now);
      const day = out[out.length - 1];
      if (day && day.label === label) day.points.push(point);
      else out.push({ label, points: [point] });
    }
    return out;
  });

  const key = (version: Version) => pointKey(version.point);
  /** The file as it is now: the version the newest turn left. */
  const current = (version: Version) => version.rev !== null && version.rev === timeline?.currentRev;
  /** Picked, as itself or as the revision it is the same as. */
  const showing = (version: Version) => {
    const asOf = app.asOf;
    if (asOf === null) return current(version);
    return pointKey(asOf) === key(version) || (asOf.type === "revision" && asOf.id === version.rev);
  };
  const who = (point: TurnInfo) =>
    point.baseline ? "First seen" : authorLabel(point.authorKind, point.authorName);
</script>

<div class="checkpoints">
  {#if !app.doc}
    <p class="note">Open a file to see its history.</p>
  {:else if timeline}
    {#each days as day (day.label)}
      <h3>{day.label}</h3>
      {#each day.points as version (key(version))}
        {@const point = version.entry}
        <button
          class="row"
          aria-current={showing(version) ? "true" : undefined}
          onclick={() => (app.asOf = current(version) ? null : version.point)}
        >
          <span class="mark">
            {#if point.type === "commit" || point.authorKind === "git"}
              <span class="diamond"></span>
            {:else if point.baseline}
              <span class="ring"></span>
            {:else}
              <span class="dot {point.authorKind}"></span>
            {/if}
          </span>
          <span class="body">
            <span class="line">
              {#if point.type === "commit"}
                <span class="who">Commit</span>
                <span class="sha">{shortCommit(point.id)}</span>
              {:else}
                <span class="who {point.baseline ? '' : point.authorKind}">{who(point)}</span>
              {/if}
              <span class="time">{clockTime(at(point))}</span>
              {#if current(version)}
                <span class="grow"></span>
                <span class="time">Current</span>
              {/if}
            </span>
            {#if point.type === "commit"}
              <span class="what">{point.summary}</span>
            {/if}
          </span>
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
    /* The room a scrollbar takes is kept whether or not it is there, so
       nothing moves when one appears. An overlay scrollbar takes none. */
    scrollbar-gutter: stable;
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
    align-items: flex-start;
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
    /* Beside the first line, whether or not a second follows. */
    height: 16px;
    display: flex;
    align-items: center;
    justify-content: center;
  }
  .body {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 2px;
  }
  .line {
    display: flex;
    align-items: baseline;
    gap: 6px;
    min-width: 0;
  }
  .sha {
    flex-shrink: 0;
    font-family: var(--font-mono);
    font-size: 11px;
    color: var(--text-2);
  }
  /* A commit's message, as the Changes tab shows it. */
  .what {
    font-size: 12px;
    line-height: 1.4;
    color: var(--text-quiet);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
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
