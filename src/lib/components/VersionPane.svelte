<script lang="ts">
  // The selected file as it was at a checkpoint, shown whole and read-only
  // in place of the live document. Chosen from the History tab; what can be
  // done with it is in the toolbar.
  import { onDestroy, untrack } from "svelte";
  import { EditorView } from "@codemirror/view";

  import { app } from "../app.svelte";
  import { backend } from "../ipc";
  import { fromRaw } from "../editor/rawdoc";
  import { setCodeWrap, setMode } from "../editor/setup";
  import type { Checkpoint } from "../review/checkpoints";
  import { versionState } from "../review/views";

  let host = $state<HTMLDivElement>();
  let failure = $state<string | null>(null);
  let view: EditorView | null = null;
  /** The version's text, once loaded. */
  let text: string | null = null;
  let request = 0;

  const fonts = { serif: "var(--font-serif)", sans: "var(--font-ui)", mono: "var(--font-mono)" } as const;

  // There is nothing to edit, so Live reads the same as Read.
  const mode = $derived(app.mode === "source" ? "source" : "read");

  function show() {
    if (!host || text === null) return;
    view?.destroy();
    view = new EditorView({ parent: host, state: versionState(text, mode, app.reading.wrapCode) });
  }

  async function load(fileId: number, point: Checkpoint) {
    const mine = ++request;
    try {
      const content = await backend.contentAt(fileId, point);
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
    const point = app.asOf;
    if (!host || fileId === null || point === null) return;
    untrack(() => void load(fileId, point));
  });

  // Read and Raw are two ways of looking at the same version, kept at the
  // same place.
  $effect(() => {
    const next = mode;
    untrack(() => {
      if (view) void setMode(view, next);
      else show();
    });
  });

  // Code wrapping was turned on or off.
  $effect(() => {
    const wrapCode = app.reading.wrapCode;
    if (view) setCodeWrap(view, wrapCode);
  });

  onDestroy(() => {
    request++;
    view?.destroy();
  });
</script>

<div class="version">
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
  .view {
    flex: 1;
    min-height: 0;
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
