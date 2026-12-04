<script lang="ts">
  import { onMount } from "svelte";
  import { dismissable } from "../actions";
  import { backend } from "../ipc";
  import { shortcut } from "../format";
  import { renderInline } from "../markdown/inline";
  import { KIND_LABEL } from "../threads/prompt";
  import type { ThreadKind } from "../types";
  import Icon from "./Icon.svelte";

  let {
    quote,
    left,
    top,
    above,
    onSubmit,
    onCopyPrompt,
    onCancel,
  }: {
    quote: string;
    /** Position within the editor pane. */
    left: number;
    top: number;
    /** The popover sits above its anchor rather than below. */
    above: boolean;
    onSubmit: (kind: ThreadKind, body: string) => Promise<void>;
    onCopyPrompt: (kind: ThreadKind, body: string) => Promise<void>;
    onCancel: () => void;
  } = $props();

  const KINDS: Array<{ id: ThreadKind; icon: "question" | "pencil" | "bookmark" }> = [
    { id: "question", icon: "question" },
    { id: "changeRequest", icon: "pencil" },
    { id: "note", icon: "bookmark" },
  ];

  let kind = $state<ThreadKind>("question");
  let body = $state("");
  let busy = $state(false);
  let copied = $state(false);
  let textarea = $state<HTMLTextAreaElement>();

  const ready = $derived(body.trim().length > 0 && !busy);

  async function submit() {
    if (!ready) return;
    busy = true;
    try {
      await onSubmit(kind, body);
    } finally {
      busy = false;
    }
  }

  async function copy() {
    if (!body.trim()) return;
    await onCopyPrompt(kind, body);
    copied = true;
    setTimeout(() => (copied = false), 1600);
  }

  function onKey(event: KeyboardEvent) {
    if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
      event.preventDefault();
      void submit();
    }
  }

  function showQuote(node: HTMLElement, text: string) {
    node.replaceChildren(renderInline(text.replace(/\s*\n\s*/g, " ")));
  }

  onMount(() => textarea?.focus());
</script>

<!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
<section
  class="popover"
  class:above
  aria-label="New comment"
  style:left="{left}px"
  style:top="{top}px"
  use:dismissable={onCancel}
  onkeydown={onKey}
>
  <div class="fields">
    <blockquote class={kind} use:showQuote={quote}></blockquote>

    <div class="segmented kinds" role="radiogroup" aria-label="Comment type">
      {#each KINDS as option (option.id)}
        <button role="radio" aria-checked={kind === option.id} class={option.id} onclick={() => (kind = option.id)}>
          <Icon name={option.icon} size={13} stroke={1.7} />
          {KIND_LABEL[option.id]}
        </button>
      {/each}
    </div>

    <textarea
      bind:this={textarea}
      bind:value={body}
      aria-label="Comment"
      placeholder={kind === "question"
        ? "What do you want to know?"
        : kind === "changeRequest"
          ? "What should change?"
          : "A note to yourself. Notes are never sent to an AI."}
    ></textarea>
  </div>

  <div class="footer">
    {#if kind !== "note"}
      <button class="copy" disabled={!body.trim()} onclick={copy}>
        <Icon name="copy" size={14} stroke={1.6} />
        {copied ? "Copied" : "Copy as prompt"}
      </button>
    {/if}
    <span class="grow"></span>
    <button class="cancel" onclick={onCancel}>Cancel</button>
    <button class="submit" disabled={!ready} onclick={submit}>
      Comment <kbd>{shortcut(backend.platform, "⌘↩")}</kbd>
    </button>
  </div>
</section>

<style>
  .popover {
    position: absolute;
    z-index: 15;
    width: 420px;
    background: var(--bg-raised);
    border: 1px solid var(--border-strong);
    border-radius: 14px;
    box-shadow: var(--shadow-popover);
    transform-origin: top left;
    animation: pop 180ms var(--ease-out);
    user-select: none;
    -webkit-user-select: none;
  }
  .popover.above {
    transform: translateY(-100%);
    animation: none;
  }
  @keyframes pop {
    from {
      opacity: 0;
      transform: scale(0.97) translateY(-4px);
    }
  }
  .fields {
    display: flex;
    flex-direction: column;
    gap: 12px;
    padding: 16px 16px 0;
  }
  blockquote {
    margin: 0;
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
  }
  blockquote.changeRequest {
    box-shadow: inset 2px 0 0 var(--thread-c-line);
  }
  blockquote.note {
    box-shadow: inset 2px 0 0 var(--thread-n-line);
  }
  .kinds {
    display: flex;
  }
  .kinds button {
    flex: 1;
    height: 26px;
    padding: 0 6px;
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 6px;
  }
  .kinds .changeRequest[aria-checked="true"] {
    color: var(--thread-c-text);
  }
  textarea {
    height: 92px;
    resize: none;
    padding: 10px 12px;
    border: 1px solid var(--border-strong);
    border-radius: 9px;
    background: var(--bg-raised);
    font-size: 13.5px;
    line-height: 1.5;
    outline: none;
    cursor: text;
  }
  textarea:focus {
    border-color: var(--accent);
    box-shadow: 0 0 0 3px var(--accent-soft);
  }
  textarea::placeholder {
    color: var(--text-3);
  }
  .footer {
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 12px 16px 14px;
  }
  .grow {
    flex: 1;
  }
  .footer button {
    height: 30px;
    font-size: 12px;
    white-space: nowrap;
  }
  .copy {
    display: flex;
    align-items: center;
    gap: 6px;
    padding: 0 10px;
    margin-left: -10px;
    border-radius: 7px;
    color: var(--accent);
    font-weight: 500;
  }
  .copy:hover:not(:disabled) {
    background: var(--fill-hover);
  }
  .cancel {
    padding: 0 12px;
    border: 1px solid var(--border-strong);
    border-radius: 15px;
    background: var(--bg-raised);
  }
  .submit {
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 0 14px;
    border-radius: 15px;
    background: var(--accent-fill);
    color: var(--on-accent);
    font-weight: 500;
  }
  .footer button:disabled {
    opacity: 0.45;
  }
  kbd {
    font: inherit;
    font-size: 11px;
    opacity: 0.85;
  }
</style>
