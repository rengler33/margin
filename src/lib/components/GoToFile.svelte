<script lang="ts">
  import { onMount, tick } from "svelte";
  import { app } from "../app.svelte";
  import { backend } from "../ipc";
  import { goToFile, shown } from "../gotofile";
  import type { Part } from "../tree";
  import Icon from "./Icon.svelte";

  // Go to File (⌘P): a field over the window to type part of a file's name
  // in, and the files it finds, to pick with the arrow keys and Return.
  let {
    onSelect,
    onClose,
  }: {
    onSelect: (id: number) => void;
    /** `taken`: something else has the keyboard now, and should keep it. */
    onClose: (taken?: boolean) => void;
  } = $props();

  let input = $state<HTMLInputElement>();
  let list = $state<HTMLElement>();
  let panel = $state<HTMLElement>();
  let query = $state("");
  /** Which of the files listed Return would open. */
  let at = $state(0);

  const found = $derived(goToFile(app.project?.files ?? [], query, app.recent, app.selectedId));
  const rows = $derived(found.matches.map((match) => ({ file: match.file, ...shown(match) })));
  /** The list can get shorter under the one chosen, as files go from the project. */
  const chosen = $derived(Math.min(at, rows.length - 1));

  onMount(() => input?.focus());

  /** Choose a row with the keyboard, and bring it into sight. */
  async function choose(index: number) {
    at = index;
    await tick();
    list?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: "nearest" });
  }

  /** A row up or down; past either end it comes round to the other. */
  function move(by: number) {
    if (rows.length) void choose((chosen + by + rows.length) % rows.length);
  }

  function onInput() {
    at = 0;
    if (list) list.scrollTop = 0;
  }

  function open(index: number) {
    const row = rows[index];
    if (row) onSelect(row.file.id);
  }

  function onKey(event: KeyboardEvent) {
    // ⌃N and ⌃P are down and up in a list on a Mac, as in a text field.
    const emacs = backend.platform === "macos" && event.ctrlKey && !event.metaKey && !event.altKey;
    const key = emacs && event.key === "n" ? "ArrowDown" : emacs && event.key === "p" ? "ArrowUp" : event.key;
    switch (key) {
      case "ArrowDown":
        move(1);
        break;
      case "ArrowUp":
        move(-1);
        break;
      case "PageDown":
        if (rows.length) void choose(Math.min(rows.length - 1, chosen + 8));
        break;
      case "PageUp":
        if (rows.length) void choose(Math.max(0, chosen - 8));
        break;
      case "Enter":
        // Return that ends a composition (an accent, kana) isn't a choice.
        if (event.isComposing) return;
        open(chosen);
        break;
      case "Escape":
        onClose();
        break;
      case "Tab":
        // There is nowhere else in it to go.
        break;
      default:
        return;
    }
    // Not the window's as well: its Escape leaves a review.
    event.preventDefault();
    event.stopPropagation();
  }

  /** Something else took the keyboard, a menu command say: it is over. Not
   * when the whole window lost it, to another app: it is there to come back to. */
  function onFocusOut(event: FocusEvent) {
    if (!document.hasFocus()) return;
    if (event.relatedTarget instanceof Node && panel?.contains(event.relatedTarget)) return;
    onClose(event.relatedTarget !== null);
  }
</script>

{#snippet marked(parts: Part[])}{#each parts as part, i (i)}{#if part.hit}<b>{part.text}</b
      >{:else}{part.text}{/if}{/each}{/snippet}

<!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions (the
     keys are the field's: it keeps the keyboard throughout) -->
<div class="scrim" onpointerdown={() => onClose()}>
  <!-- Pressing in it doesn't take the keyboard from the field. -->
  <div
    class="panel"
    role="dialog"
    aria-label="Go to file"
    tabindex="-1"
    bind:this={panel}
    onpointerdown={(event) => event.stopPropagation()}
    onmousedown={(event) => {
      if (event.target !== input) event.preventDefault();
    }}
    onfocusout={onFocusOut}
  >
    <label class="field">
      <Icon name="search" size={16} stroke={1.6} />
      <input
        bind:this={input}
        bind:value={query}
        oninput={onInput}
        onkeydown={onKey}
        placeholder="Go to file"
        aria-label="Go to file"
        role="combobox"
        aria-expanded="true"
        aria-controls="go-to-file-list"
        aria-autocomplete="list"
        aria-activedescendant={rows.length ? `go-to-file-${rows[chosen].file.id}` : undefined}
        spellcheck="false"
        autocomplete="off"
        autocapitalize="off"
      />
    </label>

    <div class="list" id="go-to-file-list" role="listbox" aria-label="Files" bind:this={list}>
      {#each rows as row, i (row.file.id)}
        <!-- Chosen by the pointer when it moves, not when the list scrolls
             under it as the arrow keys go down. -->
        <div
          id="go-to-file-{row.file.id}"
          class="row"
          role="option"
          tabindex="-1"
          aria-selected={i === chosen}
          title={row.file.relPath}
          onpointermove={() => (at = i)}
          onclick={() => open(i)}
        >
          <span class="name">{@render marked(row.name)}</span>
          <span class="folder">{@render marked(row.folder)}</span>
          {#if row.file.unread}
            <span class="dot" role="img" aria-label="Changed since you last read"></span>
          {/if}
        </div>
      {:else}
        <p class="none">
          {#if query.trim()}
            No files match “{query.trim()}”
          {:else}
            No markdown files in this folder yet.
          {/if}
        </p>
      {/each}
      {#if found.more}
        <p class="none">{found.more.toLocaleString()} more. Type more of the name to find them.</p>
      {/if}
    </div>
  </div>
</div>

<style>
  /* Clear: the document stays in sight behind it. A press on it closes. */
  .scrim {
    position: fixed;
    inset: 0;
    z-index: 50;
    display: flex;
    align-items: flex-start;
    justify-content: center;
    padding: 84px 24px 24px;
  }
  .panel {
    width: 100%;
    max-width: 560px;
    max-height: min(424px, 100%);
    display: flex;
    flex-direction: column;
    overflow: hidden;
    border-radius: 14px;
    background: var(--bg-raised);
    box-shadow:
      var(--shadow-popover),
      0 0 0 0.5px var(--border-strong);
    animation: drop 180ms var(--ease-out);
  }
  @keyframes drop {
    from {
      opacity: 0;
      transform: translateY(-8px) scale(0.98);
    }
  }
  @media (prefers-reduced-motion: reduce) {
    .panel {
      animation: none;
    }
  }

  .field {
    flex-shrink: 0;
    height: 48px;
    display: flex;
    align-items: center;
    gap: 10px;
    padding: 0 16px;
    color: var(--text-2);
  }
  input {
    flex: 1;
    min-width: 0;
    height: 100%;
    border: 0;
    outline: none;
    background: transparent;
    color: var(--text);
    font-size: 16px;
    cursor: text;
  }
  input::placeholder {
    color: var(--text-3);
  }

  .list {
    min-height: 0;
    overflow-y: auto;
    padding: 6px;
    border-top: 1px solid var(--border);
    /* A row brought into sight keeps clear of the list's edge. */
    scroll-padding: 6px;
  }
  .row {
    height: 32px;
    display: flex;
    align-items: baseline;
    gap: 8px;
    /* More on the right: the unread dot keeps clear of the scrollbar, which
       on a Mac is drawn over the list's edge while it scrolls. */
    padding: 0 16px 0 10px;
    border-radius: 8px;
    line-height: 32px;
    white-space: nowrap;
  }
  .row[aria-selected="true"] {
    background: var(--accent-fill);
    color: var(--on-accent);
  }
  /* The name is kept whole; the folder gives way to it. */
  .name {
    flex: 0 0 auto;
    max-width: 75%;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .folder {
    flex: 1 1 0;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    font-size: 12px;
    color: var(--text-2);
  }
  /* What was typed, as Spotlight marks it. */
  b {
    font-weight: 650;
  }
  .folder b {
    color: var(--text);
  }
  .row[aria-selected="true"] .folder {
    color: color-mix(in srgb, var(--on-accent) 78%, transparent);
  }
  .row[aria-selected="true"] .folder b {
    color: var(--on-accent);
  }
  .dot {
    align-self: center;
    flex-shrink: 0;
    width: 7px;
    height: 7px;
    border-radius: 50%;
    background: var(--unread);
  }
  .row[aria-selected="true"] .dot {
    background: var(--on-accent);
  }
  .none {
    margin: 0;
    padding: 9px 10px;
    color: var(--text-2);
  }
</style>
