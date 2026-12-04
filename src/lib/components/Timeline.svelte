<script lang="ts">
  import { app } from "../app.svelte";
  import { backend } from "../ipc";
  import { authorLabel, clockTime, dayLabel, plural, thisMachine, turnSummary } from "../format";
  import type { Point, TimelineEntry, TurnInfo } from "../types";

  let { now }: { now: number } = $props();

  const timeline = $derived(app.timeline);
  const entries = $derived(timeline?.entries ?? []);

  // The stretch of history under review, as positions on the revision chain.
  const range = $derived.by(() => {
    const diff = app.diff;
    if (!app.review || !diff) return null;
    const upto = diff.to.revision?.id;
    if (upto === undefined) return null;
    const after = diff.from.point.type === "commit" ? null : (diff.from.revision?.id ?? 0);
    return after === null ? null : { after, upto };
  });
  const inRange = (turn: TurnInfo) => !!range && turn.lastRev > range.after && turn.lastRev <= range.upto;

  /** Group by day for the headings; entries arrive newest first. */
  const days = $derived.by(() => {
    const out: Array<{ label: string; entries: TimelineEntry[] }> = [];
    for (const entry of entries) {
      const label = dayLabel(entry.type === "turn" ? entry.endedAt : entry.at, now);
      const day = out[out.length - 1];
      if (day && day.label === label) day.entries.push(entry);
      else out.push({ label, entries: [entry] });
    }
    return out;
  });

  const endOf = (turn: TurnInfo): Point =>
    turn.lastRev === timeline?.currentRev ? { type: "now" } : { type: "revision", id: turn.lastRev };

  function openTurn(turn: TurnInfo, extend: boolean) {
    if (turn.baseline) {
      // Nothing came before it; show everything since instead.
      app.startReview({ from: { type: "revision", id: turn.lastRev }, to: { type: "now" } });
      return;
    }
    if (turn.parentRev === null) return;
    const before: Point = { type: "revision", id: turn.parentRev };
    if (extend && app.review) {
      // Stretch the current comparison back (or forward) to take this turn in.
      const upto = range?.upto ?? 0;
      if (turn.lastRev > upto) app.startReview({ ...app.review, to: endOf(turn) });
      else app.startReview({ ...app.review, from: before });
      return;
    }
    app.startReview({ from: before, to: endOf(turn) });
  }

  const span = (turn: TurnInfo) => {
    const start = clockTime(turn.startedAt);
    const end = clockTime(turn.endedAt);
    return start === end ? end : `${start} – ${end}`;
  };
  const who = (turn: TurnInfo) =>
    turn.baseline ? "First seen" : authorLabel(turn.authorKind, turn.authorName);
  const readHere = (turn: TurnInfo) => timeline?.readRev != null && turn.parentRev === timeline.readRev;
  const sinceLastRead = $derived(app.review?.from.type === "lastRead" && app.review.to.type === "now");
</script>

<aside class="timeline" aria-label="History">
  <div class="head">
    <span class="heading">History</span>
    {#if timeline}
      <span class="tally">{plural(timeline.revisionCount, "revision")} on {thisMachine(backend.platform)}</span>
    {/if}
  </div>

  <div class="list">
    {#if !app.doc}
      <p class="note">Open a file to see its history.</p>
    {:else if timeline}
      {#each days as day, d (day.label)}
        <h3>{day.label}</h3>
        {#if d === 0}
          <div class="row still" class:selected={app.review?.to.type === "now" && !!range}>
            <span class="mark"><span class="ring"></span></span>
            <span class="body">
              <span class="line"><span class="who">Now</span><span class="time">working copy</span></span>
              <span class="what">{app.selected?.relPath ?? ""} on disk</span>
            </span>
          </div>
        {/if}
        {#each day.entries as entry (entry.type + entry.id)}
          {#if entry.type === "commit"}
            <button
              class="row"
              title="Compare this commit with now"
              onclick={() => app.startReview({ from: { type: "commit", id: entry.id }, to: { type: "now" } })}
            >
              <span class="mark"><span class="diamond"></span></span>
              <span class="body">
                <span class="line">
                  <span class="who">Commit</span>
                  <span class="sha">{entry.id.slice(0, 7)}</span>
                  <span class="time">{clockTime(entry.at)}</span>
                </span>
                <span class="what">{entry.summary}{entry.aiAssisted ? " · AI-assisted" : ""}</span>
              </span>
            </button>
          {:else}
            <button
              class="row"
              class:selected={inRange(entry)}
              title={entry.baseline ? "Compare the first version with now" : "See what this turn changed (Shift-click to extend the comparison)"}
              onclick={(event) => openTurn(entry, event.shiftKey)}
            >
              <span class="mark">
                {#if entry.baseline}
                  <span class="ring"></span>
                {:else if entry.authorKind === "git"}
                  <span class="diamond"></span>
                {:else}
                  <span class="dot {entry.authorKind}"></span>
                {/if}
              </span>
              <span class="body">
                <span class="line">
                  <span class="who {entry.baseline ? '' : entry.authorKind}">{who(entry)}</span>
                  <span class="time">{span(entry)}</span>
                  <span class="grow"></span>
                  {#if !entry.baseline && (entry.wordsAdded || entry.wordsRemoved)}
                    <span class="delta">
                      {#if entry.wordsAdded}<span class="plus">+{entry.wordsAdded}</span>{/if}
                      {#if entry.wordsRemoved}<span class="minus">−{entry.wordsRemoved}</span>{/if}
                    </span>
                  {/if}
                </span>
                <span class="what">{turnSummary(entry)}</span>
              </span>
            </button>
            {#if readHere(entry)}
              <button
                class="row"
                class:selected={sinceLastRead}
                title="See everything since you last read"
                onclick={() => app.startReview()}
              >
                <span class="mark"><span class="ring"></span></span>
                <span class="body">
                  <span class="line"><span class="who">Last read</span></span>
                  <span class="what">You finished reading here</span>
                </span>
              </button>
            {/if}
          {/if}
        {/each}
      {/each}
    {/if}
  </div>

  <p class="foot">
    Click a turn to see what it changed; Shift-click another to compare across both. Only your
    markdown ever goes into git.
  </p>
</aside>

<style>
  .timeline {
    width: var(--inspector-width);
    flex-shrink: 0;
    display: flex;
    flex-direction: column;
    min-height: 0;
    background: var(--bg-inspector);
    border-left: 1px solid var(--border);
  }
  .head {
    display: flex;
    align-items: baseline;
    gap: 8px;
    padding: 14px 16px 6px;
  }
  .heading {
    flex: 1;
    font-weight: 600;
  }
  .tally {
    font-size: 11px;
    color: var(--text-2);
  }
  .list {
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
    padding: 10px 12px 4px;
    font-size: 11px;
    font-weight: 600;
    color: var(--text-2);
  }
  .row {
    display: flex;
    gap: 12px;
    padding: 8px 12px;
    border-radius: 9px;
    text-align: left;
    width: 100%;
    transition: background-color 120ms;
  }
  button.row:hover {
    background: var(--fill-hover);
  }
  .row.selected,
  button.row.selected:hover {
    background: var(--accent-soft);
  }
  /* Adjacent selected rows read as one range. */
  .row.selected + .row.selected {
    border-top-left-radius: 0;
    border-top-right-radius: 0;
  }
  .row.selected:has(+ .row.selected) {
    border-bottom-left-radius: 0;
    border-bottom-right-radius: 0;
  }
  .mark {
    width: 14px;
    flex-shrink: 0;
    display: flex;
    justify-content: center;
    padding-top: 3px;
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
    margin-top: 1px;
    border-radius: 1px;
    background: var(--git);
    transform: rotate(45deg);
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
  .time,
  .sha {
    flex-shrink: 0;
    font-size: 11px;
    color: var(--text-2);
    font-variant-numeric: tabular-nums;
  }
  .sha,
  .delta {
    font-family: var(--font-mono);
  }
  .grow {
    flex: 1;
  }
  .delta {
    flex-shrink: 0;
    display: flex;
    gap: 5px;
    font-size: 11px;
  }
  .plus {
    color: var(--ins-text);
  }
  .minus {
    color: var(--del-text);
  }
  .what {
    font-size: 12px;
    line-height: 1.4;
    color: var(--text-quiet);
    overflow: hidden;
    text-overflow: ellipsis;
    display: -webkit-box;
    -webkit-line-clamp: 2;
    line-clamp: 2;
    -webkit-box-orient: vertical;
  }
  .still .what {
    color: var(--text-2);
  }
  .note {
    margin: 0;
    padding: 10px 12px;
    color: var(--text-2);
  }
  .foot {
    margin: 0;
    padding: 12px 16px 14px;
    border-top: 1px solid var(--border);
    font-size: 12px;
    line-height: 1.45;
    color: var(--text-2);
  }
</style>
