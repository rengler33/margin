<script lang="ts">
  import { onMount, untrack } from "svelte";
  import { EditorView } from "@codemirror/view";
  import type { MergeView } from "@codemirror/merge";

  import { app } from "../app.svelte";
  import { backend } from "../ipc";
  import { authorLabel, plural, resolveRelative } from "../format";
  import { fromRaw } from "../editor/rawdoc";
  import { setCodeWrap } from "../editor/setup";
  import { chunkStarts, redlineState, showHunk, sourceDiffState, splitView } from "../review/views";
  import type { Redline } from "../review/redline";
  import type { AuthorKind, FileChange, FileDiff, HunkRef } from "../types";
  import Icon from "./Icon.svelte";

  let {
    prepare,
    onChanged,
  }: {
    /** Runs before each comparison is fetched (saves pending edits). */
    prepare: () => Promise<void>;
    /** A change was kept or reverted. */
    onChanged: () => void;
  } = $props();

  let host = $state<HTMLDivElement>();
  let loading = $state(false);
  let failure = $state<string | null>(null);
  /** Which change is in focus, counted from zero; -1 before any. */
  let current = $state(-1);
  let total = $state(0);

  // The mounted view, of whichever kind.
  let single: EditorView | null = null;
  let split: MergeView | null = null;
  let redline: Redline | null = null;
  let request = 0;

  const diff = $derived(app.diff);
  const fonts = { serif: "var(--font-serif)", sans: "var(--font-ui)", mono: "var(--font-mono)" } as const;

  async function load() {
    const review = app.review;
    const fileId = app.selectedId;
    if (!review || fileId === null) return;
    const mine = ++request;
    loading = true;
    try {
      await prepare();
      const result = await backend.fileDiff(fileId, review.from, review.to);
      if (mine !== request) return;
      failure = null;
      app.diff = result;
    } catch (e) {
      if (mine !== request) return;
      failure = e instanceof Error ? e.message : String(e);
      app.diff = null;
    } finally {
      if (mine === request) loading = false;
    }
  }

  function unmount() {
    single?.destroy();
    split?.destroy();
    single = split = redline = null;
  }

  const scroller = () => split?.dom ?? single?.scrollDOM ?? null;

  function mount(result: FileDiff, keepScroll: number | null) {
    unmount();
    if (!host || !result.hunks.length) {
      total = 0;
      return;
    }
    const before = fromRaw(result.old, "").text;
    const after = fromRaw(result.new, "").text;

    const actions = {
      canKeep: result.canKeep,
      canRevert: result.canRevert,
      onKeep: (index: number) => void act("keep", result.hunks[index]),
      onRevert: (index: number) => void act("revert", result.hunks[index]),
      onFocus: (index: number) => (current = index),
    };
    if (app.diffStyle === "split") {
      split = splitView(host, before, after, result.hunks, actions, app.reading.wrapCode);
      total = chunkStarts(split.b).length;
    } else if (app.diffStyle === "source") {
      single = new EditorView({ parent: host, state: sourceDiffState(before, after) });
      total = chunkStarts(single).length;
    } else {
      const built = redlineState(result, before, after, actions, followLink, app.reading.wrapCode);
      redline = built.redline;
      single = new EditorView({ parent: host, state: built.state });
      total = result.hunks.length;
    }
    current = Math.min(current, total - 1);
    const target = scroller();
    if (target && keepScroll !== null) requestAnimationFrame(() => (target.scrollTop = keepScroll));
  }

  function followLink(href: string) {
    if (/^(https?:|mailto:)/i.test(href)) {
      backend.openExternal(href).catch((e) => app.fail(e));
    } else if (!href.startsWith("#") && app.doc && app.project) {
      const target = resolveRelative(app.doc.relPath, href);
      const file = app.project.files.find((f) => f.relPath === target);
      if (file) app.select(file.id);
    }
  }

  /** Keep or revert one change, then show the comparison as it now stands. */
  async function act(kind: "keep" | "revert", hunk: HunkRef) {
    const review = app.review;
    const fileId = app.selectedId;
    if (!review || fileId === null) return;
    const ref = {
      oldStart: hunk.oldStart,
      oldLines: hunk.oldLines,
      newStart: hunk.newStart,
      newLines: hunk.newLines,
    };
    const mine = ++request;
    try {
      const result =
        kind === "keep"
          ? await backend.keepChange(fileId, ref)
          : await backend.revertChange(fileId, review.from, ref);
      if (mine !== request) return;
      app.diff = result;
      onChanged();
    } catch (e) {
      app.fail(e);
      void load();
    }
  }

  export function step(direction: 1 | -1) {
    if (!total) return;
    current = (current + direction + total) % total;
    if (redline && single) {
      showHunk(single, redline, current);
      return;
    }
    const view = split?.b ?? single;
    if (!view) return;
    const pos = chunkStarts(view)[current];
    if (pos !== undefined) {
      view.dispatch({ effects: EditorView.scrollIntoView(pos, { y: "start", yMargin: 80 }) });
    }
  }

  // Who the changes are by, for the summary line.
  const authors = $derived.by(() => {
    const groups = new Map<string, { kind: AuthorKind; label: string; turns: Set<number> }>();
    for (const hunk of diff?.hunks ?? []) {
      if (!hunk.author) continue;
      const label = authorLabel(hunk.author.kind, hunk.author.name);
      const group = groups.get(label) ?? { kind: hunk.author.kind, label, turns: new Set() };
      group.turns.add(hunk.author.turnId);
      groups.set(label, group);
    }
    return [...groups.values()].map((g) => ({
      kind: g.kind,
      label: g.label,
      count: plural(g.turns.size, g.kind === "user" ? "edit session" : "turn"),
    }));
  });

  // Load whenever the comparison or the file changes.
  $effect(() => {
    void app.review;
    void app.selectedId;
    untrack(() => {
      current = -1;
      void load();
    });
  });

  // Rebuild the view when the result or the style changes.
  let shownFor: FileDiff | null = null;
  $effect(() => {
    const result = app.diff;
    void app.diffStyle;
    if (!host) return;
    untrack(() => {
      // Same comparison, new result (a keep or revert): stay where we were.
      const keep = shownFor && result && shownFor.fileId === result.fileId ? (scroller()?.scrollTop ?? null) : null;
      shownFor = result;
      if (result) mount(result, keep);
      else unmount();
    });
  });

  // Code wrapping was turned on or off. A view built from now on has it
  // from `mount`.
  $effect(() => {
    const wrapCode = app.reading.wrapCode;
    for (const view of [single, split?.a, split?.b]) if (view) setCodeWrap(view, wrapCode);
  });

  onMount(() => {
    const off = backend.on<FileChange>("file:changed", (change) => {
      // The file moved on while under review.
      if (change.fileId === app.selectedId && app.review?.to.type === "now") void load();
    });
    return () => {
      request++;
      unmount();
      void off.then((f) => f());
    };
  });
</script>

<div class="review">
  {#if diff && diff.hunks.length}
    <div class="summary">
      {#each authors as author (author.label)}
        <span class="author">
          <span class="dot {author.kind}" aria-hidden="true"></span>
          <strong>{author.label}</strong>
          {author.count}
        </span>
      {/each}
      <span class="grow"></span>
      <span class="words">
        <span class="plus">+{diff.stats.wordsAdded}</span>
        <span class="minus">−{diff.stats.wordsRemoved}</span> words
      </span>
      <span class="stepper">
        <button class="icon-button" aria-label="Previous change" onclick={() => step(-1)}>
          <Icon name="arrow-up" size={14} stroke={2} />
        </button>
        <span class="position">
          {current >= 0 ? `${current + 1} of ${total}` : plural(total, "change")}
        </span>
        <button class="icon-button" aria-label="Next change" onclick={() => step(1)}>
          <Icon name="arrow-down" size={14} stroke={2} />
        </button>
      </span>
    </div>
  {/if}

  <div
    class="md-editor view"
    class:rv-split={app.diffStyle === "split"}
    bind:this={host}
    style:--reading-font={fonts[app.reading.font]}
    style:--reading-size="{app.reading.size}px"
    style:--reading-width="{app.reading.width}px"
    style:--reading-leading={app.reading.lineHeight}
    style:--source-font={app.reading.sourceFont === "system" ? "var(--font-mono-system)" : "var(--font-mono)"}
    style:--source-size="{app.reading.sourceSize}px"
  ></div>

  {#if failure}
    <div class="empty" role="alert">
      <p class="empty-title">This comparison can’t be shown</p>
      <p>{failure}</p>
    </div>
  {:else if diff && !diff.hunks.length}
    <div class="empty">
      <p class="empty-title">No differences</p>
      <p>
        {#if diff.old !== diff.new}
          Only line endings differ between these two versions.
        {:else}
          These two versions are the same.
        {/if}
      </p>
    </div>
  {:else if loading && !diff}
    <div class="empty"><p>Comparing…</p></div>
  {/if}
</div>

<style>
  .review {
    container-type: inline-size;
    position: absolute;
    inset: 0;
    display: flex;
    flex-direction: column;
    background: var(--bg);
  }
  @container (max-width: 560px) {
    .words {
      display: none;
    }
  }
  @container (max-width: 420px) {
    .author {
      display: none;
    }
  }
  .summary {
    flex-shrink: 0;
    display: flex;
    align-items: center;
    gap: 14px;
    /* A capsule in the document's own surface, not a bar across it. */
    height: var(--control-height);
    margin: 0 14px;
    padding: 0 6px 0 16px;
    border-radius: var(--radius-control);
    background: var(--fill-quiet);
    font-size: 12px;
    color: var(--text-2);
    white-space: nowrap;
    overflow: hidden;
  }
  .author {
    display: flex;
    align-items: center;
    gap: 6px;
  }
  .author strong {
    font-weight: 600;
    color: var(--text);
  }
  .dot {
    width: 8px;
    height: 8px;
    border-radius: 50%;
    background: var(--external);
  }
  .dot.user {
    background: var(--you);
  }
  .dot.ai {
    background: var(--ai);
  }
  .dot.git {
    border-radius: 1px;
    background: var(--git);
    transform: rotate(45deg) scale(0.85);
  }
  .grow {
    flex: 1;
  }
  .words {
    font-family: var(--font-mono);
    font-size: 11.5px;
  }
  .plus {
    color: var(--ins-text);
  }
  .minus {
    color: var(--del-text);
  }
  .stepper {
    display: flex;
    align-items: center;
    gap: 2px;
  }
  .stepper .icon-button {
    width: 26px;
    height: 24px;
  }
  .position {
    min-width: 72px;
    text-align: center;
    font-variant-numeric: tabular-nums;
  }
  .view {
    position: relative;
    flex: 1;
    min-height: 0;
  }
  /* The comparison fades as it scrolls up to the summary, as the document
     does to the toolbar. */
  .view::before {
    content: "";
    position: absolute;
    top: 0;
    left: 0;
    right: 0;
    z-index: 5;
    height: 16px;
    background: linear-gradient(var(--bg), transparent);
    pointer-events: none;
  }
  /* The redline's hunk headers sit close above their change. */
  .view :global(.cm-content) {
    padding-top: 28px;
  }
  .empty {
    position: absolute;
    inset: 0;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 6px;
    padding: 40px;
    text-align: center;
    color: var(--text-2);
    line-height: 1.5;
  }
  .empty p {
    margin: 0;
    max-width: 380px;
  }
  .empty-title {
    font-weight: 600;
    color: var(--text);
  }
</style>
