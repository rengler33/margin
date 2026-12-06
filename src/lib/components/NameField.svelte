<script lang="ts">
  import { onMount } from "svelte";
  import { app } from "../app.svelte";
  import type { NewEntry } from "../types";

  // The name of a file or folder about to be made, typed where it will sit
  // in the list. Nothing is made until it is given.
  let {
    kind,
    onCommit,
    onCancel,
  }: {
    kind: NewEntry["kind"];
    /** Make it. Rejects with the reason, in words, if it can't be made. */
    onCommit: (name: string) => Promise<void>;
    onCancel: () => void;
  } = $props();

  let input = $state<HTMLInputElement>();
  let value = $state("");
  let error = $state<string | null>(null);
  let busy = false;

  /** A file is given `.md` unless the name says it is markdown already. */
  const suffix = $derived(kind === "file" && !/\.(md|markdown)$/i.test(value.trim()) ? ".md" : "");

  onMount(() => input?.focus());

  /** `typing`: Return was pressed, so the reader is here to see what went
   * wrong and try another name. Clicking away, they are not. */
  async function commit(typing: boolean) {
    if (busy) return;
    busy = true;
    try {
      await onCommit(value);
    } catch (e) {
      const reason = e instanceof Error ? e.message : String(e);
      if (typing) {
        error = reason;
        input?.focus();
      } else {
        app.fail(reason);
        onCancel();
      }
    } finally {
      busy = false;
    }
  }

  function onKey(event: KeyboardEvent) {
    if (event.key === "Enter") {
      event.preventDefault();
      if (value.trim()) void commit(true);
    } else if (event.key === "Escape") {
      // Not the window's Escape as well, which leaves a review.
      event.preventDefault();
      event.stopPropagation();
      onCancel();
    }
  }

  /** The input is only as wide as the name; the rest of the field is still
   * somewhere to click into it. Kept from blurring, which would commit. */
  function onFieldDown(event: MouseEvent) {
    if (event.target === input) return;
    event.preventDefault();
    input?.focus();
  }

  function onBlur() {
    if (busy) return;
    if (value.trim()) void commit(false);
    else onCancel();
  }
</script>

<!-- svelte-ignore a11y_no_static_element_interactions -->
<span class="field" class:wrong={error !== null} onmousedown={onFieldDown}>
  <!-- The input is as wide as what is typed, so `.md` follows it. -->
  <span class="fit" data-value={value || "Name"}>
    <input
      bind:this={input}
      bind:value
      size={1}
      onkeydown={onKey}
      onblur={onBlur}
      oninput={() => (error = null)}
      placeholder="Name"
      aria-label={kind === "file" ? "Name of the new file" : "Name of the new folder"}
      aria-invalid={error !== null}
      spellcheck="false"
      autocomplete="off"
      autocapitalize="off"
    />
  </span>
  {#if suffix}<span class="suffix" aria-hidden="true">{suffix}</span>{/if}
</span>
{#if error}
  <p class="reason" role="alert">{error}</p>
{/if}

<style>
  .field {
    flex: 1;
    min-width: 0;
    height: 24px;
    display: flex;
    align-items: center;
    padding: 0 7px;
    border-radius: 6px;
    background: var(--bg);
    outline: 2px solid var(--accent);
    outline-offset: -1px;
    overflow: hidden;
    cursor: text;
  }
  .field.wrong {
    outline-color: var(--del-text);
  }
  .fit {
    display: inline-grid;
    min-width: 0;
  }
  .fit::after {
    content: attr(data-value);
    grid-area: 1 / 1;
    visibility: hidden;
    white-space: pre;
  }
  input {
    grid-area: 1 / 1;
    width: 100%;
    min-width: 0;
    padding: 0;
    border: 0;
    outline: none;
    background: transparent;
    color: var(--text);
    font: inherit;
    cursor: text;
  }
  input::placeholder {
    color: var(--text-3);
  }
  .suffix {
    flex-shrink: 0;
    color: var(--text-3);
  }
  /* Under the field, across the row. The row is a flex line, so this takes
     a line of its own beneath it. */
  .reason {
    flex-basis: 100%;
    margin: 0;
    padding: 3px 2px 5px;
    font-size: 11px;
    line-height: 1.35;
    color: var(--del-text);
  }
</style>
