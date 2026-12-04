<script lang="ts">
  import { app } from "../app.svelte";
  import { backend } from "../ipc";
  import { dismissable } from "../actions";
  import { authorLabel, plural, shortcut, stamp } from "../format";
  import { renderInline } from "../markdown/inline";
  import { KIND_LABEL } from "../threads/prompt";
  import type { ThreadInfo } from "../types";
  import Icon from "./Icon.svelte";

  let {
    now,
    onShowThread,
    onPrompt,
  }: { now: number; onShowThread: (id: number) => void; onPrompt: (id: number) => string | null } = $props();

  let replies = $state<Record<number, string>>({});
  let showResolved = $state(false);
  let menuFor = $state<number | null>(null);
  let copiedFor = $state<number | null>(null);

  const open = $derived(app.threads.filter((t) => t.status === "open"));
  const resolved = $derived(app.threads.filter((t) => t.status === "resolved"));
  // Document order; threads whose text is gone sink to the end.
  const ordered = $derived(
    [...open].sort((a, b) => (app.places[a.id]?.from ?? Infinity) - (app.places[b.id]?.from ?? Infinity)),
  );

  /** Swap an updated thread into the list. */
  function adopt(thread: ThreadInfo) {
    app.threads = app.threads.map((t) => (t.id === thread.id ? thread : t));
  }

  async function reply(thread: ThreadInfo) {
    const body = (replies[thread.id] ?? "").trim();
    if (!body) return;
    try {
      adopt(await backend.replyThread(thread.id, body));
      replies[thread.id] = "";
    } catch (e) {
      app.fail(e);
    }
  }

  async function setStatus(thread: ThreadInfo, status: ThreadInfo["status"]) {
    try {
      adopt(await backend.setThreadStatus(thread.id, status));
      if (status === "resolved" && app.activeThread === thread.id) app.activeThread = null;
    } catch (e) {
      app.fail(e);
    }
  }

  async function remove(thread: ThreadInfo) {
    menuFor = null;
    try {
      await backend.deleteThread(thread.id);
      app.threads = app.threads.filter((t) => t.id !== thread.id);
    } catch (e) {
      app.fail(e);
    }
  }

  async function copyPrompt(thread: ThreadInfo) {
    menuFor = null;
    const prompt = onPrompt(thread.id);
    if (!prompt) return;
    try {
      await navigator.clipboard.writeText(prompt);
      copiedFor = thread.id;
      setTimeout(() => (copiedFor = copiedFor === thread.id ? null : copiedFor), 1600);
    } catch (e) {
      app.fail(e);
    }
  }

  function select(thread: ThreadInfo) {
    app.activeThread = thread.id;
    onShowThread(thread.id);
  }

  /** Render the quote's inline markdown, as the document shows it. */
  function quote(node: HTMLElement, text: string) {
    const set = (value: string) => node.replaceChildren(renderInline(value.replace(/\s*\n\s*/g, " ")));
    set(text);
    return { update: set };
  }
</script>

{#snippet card(thread: ThreadInfo)}
  {@const place = app.places[thread.id]}
  {@const orphaned = thread.status === "open" && place === null}
  <!-- svelte-ignore a11y_no_noninteractive_element_interactions, a11y_click_events_have_key_events -->
  <section
    class="thread {thread.kind}"
    class:active={app.activeThread === thread.id}
    aria-label="{KIND_LABEL[thread.kind]} thread"
    onclick={() => select(thread)}
  >
    <div class="top">
      <span class="kind">{KIND_LABEL[thread.kind]}</span>
      {#if orphaned}
        <span class="where lost" title="The text this was about has been removed or rewritten">Text no longer found</span>
      {:else if place?.section}
        <span class="where">{place.section}</span>
      {/if}
      <span class="grow"></span>
      {#if copiedFor === thread.id}<span class="where">Copied</span>{/if}
      <div class="anchor">
        <button
          class="more"
          aria-label="Thread actions"
          aria-expanded={menuFor === thread.id}
          onclick={(e) => {
            e.stopPropagation();
            menuFor = menuFor === thread.id ? null : thread.id;
          }}
        >
          <Icon name="more" size={16} />
        </button>
        {#if menuFor === thread.id}
          <div class="menu" role="menu" use:dismissable={() => (menuFor = null)}>
            {#if thread.kind !== "note"}
              <button role="menuitem" onclick={(e) => (e.stopPropagation(), copyPrompt(thread))}>Copy as prompt</button>
            {/if}
            {#if thread.status === "resolved"}
              <button role="menuitem" onclick={(e) => (e.stopPropagation(), (menuFor = null), setStatus(thread, "open"))}>Reopen</button>
            {/if}
            <button role="menuitem" class="danger" onclick={(e) => (e.stopPropagation(), remove(thread))}>Delete thread</button>
          </div>
        {/if}
      </div>
    </div>

    <blockquote use:quote={thread.quote}></blockquote>

    <div class="messages">
      {#each thread.comments as comment (comment.id)}
        <div class="message">
          <span class="avatar" aria-hidden="true">Y</span>
          <div class="text">
            <span class="byline">
              <strong>{authorLabel(comment.authorKind, null)}</strong>
              <span class="when">· {stamp(comment.createdAt, now)}</span>
            </span>
            <span class="body">{comment.body}</span>
          </div>
        </div>
      {/each}
    </div>

    {#if thread.status === "open"}
      <div class="actions">
        <label class="reply">
          <input
            placeholder="Reply…"
            aria-label="Reply to thread"
            bind:value={replies[thread.id]}
            onclick={(e) => e.stopPropagation()}
            onkeydown={(e) => {
              if (e.key === "Enter" && !e.shiftKey) {
                e.preventDefault();
                void reply(thread);
              }
            }}
          />
          <button
            aria-label="Send reply"
            disabled={!(replies[thread.id] ?? "").trim()}
            onclick={(e) => (e.stopPropagation(), reply(thread))}
          >
            <Icon name="send" size={12} stroke={2.4} />
          </button>
        </label>
        <button class="resolve" onclick={(e) => (e.stopPropagation(), setStatus(thread, "resolved"))}>Resolve</button>
      </div>
    {/if}
  </section>
{/snippet}

<div class="threads">
  <div class="list">
    {#each ordered as thread (thread.id)}
      {@render card(thread)}
    {:else}
      <div class="empty">
        <p class="empty-title">No open threads</p>
        <p>Select some text in the document and choose Comment to ask a question, request a change, or leave yourself a note.</p>
      </div>
    {/each}

    {#if resolved.length}
      <button class="resolved-toggle" aria-expanded={showResolved} onclick={() => (showResolved = !showResolved)}>
        <Icon name="check" size={14} stroke={1.6} />
        {plural(resolved.length, "resolved thread")}
        <span class="grow"></span>
        <Icon name={showResolved ? "chevron-down" : "chevron-right"} size={12} stroke={2} />
      </button>
      {#if showResolved}
        {#each resolved as thread (thread.id)}
          {@render card(thread)}
        {/each}
      {/if}
    {/if}
  </div>

  <p class="foot">
    Select text and press <kbd>{shortcut(backend.platform, "⌥⌘M")}</kbd> to comment
  </p>
</div>

<style>
  .threads {
    flex: 1;
    min-height: 0;
    display: flex;
    flex-direction: column;
  }
  .list {
    flex: 1;
    min-height: 0;
    overflow-y: auto;
    padding: 4px 12px 12px;
    display: flex;
    flex-direction: column;
    gap: 10px;
  }
  .thread {
    background: var(--bg-raised);
    border: 1px solid var(--border);
    border-radius: 12px;
    box-shadow: 0 1px 2px rgba(0, 0, 0, 0.04);
    transition:
      border-color 140ms,
      box-shadow 140ms;
  }
  .thread.active {
    border-color: color-mix(in srgb, var(--accent) 55%, transparent);
    box-shadow: 0 0 0 3px var(--accent-soft);
  }
  .top {
    display: flex;
    align-items: center;
    gap: 6px;
    padding: 10px 8px 0 14px;
    min-height: 34px;
  }
  .kind {
    padding: 2px 6px;
    border-radius: 4px;
    font-size: 11px;
    font-weight: 600;
    background: var(--thread-q-chip);
    white-space: nowrap;
  }
  .changeRequest .kind {
    background: var(--thread-c-chip);
    color: var(--thread-c-text);
  }
  .note .kind {
    background: var(--thread-n-chip);
  }
  .where {
    font-size: 11px;
    color: var(--text-2);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .where.lost {
    color: var(--warning-text);
  }
  .grow {
    flex: 1;
  }
  .anchor {
    position: relative;
  }
  .more {
    width: 26px;
    height: 24px;
    border-radius: 6px;
    display: flex;
    align-items: center;
    justify-content: center;
    color: var(--text-2);
  }
  .more:hover,
  .more[aria-expanded="true"] {
    background: var(--fill);
    color: var(--text);
  }
  .menu {
    position: absolute;
    top: calc(100% + 4px);
    right: 0;
    z-index: 10;
    min-width: 170px;
    padding: 5px;
    display: flex;
    flex-direction: column;
    background: var(--bg-raised);
    border: 1px solid var(--border-strong);
    border-radius: 10px;
    box-shadow: var(--shadow-popover);
  }
  .menu button {
    height: 28px;
    padding: 0 8px;
    border-radius: 6px;
    text-align: left;
    white-space: nowrap;
  }
  .menu button:hover {
    background: var(--fill);
  }
  .menu .danger {
    color: var(--del-text);
  }

  blockquote {
    margin: 8px 14px 0;
    padding: 0 0 0 10px;
    box-shadow: inset 2px 0 0 var(--thread-q-line);
    font-family: var(--font-serif);
    font-size: 14px;
    line-height: 1.45;
    color: var(--text-quiet);
    overflow: hidden;
    display: -webkit-box;
    -webkit-line-clamp: 3;
    line-clamp: 3;
    -webkit-box-orient: vertical;
    user-select: text;
    -webkit-user-select: text;
  }
  .changeRequest blockquote {
    box-shadow: inset 2px 0 0 var(--thread-c-line);
  }
  .note blockquote {
    box-shadow: inset 2px 0 0 var(--thread-n-line);
  }
  blockquote :global(code) {
    font-family: var(--font-mono);
    font-size: 0.85em;
  }

  .messages {
    display: flex;
    flex-direction: column;
    gap: 12px;
    padding: 12px 14px;
  }
  .message {
    display: flex;
    gap: 10px;
  }
  .avatar {
    width: 22px;
    height: 22px;
    flex-shrink: 0;
    border-radius: 50%;
    display: flex;
    align-items: center;
    justify-content: center;
    background: var(--accent-fill);
    color: var(--on-accent);
    font-size: 11px;
    font-weight: 600;
  }
  .text {
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 2px;
  }
  .byline {
    font-size: 12px;
  }
  .byline strong {
    font-weight: 600;
  }
  .when {
    color: var(--text-2);
  }
  .body {
    line-height: 1.45;
    white-space: pre-wrap;
    overflow-wrap: anywhere;
    user-select: text;
    -webkit-user-select: text;
  }

  .actions {
    display: flex;
    gap: 8px;
    padding: 0 14px 12px;
  }
  .reply {
    flex: 1;
    min-width: 0;
    height: 30px;
    display: flex;
    align-items: center;
    padding: 0 4px 0 10px;
    border: 1px solid var(--border-strong);
    border-radius: 15px;
    background: var(--bg-raised);
  }
  .reply:focus-within {
    border-color: var(--accent);
    box-shadow: 0 0 0 3px var(--accent-soft);
  }
  .reply input {
    flex: 1;
    min-width: 0;
    border: 0;
    outline: none;
    background: transparent;
    cursor: text;
  }
  .reply button {
    width: 22px;
    height: 22px;
    flex-shrink: 0;
    border-radius: 50%;
    display: flex;
    align-items: center;
    justify-content: center;
    background: var(--accent-fill);
    color: var(--on-accent);
    transition: opacity 120ms;
  }
  .reply button:disabled {
    opacity: 0.35;
  }
  .resolve {
    height: 30px;
    padding: 0 12px;
    border: 1px solid var(--border-strong);
    border-radius: 15px;
    background: var(--bg-raised);
    font-size: 12px;
  }
  .resolve:hover {
    background: var(--fill-hover);
  }

  .resolved-toggle {
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 6px 4px;
    font-size: 12px;
    color: var(--text-2);
    border-radius: 6px;
  }
  .resolved-toggle:hover {
    color: var(--text);
  }
  .empty {
    padding: 24px 12px;
    color: var(--text-2);
    line-height: 1.5;
    text-align: center;
  }
  .empty p {
    margin: 0;
  }
  .empty-title {
    font-weight: 600;
    color: var(--text);
    padding-bottom: 4px;
  }
  .foot {
    flex-shrink: 0;
    margin: 0;
    padding: 10px 16px 14px;
    border-top: 1px solid var(--border);
    font-size: 12px;
    color: var(--text-2);
  }
  kbd {
    font: inherit;
    padding: 1px 5px;
    border-radius: 4px;
    background: var(--fill);
    color: var(--text);
  }
</style>
