<script lang="ts">
  import { app } from "../app.svelte";
  import { authorLabel, changeSummary } from "../format";

  let { onReview, onMarkRead }: { onReview: () => void; onMarkRead: () => void } = $props();

  const unread = $derived(app.doc?.unread ?? null);

  // The message is split so the count can be emphasised, as in the designs.
  const message = $derived.by(() => {
    if (!unread) return null;
    if (unread.sinceRev === null) {
      const first = unread.authors[unread.authors.length - 1];
      const who = first ? authorLabel(first.kind, first.name) : "Something";
      return { lead: `${who} added this file.`, strong: "", tail: " You haven’t read it yet" };
    }
    const summary = changeSummary(unread.authors, unread.changes);
    const cut = summary.indexOf(" made ") + " made ".length;
    return {
      lead: summary.slice(0, cut),
      strong: summary.slice(cut),
      tail: " since you last read",
    };
  });

  // An agent's name is purple here as it is on its replies, when the
  // changes are all its own.
  const agent = $derived.by(() => {
    if (!unread || unread.sinceRev === null || !message) return null;
    const names = new Set(unread.authors.map((a) => authorLabel(a.kind, a.name)));
    if (names.size !== 1 || !unread.authors.every((a) => a.kind === "ai")) return null;
    const [name] = names;
    return message.lead.startsWith(name) ? { name, rest: message.lead.slice(name.length) } : null;
  });
</script>

{#if message && unread}
  <!-- Floats over the top of the document; once the reader scrolls into the
       text it gets out of the way. "Changes" in the toolbar stays. -->
  <div class="banner glass" class:away={app.scrolled} inert={app.scrolled} role="status">
    <span class="dot" aria-hidden="true"></span>
    <span class="text"
      >{#if agent}<span class="ai">{agent.name}</span>{agent.rest}{:else}{message.lead}{/if}<strong
        >{message.strong}</strong
      >{message.tail}</span
    >
    {#if unread.sinceRev !== null}
      <button class="review" onclick={onReview}>Review</button>
    {/if}
    <button class="read" onclick={onMarkRead}>Mark as read</button>
  </div>
{/if}

<style>
  .banner {
    position: absolute;
    top: 12px;
    left: 50%;
    z-index: 5;
    gap: 10px;
    max-width: calc(100% - 32px);
    padding: 0 4px 0 14px;
    font-size: 12px;
    white-space: nowrap;
    transform: translateX(-50%);
    animation: drop 320ms var(--ease-out);
    transition:
      opacity 200ms,
      transform 260ms var(--ease-out);
  }
  .banner.away {
    opacity: 0;
    transform: translate(-50%, -12px);
  }
  @keyframes drop {
    from {
      opacity: 0;
      transform: translate(-50%, -10px);
    }
  }
  .dot {
    width: 7px;
    height: 7px;
    border-radius: 50%;
    flex-shrink: 0;
    background: var(--unread);
  }
  .text {
    overflow: hidden;
    text-overflow: ellipsis;
  }
  strong {
    font-weight: 600;
  }
  .ai {
    color: var(--ai-text);
    font-weight: 600;
  }
  button {
    flex-shrink: 0;
    height: 28px;
    padding: 0 14px;
    border-radius: var(--radius-control);
    font-size: 12px;
    font-weight: 500;
    transition: background-color 120ms;
  }
  .review {
    background: var(--accent-fill);
    color: var(--on-accent);
  }
  .review:hover {
    background: var(--accent-hover);
  }
  .read {
    margin-left: -6px;
    padding: 0 10px;
    color: var(--accent);
  }
  .read:hover {
    background: var(--glass-hover);
  }
</style>
