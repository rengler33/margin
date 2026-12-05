<script lang="ts">
  import { onMount } from "svelte";
  import { app } from "../app.svelte";
  import { backend } from "../ipc";
  import { externalSessionLine } from "../agent";
  import type { ExternalSession } from "../types";

  let { now }: { now: number } = $props();

  let sessions = $state<ExternalSession[] | null>(null);
  let selected = $state<string | null>(null);
  let sheet = $state<HTMLElement>();

  const name = $derived(app.agent?.agent.name ?? "The agent");

  onMount(() => {
    sheet?.focus();
    backend
      .agentSessions()
      .then((list) => {
        sessions = list;
        selected = list[0]?.id ?? null;
      })
      .catch((e) => {
        sessions = [];
        app.fail(e);
      });
  });

  const close = () => (app.choosingSession = false);

  async function use() {
    if (!selected) return;
    try {
      await backend.startFromSession(selected);
      close();
    } catch (e) {
      app.fail(e);
    }
  }

  function onKey(event: KeyboardEvent) {
    // Nothing behind a sheet should hear its keys.
    event.stopPropagation();
    if (event.key === "Escape") {
      event.preventDefault();
      close();
    } else if (event.key === "Enter") {
      event.preventDefault();
      void use();
    } else if ((event.key === "ArrowDown" || event.key === "ArrowUp") && sessions?.length) {
      event.preventDefault();
      const at = sessions.findIndex((s) => s.id === selected);
      const next = Math.min(sessions.length - 1, Math.max(0, at + (event.key === "ArrowDown" ? 1 : -1)));
      selected = sessions[next].id;
      document.getElementById(`session-${selected}`)?.scrollIntoView({ block: "nearest" });
    }
  }
</script>

<!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions -->
<div class="scrim" onclick={close}>
  <div
    class="sheet"
    role="dialog"
    aria-modal="true"
    aria-labelledby="session-sheet-title"
    tabindex="-1"
    bind:this={sheet}
    onclick={(e) => e.stopPropagation()}
    onkeydown={onKey}
  >
    <h3 id="session-sheet-title">Start from an Existing Session</h3>
    <p>
      Margin continues from a copy. The original isn’t changed, and anything you say in it later won’t carry over.
    </p>

    {#if sessions === null}
      <div class="empty">Looking for sessions…</div>
    {:else if !sessions.length}
      <div class="empty">{name} has no sessions in this project’s folder.</div>
    {:else}
      <div class="sessions" role="listbox" aria-label="Sessions">
        {#each sessions as session (session.id)}
          <div
            id="session-{session.id}"
            class="row"
            role="option"
            tabindex="-1"
            aria-selected={session.id === selected}
            onclick={() => (selected = session.id)}
            ondblclick={() => ((selected = session.id), void use())}
          >
            <div class="title">{session.title || "Untitled session"}</div>
            <div class="meta">{externalSessionLine(session, now)}</div>
          </div>
        {/each}
      </div>
    {/if}

    <div class="buttons">
      <button class="button" onclick={close}>Cancel</button>
      <button class="button primary" disabled={!selected} onclick={use}>Use Session</button>
    </div>
  </div>
</div>

<style>
  .scrim {
    position: fixed;
    inset: 0;
    z-index: 60;
    display: flex;
    align-items: flex-start;
    justify-content: center;
    padding: 96px 24px 24px;
    background: rgba(0, 0, 0, 0.18);
    animation: fade 160ms ease-out;
  }
  .sheet {
    width: 100%;
    max-width: 400px;
    max-height: 100%;
    display: flex;
    flex-direction: column;
    padding: 18px 18px 16px;
    border-radius: 12px;
    background: var(--bg-raised);
    box-shadow:
      var(--shadow-popover),
      0 0 0 0.5px var(--border-strong);
    outline: none;
    animation: drop 220ms var(--ease-out);
  }
  @keyframes fade {
    from {
      opacity: 0;
    }
  }
  @keyframes drop {
    from {
      opacity: 0;
      transform: translateY(-10px) scale(0.98);
    }
  }
  @media (prefers-reduced-motion: reduce) {
    .scrim,
    .sheet {
      animation: none;
    }
  }
  h3 {
    margin: 0 0 4px;
    font-size: 13px;
    font-weight: 600;
  }
  p {
    margin: 0 0 12px;
    font-size: 12px;
    line-height: 1.45;
    color: var(--text-2);
  }
  .sessions {
    min-height: 0;
    overflow-y: auto;
    border: 1px solid var(--border);
    border-radius: 8px;
  }
  .row {
    padding: 8px 10px;
    border-bottom: 1px solid var(--border);
    cursor: default;
  }
  .row:last-child {
    border-bottom: 0;
  }
  .row[aria-selected="true"] {
    background: var(--accent-fill);
    color: var(--on-accent);
  }
  .title {
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .meta {
    margin-top: 1px;
    font-size: 11.5px;
    color: var(--text-2);
  }
  .row[aria-selected="true"] .meta {
    color: color-mix(in srgb, var(--on-accent) 82%, transparent);
  }
  .empty {
    padding: 22px 12px;
    border: 1px solid var(--border);
    border-radius: 8px;
    font-size: 12px;
    color: var(--text-2);
    text-align: center;
  }
  .buttons {
    flex-shrink: 0;
    display: flex;
    justify-content: flex-end;
    gap: 8px;
    margin-top: 14px;
  }
  .button {
    height: 28px;
    padding: 0 14px;
    border-radius: 999px;
    background: var(--fill);
    font-size: 13px;
  }
  .button:hover {
    background: var(--fill-selected);
  }
  .button.primary {
    background: var(--accent-fill);
    color: var(--on-accent);
  }
  .button.primary:hover {
    background: var(--accent-hover);
  }
  .button:disabled {
    opacity: 0.4;
  }
</style>
