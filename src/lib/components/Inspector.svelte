<script lang="ts">
  import { app } from "../app.svelte";
  import { backend } from "../ipc";
  import { authorLabel, clockTime, dayLabel, plural, thisMachine } from "../format";
  import type { RevisionInfo } from "../types";

  let { now }: { now: number } = $props();

  interface Turn {
    id: number;
    first: RevisionInfo;
    last: RevisionInfo;
    edits: number;
  }

  let revisions = $state<RevisionInfo[]>([]);
  let failed = $state(false);

  // Reload when the file changes or gains a revision.
  $effect(() => {
    const fileId = app.doc?.fileId;
    void app.doc?.revision.id;
    if (fileId === undefined) {
      revisions = [];
      return;
    }
    let stale = false;
    backend
      .fileHistory(fileId)
      .then((list) => {
        if (!stale) {
          revisions = list;
          failed = false;
        }
      })
      .catch(() => {
        if (!stale) failed = true;
      });
    return () => {
      stale = true;
    };
  });

  /** Revisions arrive newest first; group consecutive ones by turn, by day. */
  const days = $derived.by(() => {
    const turns: Turn[] = [];
    for (const revision of revisions) {
      const current = turns[turns.length - 1];
      if (current && current.id === revision.turnId) {
        current.first = revision;
        current.edits++;
      } else {
        turns.push({ id: revision.turnId, first: revision, last: revision, edits: 1 });
      }
    }
    const out: Array<{ label: string; turns: Turn[] }> = [];
    for (const turn of turns) {
      const label = dayLabel(turn.last.createdAt, now);
      const day = out[out.length - 1];
      if (day && day.label === label) day.turns.push(turn);
      else out.push({ label, turns: [turn] });
    }
    return out;
  });

  const readRev = $derived(app.doc?.unread?.sinceRev ?? null);

  function describe(turn: Turn): string {
    const rev = turn.last;
    if (rev.baseline) return "Already here when you opened the project";
    if (rev.authorKind === "git") {
      const commit = rev.gitCommit ? rev.gitCommit.slice(0, 7) : "";
      return [commit && `Commit ${commit}`, rev.aiAssisted && "AI-assisted"]
        .filter(Boolean)
        .join(" · ") || "Changed by a git operation";
    }
    if (rev.authorKind === "external") {
      return turn.edits === 1 ? "Changed outside Margin" : `${plural(turn.edits, "change")} outside Margin`;
    }
    return plural(turn.edits, rev.authorKind === "user" ? "edit" : "change");
  }

  function span(turn: Turn): string {
    const start = clockTime(turn.first.createdAt);
    const end = clockTime(turn.last.createdAt);
    return start === end ? end : `${start} – ${end}`;
  }
</script>

<aside class="inspector" aria-label="History">
  <div class="head">
    <span class="heading">History</span>
    {#if revisions.length}
      <span class="tally">{plural(revisions.length, "revision")} on {thisMachine(backend.platform)}</span>
    {/if}
  </div>

  <div class="list">
    {#if failed}
      <p class="note">History couldn’t be loaded.</p>
    {:else if !app.doc}
      <p class="note">Open a file to see its history.</p>
    {:else}
      {#each days as day (day.label)}
        <h3>{day.label}</h3>
        {#each day.turns as turn (turn.id)}
          {@const rev = turn.last}
          <div class="turn">
            <span class="mark">
              {#if rev.baseline}
                <span class="ring"></span>
              {:else if rev.authorKind === "git"}
                <span class="diamond"></span>
              {:else}
                <span class="dot {rev.authorKind}"></span>
              {/if}
            </span>
            <div class="body">
              <div class="line">
                <span class="who {rev.baseline ? 'plain' : rev.authorKind}">
                  {rev.baseline ? "First seen" : authorLabel(rev.authorKind, rev.authorName)}
                </span>
                <span class="time">{span(turn)}</span>
              </div>
              <span class="what">{describe(turn)}</span>
            </div>
          </div>
          {#if readRev !== null && turn.first.parentId === readRev}
            <div class="turn marker">
              <span class="mark"><span class="ring"></span></span>
              <div class="body">
                <div class="line"><span class="who plain">Last read</span></div>
                <span class="what">You finished reading here</span>
              </div>
            </div>
          {/if}
        {/each}
      {/each}
    {/if}
  </div>

  <p class="foot">Only your markdown ever goes into git. History stays on {thisMachine(backend.platform)}.</p>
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
    padding: 0 12px 12px;
  }
  h3 {
    margin: 0;
    padding: 10px 8px 4px;
    font-size: 11px;
    font-weight: 600;
    color: var(--text-2);
  }
  .turn {
    display: flex;
    gap: 12px;
    padding: 8px;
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
  .dot.user {
    background: var(--you);
  }
  .dot.ai {
    background: var(--ai);
  }
  .dot.external {
    background: var(--external);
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
  .what {
    font-size: 12px;
    line-height: 1.4;
    color: var(--text-quiet);
  }
  .marker .what {
    color: var(--text-2);
  }
  .note {
    margin: 0;
    padding: 10px 8px;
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
