<script lang="ts">
  // The selected file as it was at a checkpoint, shown whole and read-only
  // in place of the live document. Chosen from the History tab.
  import { onDestroy, untrack } from "svelte";
  import { EditorView } from "@codemirror/view";

  import { app } from "../app.svelte";
  import { backend } from "../ipc";
  import { dismissable } from "../actions";
  import { fromRaw } from "../editor/rawdoc";
  import { stamp } from "../format";
  import { versionState } from "../review/views";

  let {
    now,
    onRestore,
  }: {
    now: number;
    /** Put this version back on disk. */
    onRestore: (rev: number) => void;
  } = $props();

  let host = $state<HTMLDivElement>();
  let confirming = $state(false);
  let failure = $state<string | null>(null);
  let view: EditorView | null = null;
  /** The version's text, once loaded. */
  let text: string | null = null;
  let request = 0;

  const fonts = { serif: "var(--font-serif)", sans: "var(--font-ui)", mono: "var(--font-mono)" } as const;

  const point = $derived(
    app.timeline?.entries.find((e) => e.type === "turn" && e.lastRev === app.asOf) ?? null,
  );
  const when = $derived(point?.type === "turn" ? stamp(point.endedAt, now) : "");
  // There is nothing to edit, so Live reads the same as Read.
  const mode = $derived(app.mode === "source" ? "source" : "read");

  function show() {
    if (!host || text === null) return;
    view?.destroy();
    view = new EditorView({ parent: host, state: versionState(text, mode) });
  }

  async function load(fileId: number, rev: number) {
    const mine = ++request;
    try {
      const content = await backend.contentAt(fileId, { type: "revision", id: rev });
      if (mine !== request) return;
      failure = null;
      text = fromRaw(content, "").text;
      show();
    } catch (e) {
      if (mine !== request) return;
      failure = e instanceof Error ? e.message : String(e);
    }
  }

  $effect(() => {
    const fileId = app.selectedId;
    const rev = app.asOf;
    if (!host || fileId === null || rev === null) return;
    untrack(() => void load(fileId, rev));
  });

  // Read and Source are two ways of looking at the same version.
  $effect(() => {
    void mode;
    untrack(show);
  });

  onDestroy(() => {
    request++;
    view?.destroy();
  });

  function compare() {
    if (app.asOf === null) return;
    app.startReview({ from: { type: "revision", id: app.asOf }, to: { type: "now" } });
  }
</script>

<div class="version">
  <div class="asof">
    <span class="when">As of {when}</span>
    <span class="grow"></span>
    <button class="plain" onclick={compare}>Compare with now</button>
    <div class="anchor">
      <button class="plain" aria-expanded={confirming} onclick={() => (confirming = !confirming)}>
        Restore…
      </button>
      {#if confirming}
        <div class="confirm" role="dialog" aria-label="Restore this version" use:dismissable={() => (confirming = false)}>
          <p>
            Replace the file on disk with the version from <strong>{when}</strong>? What’s there now
            stays in history.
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
    <button class="primary" onclick={() => (app.asOf = null)}>Back to current</button>
  </div>

  <div
    class="md-editor view"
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
      <p class="empty-title">This version can’t be shown</p>
      <p>{failure}</p>
    </div>
  {/if}
</div>

<style>
  .version {
    position: absolute;
    inset: 0;
    display: flex;
    flex-direction: column;
    background: var(--bg);
  }
  .asof {
    flex-shrink: 0;
    height: 44px;
    display: flex;
    align-items: center;
    gap: 6px;
    padding: 0 12px 0 20px;
    background: var(--bg-bar);
    border-bottom: 1px solid var(--border);
  }
  .when {
    font-weight: 600;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .grow {
    flex: 1;
  }
  .view {
    flex: 1;
    min-height: 0;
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
    flex-shrink: 0;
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
  .empty {
    position: absolute;
    inset: 44px 0 0;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 6px;
    padding: 40px;
    text-align: center;
    color: var(--text-2);
    background: var(--bg);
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
