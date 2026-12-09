<script lang="ts">
  import { onMount, tick } from "svelte";
  import { app } from "../app.svelte";
  import { backend } from "../ipc";
  import { externalSessionLine } from "../agent";
  import type { ExternalSession, SessionScope } from "../types";
  import Icon from "./Icon.svelte";

  let { now }: { now: number } = $props();

  /** How much of the other folders' sessions opening them brings into view:
   * the heading and about three rows. */
  const REVEAL = 180;

  /** The sessions in this project's folder: nearly always where the one
   * wanted is. `null` while looking. */
  let here = $state<ExternalSession[] | null>(null);
  /** Those in every other folder, looked for only once they are asked for:
   * there can be a lot to read. */
  let others = $state<ExternalSession[] | null>(null);
  let looking: Promise<ExternalSession[]> | null = null;
  let showOthers = $state(false);
  let selected = $state<string | null>(null);
  let sheet = $state<HTMLElement>();
  let box = $state<HTMLElement>();
  let first = $state<HTMLElement>();

  const name = $derived(app.agent?.agent.name ?? "The agent");
  /** Every session on show, in the order the arrow keys go through them. */
  const shown = $derived([...(here ?? []), ...(showOthers ? (others ?? []) : [])]);

  const load = (scope: SessionScope) =>
    backend.agentSessions(scope).catch((e) => {
      app.fail(e);
      return [];
    });

  onMount(async () => {
    sheet?.focus();
    here = await load("project");
    selected = here[0]?.id ?? null;
    // With nothing here, the other folders are the only place left to look.
    if (!here.length) void openOthers();
  });

  const close = () => (app.choosingSession = false);

  async function openOthers() {
    showOthers = true;
    others = await (looking ??= load("elsewhere"));
    selected ??= others[0]?.id ?? null;
  }

  async function toggleOthers() {
    if (showOthers) {
      showOthers = false;
      // A session that can't be seen isn't left chosen.
      if (!here?.some((s) => s.id === selected)) selected = here?.[0]?.id ?? null;
      return;
    }
    const opened = openOthers();
    await tick();
    reveal();
    await opened;
    await tick();
    if (showOthers) reveal();
  }

  /** The heading stays in view as the list scrolls, so opening it at the foot
   * of a long list would show nothing new: bring the first rows up. */
  function reveal() {
    if (!box || !first) return;
    const heading = first.offsetHeight;
    const top = Math.min(heading, heading + REVEAL - box.clientHeight);
    if (box.scrollTop < top) box.scrollTop = top;
  }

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
    } else if ((event.key === "ArrowDown" || event.key === "ArrowUp") && shown.length) {
      event.preventDefault();
      const at = shown.findIndex((s) => s.id === selected);
      const next = Math.min(shown.length - 1, Math.max(0, at + (event.key === "ArrowDown" ? 1 : -1)));
      selected = shown[next].id;
      document.getElementById(`session-${selected}`)?.scrollIntoView({ block: "nearest" });
    }
  }
</script>

{#snippet rows(sessions: ExternalSession[], label: string)}
  <div role="listbox" aria-label={label}>
    {#each sessions as session (session.id)}
      <!-- svelte-ignore a11y_click_events_have_key_events -->
      <div
        id="session-{session.id}"
        class="row"
        role="option"
        tabindex="-1"
        aria-selected={session.id === selected}
        title={session.folder}
        onclick={() => (selected = session.id)}
        ondblclick={() => ((selected = session.id), void use())}
      >
        <div class="title">{session.title || "Untitled session"}</div>
        <div class="meta">{externalSessionLine(session, now)}</div>
      </div>
    {/each}
  </div>
{/snippet}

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

    <div class="sessions" bind:this={box}>
      {#if here === null}
        <div class="note">Looking for sessions…</div>
      {:else}
        <div bind:this={first}>
          {#if here.length}
            {@render rows(here, "Sessions in this project’s folder")}
          {:else}
            <div class="note">{name} has no sessions in this project’s folder.</div>
          {/if}
        </div>
        <button class="heading" aria-expanded={showOthers} aria-controls="other-sessions" onclick={toggleOthers}>
          <Icon name={showOthers ? "chevron-down" : "chevron-right"} size={12} stroke={2} />
          Other Folders
        </button>
        {#if showOthers}
          <div id="other-sessions">
            {#if others === null}
              <div class="note">Looking for sessions…</div>
            {:else if others.length}
              {@render rows(others, "Sessions in other folders")}
            {:else}
              <div class="note">{name} has no sessions in other folders.</div>
            {/if}
          </div>
        {/if}
      {/if}
    </div>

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
    /* A row scrolled to isn't left under the heading. */
    scroll-padding-block: 28px;
    border: 1px solid var(--border);
    border-radius: 8px;
  }
  /* What opens the other folders' sessions. It stays in view at whichever
     edge the list has scrolled it to, so it can be reached from a long list
     and shut from the middle of its own. */
  .heading {
    position: sticky;
    top: 0;
    bottom: 0;
    z-index: 1;
    display: flex;
    align-items: center;
    gap: 4px;
    width: 100%;
    height: 28px;
    padding: 0 8px;
    /* Opaque: rows pass under it. */
    background:
      linear-gradient(var(--fill-quiet), var(--fill-quiet)),
      var(--bg-raised);
    /* Lines that take no room, and are clipped where the list's own edge is. */
    box-shadow:
      0 -1px var(--border),
      0 1px var(--border);
    font-size: 11.5px;
    font-weight: 600;
    color: var(--text-2);
    text-align: left;
  }
  .heading:hover {
    background:
      linear-gradient(var(--fill-selected), var(--fill-selected)),
      var(--bg-raised);
  }
  .heading:focus-visible {
    outline-offset: -2px;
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
  .note {
    padding: 22px 12px;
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
