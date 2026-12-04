<script lang="ts">
  import { onMount, untrack } from "svelte";
  import { EditorView } from "@codemirror/view";

  import { app } from "../app.svelte";
  import { backend } from "../ipc";
  import { dismissable } from "../actions";
  import { authorLabel, clockTime, dayLabel, plural, stamp, thisMachine, turnSummary } from "../format";
  import { changesBetween, fromRaw } from "../editor/rawdoc";
  import { versionState } from "../review/views";
  import type { AuthorKind, CommitInfo, TurnInfo } from "../types";
  import Icon from "./Icon.svelte";
  import TrafficLights from "./TrafficLights.svelte";

  let { now, onRestore }: { now: number; onRestore: (turn: TurnInfo) => Promise<void> } = $props();

  type Scope = "file" | "project";
  type Filter = "all" | AuthorKind;
  const DAY = 86_400_000;
  const FILTERS: Array<{ id: Filter; label: string }> = [
    { id: "all", label: "All" },
    { id: "user", label: "You" },
    { id: "ai", label: "Claude" },
    { id: "external", label: "External" },
    { id: "git", label: "Git" },
  ];

  let scope = $state<Scope>(app.selectedId === null ? "project" : "file");
  let filter = $state<Filter>("all");
  let query = $state("");
  let turns = $state<TurnInfo[]>([]);
  let commits = $state<CommitInfo[]>([]);
  let selectedId = $state<number | null>(null);
  let loaded = $state(false);
  let confirming = $state(false);
  let copied = $state(false);
  let host = $state<HTMLDivElement>();
  let view: EditorView | undefined;
  let request = 0;

  const shown = $derived(
    turns.filter(
      (t) =>
        (scope === "project" || t.fileId === app.selectedId) &&
        (filter === "all" || (!t.baseline && t.authorKind === filter)),
    ),
  );
  const selected = $derived(shown.find((t) => t.id === selectedId) ?? null);
  const stillThere = $derived(!!selected && !!app.project?.files.some((f) => f.id === selected.fileId));

  const days = $derived.by(() => {
    const out: Array<{ label: string; turns: TurnInfo[] }> = [];
    for (const turn of shown) {
      const label = dayLabel(turn.endedAt, now);
      const day = out[out.length - 1];
      if (day && day.label === label) day.turns.push(turn);
      else out.push({ label, turns: [turn] });
    }
    return out;
  });

  // ── Activity strip: the last seven days, a bar per turn ──────────────────
  const strip = $derived.by(() => {
    const end = new Date(now);
    end.setHours(24, 0, 0, 0);
    const from = end.getTime() - 7 * DAY;
    const x = (ms: number) => ((ms - from) / (7 * DAY)) * 100;
    const recent = shown.filter((t) => t.endedAt >= from && !t.baseline);
    const most = Math.max(1, ...recent.map((t) => t.wordsAdded + t.wordsRemoved));
    return {
      bars: recent.map((t) => ({
        id: t.id,
        x: x(t.endedAt),
        // Square root, so one huge rewrite doesn't flatten everything else.
        height: 6 + 54 * Math.sqrt((t.wordsAdded + t.wordsRemoved) / most),
        kind: t.authorKind,
      })),
      commits: commits.filter((c) => c.at >= from).map((c) => ({ id: c.id, x: x(c.at), title: c.summary })),
      now: x(now),
      days: Array.from({ length: 7 }, (_, i) => {
        const day = from + i * DAY;
        return i === 6
          ? "Today"
          : new Intl.DateTimeFormat(undefined, { weekday: "short", day: "numeric" }).format(day);
      }),
    };
  });

  async function load() {
    const mine = ++request;
    try {
      const [list, log] = await Promise.all([
        backend.projectTimeline(300, query.trim() || null),
        backend.projectCommits(100),
      ]);
      if (mine !== request) return;
      turns = list;
      commits = log;
    } catch (e) {
      if (mine === request) app.fail(e);
    } finally {
      if (mine === request) loaded = true;
    }
  }

  // Search as you type, without a request per keystroke.
  let searchTimer: ReturnType<typeof setTimeout>;
  function onSearch() {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(load, 200);
  }

  // Keep a row selected: the first one, unless the user picked another.
  $effect(() => {
    if (shown.length && !shown.some((t) => t.id === selectedId)) selectedId = shown[0].id;
    if (!shown.length) selectedId = null;
  });

  /** Show the selected turn's version, with what the turn changed marked. */
  async function preview(turn: TurnInfo | null) {
    const mine = ++previewRequest;
    if (!turn) {
      view?.destroy();
      view = undefined;
      return;
    }
    try {
      const [after, before] = await Promise.all([
        backend.contentAt(turn.fileId, { type: "revision", id: turn.lastRev }),
        turn.parentRev === null
          ? Promise.resolve(null)
          : backend.contentAt(turn.fileId, { type: "revision", id: turn.parentRev }),
      ]);
      if (mine !== previewRequest || !host) return;
      const text = fromRaw(after, "").text;
      const ranges: Array<{ from: number; to: number }> = [];
      if (before !== null) {
        changesBetween(fromRaw(before, "").text, text).iterChangedRanges((_a, _b, from, to) =>
          ranges.push({ from, to }),
        );
      }
      view?.destroy();
      view = new EditorView({ parent: host, state: versionState(text, ranges, turn.authorKind) });
      content = after;
    } catch (e) {
      if (mine === previewRequest) app.fail(e);
    }
  }
  let previewRequest = 0;
  let content = "";

  $effect(() => {
    const turn = selected;
    void host;
    untrack(() => void preview(turn));
  });

  function compare(withNow: boolean) {
    const turn = selected;
    if (!turn) return;
    app.historyOpen = false;
    app.select(turn.fileId);
    const at = { type: "revision" as const, id: turn.lastRev };
    if (withNow) app.startReview({ from: at, to: { type: "now" } });
    else if (turn.parentRev !== null) app.startReview({ from: { type: "revision", id: turn.parentRev }, to: at });
  }

  async function copy() {
    try {
      await navigator.clipboard.writeText(content);
      copied = true;
      setTimeout(() => (copied = false), 1600);
    } catch (e) {
      app.fail(e);
    }
  }

  async function restore() {
    const turn = selected;
    confirming = false;
    if (!turn) return;
    await onRestore(turn);
    void load();
  }

  const title = (turn: TurnInfo) =>
    turn.baseline ? "First seen" : authorLabel(turn.authorKind, turn.authorName);
  const fonts = { serif: "var(--font-serif)", sans: "var(--font-ui)", mono: "var(--font-mono)" } as const;

  onMount(() => {
    void load();
    const off = backend.on("project:updated", () => void load());
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !event.defaultPrevented) {
        event.preventDefault();
        app.historyOpen = false;
      }
    };
    window.addEventListener("keydown", onKey);
    return () => {
      request++;
      previewRequest++;
      view?.destroy();
      window.removeEventListener("keydown", onKey);
      void off.then((f) => f());
    };
  });
</script>

{#snippet mark(turn: TurnInfo)}
  {#if turn.baseline}
    <span class="ring"></span>
  {:else if turn.authorKind === "git"}
    <span class="diamond"></span>
  {:else}
    <span class="dot {turn.authorKind}"></span>
  {/if}
{/snippet}

<div class="history" role="dialog" aria-label="History">
  <header data-tauri-drag-region>
    <TrafficLights />
    <div class="titles" data-tauri-drag-region>
      <span class="title">History</span>
      <span class="subtitle">
        {app.project?.name} · {plural(app.project?.revisionCount ?? 0, "revision")} on {thisMachine(backend.platform)}
      </span>
    </div>
    <div class="middle" data-tauri-drag-region>
      <div class="segmented" role="group" aria-label="Scope">
        <button aria-pressed={scope === "file"} disabled={app.selectedId === null} onclick={() => (scope = "file")}>
          This file
        </button>
        <button aria-pressed={scope === "project"} onclick={() => (scope = "project")}>Whole project</button>
      </div>
    </div>
    <label class="search">
      <Icon name="search" size={14} stroke={1.6} />
      <input
        bind:value={query}
        oninput={onSearch}
        placeholder="Search changed text"
        aria-label="Search changed text"
        spellcheck="false"
      />
    </label>
    <button class="done" onclick={() => (app.historyOpen = false)}>Done</button>
  </header>

  <section class="strip" aria-label="Activity over the last 7 days">
    <div class="legend">
      <span class="legend-title">Last 7 days</span>
      <span><i class="swatch user"></i>You</span>
      <span><i class="swatch ai"></i>Claude</span>
      <span><i class="swatch external"></i>External</span>
      <span><i class="swatch git"></i>Git</span>
      <span class="grow"></span>
      <span>Bar height = words changed</span>
    </div>
    <div class="chart" aria-hidden="true">
      {#each strip.bars as bar (bar.id)}
        <button
          class="bar {bar.kind}"
          class:current={bar.id === selectedId}
          style:left="{bar.x}%"
          style:height="{bar.height}px"
          tabindex="-1"
          aria-label="Select this change"
          onclick={() => (selectedId = bar.id)}
        ></button>
      {/each}
      {#each strip.commits as commit (commit.id)}
        <span class="commit" style:left="{commit.x}%" title={commit.title}></span>
      {/each}
      <span class="cursor" style:left="{strip.now}%"></span>
    </div>
    <div class="axis">
      {#each strip.days as day, i (i)}<span class:today={i === 6}>{day}</span>{/each}
    </div>
  </section>

  <div class="columns">
    <div class="list">
      <div class="filters" role="group" aria-label="Filter by author">
        {#each FILTERS as f (f.id)}
          <button aria-pressed={filter === f.id} onclick={() => (filter = f.id)}>{f.label}</button>
        {/each}
      </div>
      {#each days as day (day.label)}
        <h3>{day.label}</h3>
        {#each day.turns as turn (turn.id)}
          <button class="row" class:selected={turn.id === selectedId} onclick={() => (selectedId = turn.id)}>
            <span class="mark">{@render mark(turn)}</span>
            <span class="body">
              <span class="line">
                <span class="who {turn.baseline ? '' : turn.authorKind}">{title(turn)}</span>
                <span class="time">{clockTime(turn.endedAt)}</span>
                <span class="grow"></span>
                {#if !turn.baseline}
                  <span class="delta">
                    {#if turn.wordsAdded}<span class="plus">+{turn.wordsAdded}</span>{/if}
                    {#if turn.wordsRemoved}<span class="minus">−{turn.wordsRemoved}</span>{/if}
                  </span>
                {/if}
              </span>
              <span class="line">
                <span class="file">{turn.relPath}</span>
                <span class="what">{turnSummary(turn)}</span>
              </span>
            </span>
          </button>
        {/each}
      {:else}
        {#if loaded}
          <p class="none">
            {query.trim() ? `No changes mention “${query.trim()}”.` : "Nothing here yet."}
          </p>
        {/if}
      {/each}
    </div>

    <section class="preview" aria-label="Selected revision">
      {#if selected}
        <div class="preview-head">
          <div class="who-line">
            <span class="avatar {selected.baseline ? 'plain' : selected.authorKind}">{@render mark(selected)}</span>
            <div class="preview-titles">
              <span class="preview-title">{title(selected)} · {turnSummary(selected)}</span>
              <span class="preview-sub">{stamp(selected.endedAt, now)} · {selected.relPath}</span>
            </div>
          </div>
          <div class="buttons">
            <button class="dark" disabled={!stillThere} onclick={() => compare(true)}>Compare with now</button>
            <button disabled={selected.parentRev === null || !stillThere} onclick={() => compare(false)}>
              Compare with previous
            </button>
            <div class="anchor">
              <button disabled={!stillThere} aria-expanded={confirming} onclick={() => (confirming = !confirming)}>
                Restore this version…
              </button>
              {#if confirming}
                <div class="confirm" role="dialog" aria-label="Restore this version" use:dismissable={() => (confirming = false)}>
                  <p>
                    Replace <strong>{selected.relPath}</strong> on disk with this version? What’s there
                    now stays in history.
                  </p>
                  <div class="confirm-actions">
                    <button onclick={() => (confirming = false)}>Cancel</button>
                    <button class="accent" onclick={restore}>Restore</button>
                  </div>
                </div>
              {/if}
            </div>
            <span class="grow"></span>
            <button class="link" onclick={copy}>{copied ? "Copied" : "Copy as markdown"}</button>
          </div>
        </div>
        <div class="page-wrap">
          <div class="page">
            <div class="as-of">As of {stamp(selected.endedAt, now)} · read-only</div>
            <div
              class="md-editor"
              bind:this={host}
              style:--reading-font={fonts[app.reading.font]}
              style:--reading-size="{Math.round(app.reading.size * 0.9)}px"
              style:--reading-leading={app.reading.lineHeight}
            ></div>
          </div>
        </div>
      {:else if loaded}
        <p class="none centered">Select a change to see the file as it was.</p>
      {/if}
    </section>
  </div>
</div>

<style>
  .history {
    position: absolute;
    inset: 0;
    z-index: 20;
    display: flex;
    flex-direction: column;
    background: var(--bg);
    animation: appear 220ms var(--ease-out);
  }
  @keyframes appear {
    from {
      opacity: 0;
      transform: scale(0.99);
    }
  }
  header {
    height: var(--toolbar-height);
    flex-shrink: 0;
    display: flex;
    align-items: center;
    gap: 16px;
    padding-right: 12px;
    background: var(--bg-bar);
    border-bottom: 1px solid var(--border);
  }
  :global(:root:not([data-platform="macos"])) header {
    padding-left: 16px;
  }
  .titles {
    display: flex;
    flex-direction: column;
  }
  .title,
  .preview-title {
    font-weight: 600;
  }
  .subtitle,
  .preview-sub {
    font-size: 11px;
    color: var(--text-2);
  }
  .middle {
    flex: 1;
    display: flex;
    justify-content: center;
  }
  .search {
    width: 240px;
    height: 28px;
    display: flex;
    align-items: center;
    gap: 6px;
    padding: 0 8px;
    border-radius: 7px;
    background: var(--fill-quiet);
    color: var(--text-2);
  }
  .search:focus-within {
    outline: 2px solid var(--accent);
    outline-offset: -1px;
  }
  .search input {
    flex: 1;
    min-width: 0;
    border: 0;
    outline: none;
    background: transparent;
    color: var(--text);
    cursor: text;
  }
  .search input::placeholder {
    color: var(--text-2);
  }
  .done {
    height: 28px;
    padding: 0 14px;
    border-radius: 7px;
    background: var(--accent-fill);
    color: var(--on-accent);
    font-size: 12px;
    font-weight: 500;
  }

  .strip {
    flex-shrink: 0;
    padding: 14px 24px 10px;
    border-bottom: 1px solid var(--border);
  }
  .legend {
    display: flex;
    align-items: center;
    gap: 16px;
    margin-bottom: 10px;
    font-size: 12px;
    color: var(--text-2);
  }
  .legend span {
    display: flex;
    align-items: center;
    gap: 6px;
  }
  .legend-title {
    font-weight: 600;
    color: var(--text);
  }
  .swatch {
    width: 8px;
    height: 8px;
    border-radius: 2px;
    background: var(--external);
  }
  .swatch.user,
  .bar.user {
    background: var(--you);
  }
  .swatch.ai,
  .bar.ai {
    background: var(--ai);
  }
  .swatch.git {
    width: 7px;
    height: 7px;
    border-radius: 1px;
    background: var(--git);
    transform: rotate(45deg);
  }
  .chart {
    position: relative;
    height: 64px;
    border-bottom: 1px solid var(--border-strong);
  }
  .bar {
    position: absolute;
    bottom: 0;
    width: 6px;
    margin-left: -3px;
    border-radius: 2px 2px 0 0;
    background: var(--external);
    transition: opacity 120ms;
  }
  .bar.git {
    background: var(--git);
  }
  .chart:has(.current) .bar:not(.current) {
    opacity: 0.45;
  }
  .commit {
    position: absolute;
    bottom: -5px;
    width: 8px;
    height: 8px;
    margin-left: -4px;
    border-radius: 1px;
    background: var(--git);
    box-shadow: 0 0 0 2px var(--bg);
    transform: rotate(45deg);
  }
  .cursor {
    position: absolute;
    top: -6px;
    bottom: -6px;
    width: 2px;
    margin-left: -1px;
    border-radius: 1px;
    background: var(--text);
  }
  .axis {
    display: grid;
    grid-template-columns: repeat(7, minmax(0, 1fr));
    margin-top: 6px;
    font-size: 11px;
    color: var(--text-2);
  }
  .today {
    font-weight: 600;
    color: var(--text);
  }
  .grow {
    flex: 1;
  }

  .columns {
    flex: 1;
    min-height: 0;
    display: flex;
  }
  .list {
    width: min(540px, 42%);
    flex-shrink: 0;
    overflow-y: auto;
    padding: 8px 12px 16px;
    border-right: 1px solid var(--border);
    display: flex;
    flex-direction: column;
    gap: 1px;
  }
  .filters {
    display: flex;
    gap: 6px;
    padding: 6px 8px 10px;
  }
  .filters button {
    height: 24px;
    padding: 0 10px;
    border: 1px solid var(--border-strong);
    border-radius: 12px;
    background: var(--bg-raised);
    font-size: 12px;
  }
  .filters button[aria-pressed="true"] {
    border-color: transparent;
    background: var(--ink);
    color: var(--on-ink);
    font-weight: 500;
  }
  h3 {
    margin: 0;
    padding: 10px 8px 4px;
    font-size: 11px;
    font-weight: 600;
    color: var(--text-2);
  }
  .row {
    display: flex;
    gap: 12px;
    padding: 9px 10px;
    border-radius: 9px;
    text-align: left;
  }
  .row:hover {
    background: var(--fill-hover);
  }
  .row.selected {
    background: var(--accent-soft);
  }
  .mark {
    width: 14px;
    flex-shrink: 0;
    display: flex;
    justify-content: center;
    padding-top: 4px;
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
    gap: 3px;
  }
  .line {
    display: flex;
    align-items: baseline;
    gap: 8px;
    min-width: 0;
  }
  .who {
    font-size: 12px;
    font-weight: 600;
    white-space: nowrap;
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
    font-size: 11px;
    color: var(--text-2);
    font-variant-numeric: tabular-nums;
  }
  .delta {
    display: flex;
    gap: 5px;
    font-family: var(--font-mono);
    font-size: 11px;
  }
  .plus {
    color: var(--ins-text);
  }
  .minus {
    color: var(--del-text);
  }
  .file {
    flex-shrink: 0;
    max-width: 55%;
    padding: 1px 6px;
    border-radius: 4px;
    background: var(--fill-quiet);
    font-family: var(--font-mono);
    font-size: 11px;
    color: var(--text-quiet);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .what {
    font-size: 12px;
    color: var(--text-quiet);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .none {
    margin: 0;
    padding: 12px 8px;
    color: var(--text-2);
  }
  .none.centered {
    margin: auto;
  }

  .preview {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    background: var(--bg-inspector);
  }
  .preview-head {
    flex-shrink: 0;
    display: flex;
    flex-direction: column;
    gap: 12px;
    padding: 18px 32px 16px;
    background: var(--bg);
    border-bottom: 1px solid var(--border);
  }
  .who-line {
    display: flex;
    align-items: center;
    gap: 10px;
  }
  .avatar {
    width: 28px;
    height: 28px;
    flex-shrink: 0;
    border-radius: 50%;
    display: flex;
    align-items: center;
    justify-content: center;
    background: var(--fill);
  }
  .avatar.ai {
    background: var(--ai-soft);
  }
  .avatar.user {
    background: var(--accent-soft);
  }
  .preview-titles {
    min-width: 0;
    display: flex;
    flex-direction: column;
  }
  .preview-title {
    font-size: 14px;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .preview-sub {
    font-size: 12px;
  }
  .buttons {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 8px;
  }
  .buttons button,
  .confirm-actions button {
    height: 28px;
    padding: 0 12px;
    border: 1px solid var(--border-strong);
    border-radius: 14px;
    background: var(--bg-raised);
    font-size: 12px;
    white-space: nowrap;
  }
  .buttons button:hover:not(:disabled) {
    background: var(--fill-hover);
  }
  .buttons button:disabled {
    opacity: 0.45;
  }
  .buttons .dark {
    border-color: transparent;
    background: var(--ink);
    color: var(--on-ink);
    font-weight: 500;
  }
  .buttons .dark:hover:not(:disabled) {
    background: var(--ink);
    opacity: 0.85;
  }
  .buttons .link {
    border-color: transparent;
    background: none;
    color: var(--accent);
    font-weight: 500;
  }
  .anchor {
    position: relative;
  }
  .confirm {
    position: absolute;
    top: calc(100% + 8px);
    left: 0;
    z-index: 30;
    width: 300px;
    padding: 14px;
    background: var(--bg-raised);
    border: 1px solid var(--border-strong);
    border-radius: 12px;
    box-shadow: var(--shadow-popover);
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
  .confirm-actions .accent {
    border-color: transparent;
    background: var(--accent-fill);
    color: var(--on-accent);
    font-weight: 500;
  }

  .page-wrap {
    flex: 1;
    min-height: 0;
    overflow-y: auto;
    padding: 28px 32px;
  }
  .page {
    max-width: 720px;
    margin: 0 auto;
    padding: 24px 0 8px;
    background: var(--bg);
    border: 1px solid var(--border);
    border-radius: 12px;
    box-shadow: 0 1px 3px rgba(0, 0, 0, 0.04);
  }
  .as-of {
    padding: 0 40px 6px;
    font-size: 11px;
    color: var(--text-2);
  }
  /* The page scrolls as a whole; the version inside it is laid out in full. */
  .page .md-editor {
    height: auto;
    background: none;
  }
  .page :global(.cm-editor) {
    height: auto;
  }
  .page :global(.cm-scroller) {
    overflow: visible;
  }
  .page :global(.cm-content) {
    padding: 8px 40px 24px;
    max-width: none;
  }
</style>
