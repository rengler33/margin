<script lang="ts">
  import { app } from "../app.svelte";
  import { authorLabel, clockTime, dayLabel, pointKey } from "../format";
  import { between, ends, type Bounds } from "../review/span";
  import type { Review, TimelineEntry, TurnInfo } from "../types";

  let { now }: { now: number } = $props();

  const timeline = $derived(app.timeline);
  const entries = $derived(timeline?.entries ?? []);
  const turns = $derived(entries.filter((e): e is { type: "turn" } & TurnInfo => e.type === "turn"));
  const key = (entry: TimelineEntry) => entry.type + entry.id;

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
  // Either a stretch of this file's own history, or a commit against now.
  type Selection = { bounds: Bounds } | { commit: string };

  /** The comparison on screen, in the panel's terms. */
  const current = $derived.by<Selection | null>(() => {
    const review = app.review;
    if (!review || !timeline) return null;
    if (review.from.type === "commit") {
      return review.to.type === "now" ? { commit: review.from.id } : null;
    }
    const upto =
      review.to.type === "now"
        ? timeline.currentRev
        : review.to.type === "revision"
          ? review.to.id
          : (app.diff?.to.revision?.id ?? null);
    const after =
      review.from.type === "revision"
        ? review.from.id
        : review.from.type === "lastRead"
          ? timeline.readRev
          : null;
    return upto === null || after === null ? null : { bounds: { after, upto } };
  });

  /** A first click, waiting for a second to stretch the comparison to. */
  let anchor = $state<number | null>(null);
  /** The row under the pointer (or holding the keyboard focus). */
  let pointed = $state<string | null>(null);

  /** Where a second click on the pointed-at row would stretch the
   * comparison to. Before a first click there is nothing to stretch: the
   * row's own highlight is all the pointer shows. */
  const preview = $derived.by<Selection | null>(() => {
    const first = turns.find((t) => t.id === anchor);
    const entry = pointed === null ? null : entries.find((e) => key(e) === pointed);
    if (!first || !entry || entry.type !== "turn" || !timeline) return null;
    const bounds = between(first, entry, timeline.currentRev);
    return bounds && { bounds };
  });

  // Where a comparison's two ends fall in the list: New above the newest
  // change it takes in, Old below the oldest. A commit is itself a version,
  // so Old sits above it.
  interface Marks {
    newAbove: string | null;
    oldAt: string | null;
    oldSide: "above" | "below";
  }
  function marksFor(selection: Selection | null): Marks | null {
    if (!selection) return null;
    if ("commit" in selection) {
      const newest = turns.find((t) => !t.baseline);
      return {
        newAbove: newest ? `turn${newest.id}` : null,
        oldAt: `commit${selection.commit}`,
        oldSide: "above",
      };
    }
    const found = ends(turns, selection.bounds);
    return found && { newAbove: `turn${found.newest}`, oldAt: `turn${found.oldest}`, oldSide: "below" };
  }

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
    const out = new Map<string, { above?: Line; below?: Line }>();
    const taken = new Map<string, Line["label"]>();
    const draw = (entry: string | null, side: Side, label: Line["label"], ghost: boolean) => {
      if (!entry) return;
      const gap = gaps(entry, side);
      const there = taken.get(gap);
      // Already there for real: nothing would change.
      if (there === label) return;
      if (!ghost) taken.set(gap, label);
      const row = out.get(entry) ?? out.set(entry, {}).get(entry)!;
      row[side] = { label, ghost, beside: there !== undefined };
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

  const included = (turn: TurnInfo) =>
    !!current &&
    "bounds" in current &&
    !turn.baseline &&
    turn.lastRev > current.bounds.after &&
    turn.lastRev <= current.bounds.upto;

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
  function pick(turn: TurnInfo) {
    if (!timeline) return;
    const first = turns.find((t) => t.id === anchor && t.id !== turn.id);
    const bounds = between(first ?? turn, turn, timeline.currentRev);
    if (!bounds) return;
    // "First seen" on its own already means everything since.
    anchor = first || turn.baseline ? null : turn.id;
    open({
      from: { type: "revision", id: bounds.after },
      to: bounds.upto === timeline.currentRev ? { type: "now" } : { type: "revision", id: bounds.upto },
    });
  }

  /** The pointer has left the panel: the choice, as far as it got, stands. */
  function leave() {
    pointed = null;
    anchor = null;
  }

  function pickCommit(id: string) {
    anchor = null;
    open({ from: { type: "commit", id }, to: { type: "now" } });
  }

  const span = (turn: TurnInfo) => {
    const start = clockTime(turn.startedAt);
    const end = clockTime(turn.endedAt);
    return start === end ? end : `${start} – ${end}`;
  };
  const who = (turn: TurnInfo) =>
    turn.baseline ? "First seen" : authorLabel(turn.authorKind, turn.authorName);
</script>

{#snippet ends_(entry: string)}
  {@const line = lines.get(entry)}
  {#if line?.above}
    <span class="end above" class:ghost={line.above.ghost} class:beside={line.above.beside} aria-hidden="true">
      <span class="tag">{line.above.label}</span>
    </span>
  {/if}
  {#if line?.below}
    <span class="end below" class:ghost={line.below.ghost} class:beside={line.below.beside} aria-hidden="true">
      <span class="tag">{line.below.label}</span>
    </span>
  {/if}
{/snippet}

<div class="timeline">
  <!-- svelte-ignore a11y_no_static_element_interactions -->
  <div class="list" onpointerleave={leave}>
    {#if !app.doc}
      <p class="note">Open a file to see its history.</p>
    {:else if timeline}
      {#each days as day (day.label)}
        <h3>{day.label}</h3>
        {#each day.entries as entry (key(entry))}
          {#if entry.type === "commit"}
            <button
              class="row"
              onclick={() => pickCommit(entry.id)}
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
              aria-pressed={included(entry)}
              onclick={() => pick(entry)}
              onpointerenter={() => (pointed = key(entry))}
              onfocus={() => (pointed = key(entry))}
              onblur={() => (pointed = null)}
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
                  {#if entry.authorKind === "git" && entry.gitCommit}
                    <span class="sha">{entry.gitCommit.slice(0, 7)}</span>
                  {/if}
                  <span class="time">{span(entry)}</span>
                  <span class="grow"></span>
                  {#if !entry.baseline && (entry.wordsAdded || entry.wordsRemoved)}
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
  .note {
    margin: 0;
    padding: 10px 12px;
    color: var(--text-2);
  }
</style>
