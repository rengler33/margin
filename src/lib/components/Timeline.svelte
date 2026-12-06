<script lang="ts">
  import { app } from "../app.svelte";
  import { authorLabel, clockTime, dayLabel, pointKey } from "../format";
  import { marks, rowKey, stretch, within, type Marks, type Span, type Version } from "../review/span";
  import type { Point, Review, TimelineEntry, TurnInfo } from "../types";

  let { now }: { now: number } = $props();

  const timeline = $derived(app.timeline);
  // The file as Margin first saw it is where its history starts, not a
  // change in it: it has no row. The oldest change is compared against it.
  const entries = $derived(
    (timeline?.entries ?? []).filter((e) => e.type === "commit" || !e.baseline),
  );
  const key = rowKey;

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

  // ── What is being compared ────────────────────────────────────────────────

  /** The comparison on screen, in the panel's terms. */
  const current = $derived.by<Span | null>(() => {
    const review = app.review;
    if (!review || !timeline) return null;
    // The last-read point shows where its revision is.
    const version = (point: Point): Version | null =>
      point.type !== "lastRead"
        ? point
        : timeline.readRev === null
          ? null
          : { type: "revision", id: timeline.readRev };
    const from = version(review.from);
    const to = version(review.to);
    return from && to && { from, to };
  });

  /** A first click, waiting for a second to stretch the comparison to. */
  let anchor = $state<string | null>(null);
  /** The row under the pointer (or holding the keyboard focus). */
  let pointed = $state<string | null>(null);
  const entryAt = (which: string | null) =>
    which === null ? undefined : entries.find((e) => key(e) === which);

  /** Where a second click on the pointed-at row would stretch the
   * comparison to. Before a first click there is nothing to stretch: the
   * row's own highlight is all the pointer shows. */
  const preview = $derived.by<Span | null>(() => {
    const first = entryAt(anchor);
    const entry = entryAt(pointed);
    return first && entry ? stretch(entries, first, entry) : null;
  });

  // Where a comparison's two ends fall in the list: New above the newest
  // change it takes in, Old below the oldest.
  const marksFor = (span: Span | null): Marks | null =>
    span && timeline ? marks(entries, span, timeline.currentRev) : null;

  interface Line {
    label: "New" | "Old";
    /** Where a click would put it, as opposed to where it is. */
    ghost: boolean;
    /** Shares its gap with the other kind of line: step its label aside. */
    beside: boolean;
  }
  type Side = "above" | "below";

  /** Which gap in the list a row's edge is. The gap under one row is the
   * gap over the next, unless a day heading comes between them. */
  const gaps = $derived.by(() => {
    const startsDay = new Set(days.map((day) => key(day.entries[0])));
    const index = new Map(entries.map((entry, i) => [key(entry), i]));
    return (entry: string, side: Side) => {
      const i = index.get(entry) ?? -1;
      if (side === "above") return startsDay.has(entry) ? `over${i}` : `gap${i}`;
      const next = entries[i + 1];
      return next && !startsDay.has(key(next)) ? `gap${i + 1}` : `under${i}`;
    };
  });

  /** The lines to draw, by the row they hang off. The comparison on screen
   * keeps its two; after a first click, a dashed one follows the pointer to
   * show where a second click would move that end. */
  const lines = $derived.by(() => {
    // A side holds two when a commit is compared with the file as it is
    // and nothing lies between them.
    const out = new Map<string, Record<Side, Line[]>>();
    const taken = new Map<string, Line["label"]>();
    const draw = (entry: string | null, side: Side, label: Line["label"], ghost: boolean) => {
      if (!entry) return;
      const gap = gaps(entry, side);
      const there = taken.get(gap);
      // Already there for real: nothing would change.
      if (there === label) return;
      if (!ghost) taken.set(gap, label);
      const row = out.get(entry) ?? out.set(entry, { above: [], below: [] }).get(entry)!;
      row[side].push({ label, ghost, beside: there !== undefined });
    };
    const is = marksFor(current);
    if (is) {
      draw(is.newAbove, "above", "New", false);
      draw(is.oldAt, is.oldSide, "Old", false);
    }
    const would = marksFor(preview);
    if (would) {
      draw(would.newAbove, "above", "New", true);
      draw(would.oldAt, would.oldSide, "Old", true);
    }
    return out;
  });

  /** The rows the comparison on screen takes in. */
  const included = $derived(within(entries, marksFor(current)));

  // ── Choosing ──────────────────────────────────────────────────────────────

  const reviewKey = (review: Review) => `${pointKey(review.from)}>${pointKey(review.to)}`;
  /** The comparison this panel last asked for. */
  let asked: string | null = null;
  function open(review: Review) {
    asked = reviewKey(review);
    app.startReview(review);
  }
  // A comparison chosen anywhere else (the toolbar, the banner, another
  // file) leaves no first click to carry on from.
  $effect(() => {
    const showing = app.review ? reviewKey(app.review) : null;
    if (showing !== asked) {
      asked = showing;
      anchor = null;
    }
  });

  /** The first click picks one change. A second, made before the pointer
   * leaves the panel, stretches the comparison from it to another. After
   * that, or once the pointer has been away, a click starts again. */
  function pick(entry: TimelineEntry) {
    if (!timeline) return;
    const first = anchor === key(entry) ? undefined : entryAt(anchor);
    const span = stretch(entries, first ?? entry, entry);
    if (!span) return;
    anchor = first ? null : key(entry);
    const { currentRev } = timeline;
    const to: Point = span.to.type === "revision" && span.to.id === currentRev ? { type: "now" } : span.to;
    open({ from: span.from, to });
  }

  /** The pointer has left the panel: the choice, as far as it got, stands. */
  function leave() {
    pointed = null;
    anchor = null;
  }

  const span = (turn: TurnInfo) => {
    const start = clockTime(turn.startedAt);
    const end = clockTime(turn.endedAt);
    return start === end ? end : `${start} – ${end}`;
  };
  const who = (turn: TurnInfo) => authorLabel(turn.authorKind, turn.authorName);
</script>

{#snippet ends_(entry: string)}
  {@const row = lines.get(entry)}
  {#each ["above", "below"] as const as side (side)}
    {#each row?.[side] ?? [] as line (line.label + line.ghost)}
      <span class="end {side}" class:ghost={line.ghost} class:beside={line.beside} aria-hidden="true">
        <span class="tag">{line.label}</span>
      </span>
    {/each}
  {/each}
{/snippet}

<div class="timeline">
  <!-- svelte-ignore a11y_no_static_element_interactions -->
  <div class="list" onpointerleave={leave}>
    {#if !app.doc}
      <p class="note">Open a file to see its changes.</p>
    {:else if timeline && !entries.length}
      <p class="none">No changes yet</p>
    {:else if timeline}
      {#each days as day (day.label)}
        <h3>{day.label}</h3>
        {#each day.entries as entry (key(entry))}
          {#if entry.type === "commit"}
            <button
              class="row"
              aria-pressed={included.has(key(entry))}
              onclick={() => pick(entry)}
              onpointerenter={() => (pointed = key(entry))}
              onfocus={() => (pointed = key(entry))}
              onblur={() => (pointed = null)}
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
              {@render ends_(key(entry))}
            </button>
          {:else}
            <button
              class="row"
              aria-pressed={included.has(key(entry))}
              onclick={() => pick(entry)}
              onpointerenter={() => (pointed = key(entry))}
              onfocus={() => (pointed = key(entry))}
              onblur={() => (pointed = null)}
            >
              <span class="mark">
                {#if entry.authorKind === "git"}
                  <span class="diamond"></span>
                {:else}
                  <span class="dot {entry.authorKind}"></span>
                {/if}
              </span>
              <span class="body">
                <span class="line">
                  <span class="who {entry.authorKind}">{who(entry)}</span>
                  {#if entry.authorKind === "git" && entry.gitCommit}
                    <span class="sha">{entry.gitCommit.slice(0, 7)}</span>
                  {/if}
                  <span class="time">{span(entry)}</span>
                  <span class="grow"></span>
                  {#if entry.wordsAdded || entry.wordsRemoved}
                    <span class="delta">
                      {#if entry.wordsAdded}<span class="plus">+{entry.wordsAdded}</span>{/if}
                      {#if entry.wordsRemoved}<span class="minus">−{entry.wordsRemoved}</span>{/if}
                    </span>
                  {/if}
                </span>
              </span>
              {@render ends_(key(entry))}
            </button>
          {/if}
        {/each}
      {/each}
    {/if}
  </div>
</div>

<style>
  .timeline {
    flex: 1;
    min-height: 0;
    display: flex;
    flex-direction: column;
  }
  .list {
    flex: 1;
    min-height: 0;
    overflow-y: auto;
    /* The room a scrollbar takes is kept whether or not it is there, so
       nothing moves when one appears. An overlay scrollbar takes none. */
    scrollbar-gutter: stable;
    padding: 0 8px 12px;
    display: flex;
    flex-direction: column;
    /* Room for a comparison's end to lie between two rows. */
    gap: 6px;
  }
  h3 {
    margin: 0;
    padding: 6px 12px 6px;
    font-size: 11px;
    font-weight: 600;
    color: var(--text-2);
  }
  .row {
    position: relative;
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
  /* The two ends of the comparison: New above the newest change it takes
     in, Old below the oldest. Each lies in the gap beside its row, so
     nothing moves as they follow the pointer. */
  .end {
    position: absolute;
    left: 12px;
    right: 12px;
    height: 2px;
    border-radius: 1px;
    background: var(--ink);
    pointer-events: none;
  }
  .end.above {
    top: -4px;
  }
  .end.below {
    bottom: -4px;
  }
  .tag {
    position: absolute;
    left: 50%;
    top: 50%;
    transform: translate(-50%, -50%);
    height: 14px;
    padding: 0 7px;
    display: flex;
    align-items: center;
    border-radius: 7px;
    background: var(--bg-inspector);
    box-shadow: inset 0 0 0 1.5px var(--ink);
    color: var(--text);
    font-size: 9.5px;
    font-weight: 600;
    letter-spacing: 0.02em;
    line-height: 1;
  }
  /* Where a click would put it. */
  .end.ghost {
    background: repeating-linear-gradient(to right, var(--text-3) 0 5px, transparent 5px 9px);
  }
  .end.ghost .tag {
    box-shadow: none;
    border: 1.5px dashed var(--text-3);
    color: var(--text-2);
  }
  /* In a gap that already holds the other line: that one keeps the middle. */
  .end.beside {
    background: none;
  }
  .end.beside .tag {
    left: calc(50% + 42px);
  }
  .mark {
    width: 14px;
    flex-shrink: 0;
    display: flex;
    justify-content: center;
    padding-top: 3px;
  }
  .dot {
    width: 10px;
    height: 10px;
    border-radius: 50%;
    background: var(--external);
  }
  .dot.user {
    background: var(--you);
  }
  .dot.ai {
    background: var(--ai);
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
  .note {
    margin: 0;
    padding: 10px 12px;
    color: var(--text-2);
  }
  .none {
    margin: 0;
    padding: 24px 12px;
    text-align: center;
    font-weight: 600;
  }
</style>
