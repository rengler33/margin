<script lang="ts">
  import { app } from "../app.svelte";
  import { backend } from "../ipc";
  import { dismissable } from "../actions";
  import { isActive, sessionLine, unsent } from "../agent";
  import Icon from "./Icon.svelte";

  let { now }: { now: number } = $props();

  let open = $state(false);

  const info = $derived(app.agent);
  const name = $derived(info?.agent.name ?? "");
  const toSend = $derived(unsent(info, app.threads));
  // The session can't be changed under a run.
  const busy = $derived(info?.runs.some(isActive) ?? false);
  const away = $derived(info?.session.inTerminal ?? false);

  /** Run a menu item; what changed comes back as an event. */
  async function act(action: () => Promise<unknown>) {
    open = false;
    try {
      await action();
    } catch (e) {
      app.fail(e);
    }
  }
</script>

{#if info}
  <div class="anchor">
    <button
      class="session"
      aria-haspopup="menu"
      aria-expanded={open}
      aria-label="{name} session"
      onclick={() => (open = !open)}
    >
      <span class="spark"><Icon name="spark" size={13} /></span>
      <b>{name}</b>
      <span class="meta" class:warn={!info.agent.installed}>· {sessionLine(info, now)}</span>
      <span class="grow"></span>
      <span class="chevron"><Icon name="chevron-down" size={14} stroke={1.6} /></span>
    </button>

    {#if open}
      <div class="menu" role="menu" aria-label="{name} session" use:dismissable={() => (open = false)}>
        {#if away}
          <button role="menuitem" onclick={() => act(() => backend.continueHere())}>Continue Here</button>
          <hr />
        {/if}
        <button
          role="menuitem"
          disabled={!toSend.length || away}
          onclick={() => act(() => backend.sendThreads(toSend))}
        >
          Send All Open Threads
          {#if toSend.length}<span class="count">{toSend.length}</span>{/if}
        </button>
        <hr />
        {#if info.agent.canFork}
          <button role="menuitem" disabled={busy || away} onclick={() => ((open = false), (app.choosingSession = true))}>
            Start from an Existing Session…
          </button>
        {/if}
        <button
          role="menuitem"
          disabled={busy || away || !(info.session.started || info.session.startsFromCopy)}
          onclick={() => act(() => backend.newAgentSession())}
        >
          New Session
        </button>
        <button
          role="menuitem"
          disabled={busy || away || !info.session.started}
          onclick={() => act(() => backend.openInTerminal())}
        >
          Open in Terminal
        </button>
        {#if info.agents.length > 1}
          <hr />
          <div class="label">Agent</div>
          {#each info.agents as agent (agent.id)}
            <button
              role="menuitemradio"
              aria-checked={agent.id === info.agent.id}
              disabled={busy || !agent.installed}
              title={agent.installed ? undefined : agent.installHint}
              onclick={() => act(() => backend.setProjectAgent(agent.id))}
            >
              <span class="tick">{#if agent.id === info.agent.id}<Icon name="check" size={13} stroke={2} />{/if}</span>
              {agent.name}
              {#if !agent.installed}<span class="count">Not installed</span>{/if}
            </button>
          {/each}
          {#if info.defaultAgent !== info.agent.id}
            <button role="menuitem" onclick={() => act(() => backend.setDefaultAgent(info.agent.id))}>
              <span class="tick"></span>Use {name} for New Projects
            </button>
          {/if}
        {/if}
        <hr />
        <p class="note">
          {#if !info.agent.installed}
            {name} isn’t installed. {info.agent.installHint}
          {:else if away}
            {name} has this session in Terminal. Margin sends to it again when you leave {name} there, or choose
            Continue Here.
          {:else}
            Margin keeps its own session for this project. Your terminal sessions are never changed.
          {/if}
        </p>
      </div>
    {/if}
  </div>
{/if}

<style>
  .anchor {
    position: relative;
    flex-shrink: 0;
    margin: 0 12px 10px;
  }
  .session {
    width: 100%;
    height: 34px;
    display: flex;
    align-items: center;
    gap: 6px;
    padding: 0 8px 0 10px;
    border: 1px solid var(--border);
    border-radius: 999px;
    background: var(--bg-raised);
    font-size: 12px;
    text-align: left;
    transition:
      border-color 140ms,
      box-shadow 140ms;
  }
  .session[aria-expanded="true"] {
    border-color: color-mix(in srgb, var(--accent) 55%, transparent);
    box-shadow: 0 0 0 3px var(--accent-soft);
  }
  .spark {
    color: var(--ai);
    display: flex;
  }
  b {
    font-weight: 600;
    white-space: nowrap;
  }
  .meta {
    min-width: 0;
    color: var(--text-2);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .meta.warn {
    color: var(--warning-text);
  }
  .grow {
    flex: 1;
  }
  .chevron {
    display: flex;
    color: var(--text-2);
  }

  .menu {
    position: absolute;
    top: calc(100% + 6px);
    left: 0;
    right: 0;
    z-index: 20;
    padding: 5px;
    display: flex;
    flex-direction: column;
    background: var(--bg-raised);
    border: 1px solid var(--border-strong);
    border-radius: 10px;
    box-shadow: var(--shadow-popover);
    transform-origin: top center;
    animation: pop 160ms var(--ease-out);
  }
  @keyframes pop {
    from {
      opacity: 0;
      transform: scale(0.97) translateY(-4px);
    }
  }
  @media (prefers-reduced-motion: reduce) {
    .menu {
      animation: none;
    }
  }
  .menu button {
    height: 28px;
    display: flex;
    align-items: center;
    padding: 0 8px;
    border-radius: 6px;
    text-align: left;
    white-space: nowrap;
  }
  .menu button:hover:not(:disabled),
  .menu button:focus-visible {
    background: var(--accent-fill);
    color: var(--on-accent);
    outline: none;
  }
  .menu button:disabled {
    color: var(--text-3);
    cursor: default;
  }
  .count {
    margin-left: auto;
    padding-left: 12px;
    font-size: 12px;
    color: var(--text-3);
  }
  .menu button:hover:not(:disabled) .count,
  .menu button:focus-visible .count {
    color: color-mix(in srgb, var(--on-accent) 80%, transparent);
  }
  .tick {
    width: 18px;
    display: flex;
    flex-shrink: 0;
  }
  .label {
    padding: 4px 8px 2px;
    font-size: 11px;
    font-weight: 600;
    color: var(--text-2);
  }
  hr {
    height: 1px;
    margin: 5px 8px;
    border: 0;
    background: var(--border);
  }
  .note {
    margin: 0;
    padding: 4px 8px 6px;
    font-size: 11.5px;
    line-height: 1.4;
    color: var(--text-2);
  }
</style>
