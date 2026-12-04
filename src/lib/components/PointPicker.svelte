<script lang="ts">
  import { dismissable } from "../actions";
  import { pointKey, type PointOption } from "../format";
  import type { Point } from "../types";
  import Icon from "./Icon.svelte";

  let {
    label,
    current,
    options,
    name,
    onPick,
  }: {
    /** What the control shows when closed. */
    label: string;
    current: Point;
    options: PointOption[];
    /** Accessible name: which end of the comparison this is. */
    name: string;
    onPick: (point: Point) => void;
  } = $props();

  let open = $state(false);
  const currentKey = $derived(pointKey(current));
</script>

<div class="picker">
  <button class="trigger" aria-haspopup="listbox" aria-expanded={open} aria-label="{name}: {label}" onclick={() => (open = !open)}>
    <span class="text">{label}</span>
    <Icon name="chevron-down" size={10} stroke={2.4} />
  </button>
  {#if open}
    <div class="menu" role="listbox" aria-label={name} use:dismissable={() => (open = false)}>
      {#each options as option (pointKey(option.point))}
        <button
          role="option"
          aria-selected={pointKey(option.point) === currentKey}
          onclick={() => {
            open = false;
            onPick(option.point);
          }}
        >
          <span class="mark"><span class={option.mark}></span></span>
          <span class="body">
            <span class="name">{option.label}</span>
            <span class="detail">{option.detail}</span>
          </span>
          {#if pointKey(option.point) === currentKey}<Icon name="check" size={14} stroke={2} />{/if}
        </button>
      {/each}
    </div>
  {/if}
</div>

<style>
  .picker {
    position: relative;
    min-width: 0;
  }
  .trigger {
    height: 28px;
    width: 100%;
    max-width: 220px;
    display: flex;
    align-items: center;
    gap: 6px;
    padding: 0 12px;
    border: 1px solid var(--border-strong);
    border-radius: var(--radius-control);
    background: var(--bg-raised);
    font-size: 12px;
    color: var(--text);
  }
  .trigger:hover {
    background: var(--fill-hover);
  }
  .trigger :global(svg) {
    color: var(--text-2);
  }
  .text {
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .menu {
    position: absolute;
    top: calc(100% + 6px);
    left: 50%;
    z-index: 30;
    width: 300px;
    max-height: min(60vh, 420px);
    overflow-y: auto;
    padding: 6px;
    display: flex;
    flex-direction: column;
    background: var(--bg-raised);
    border: 1px solid var(--border-strong);
    border-radius: 12px;
    box-shadow: var(--shadow-popover);
    transform: translateX(-50%);
    animation: pop 160ms var(--ease-out);
  }
  @keyframes pop {
    from {
      opacity: 0;
      transform: translateX(-50%) translateY(-4px);
    }
  }
  .menu button {
    display: flex;
    align-items: flex-start;
    gap: 10px;
    padding: 7px 8px;
    border-radius: 7px;
    text-align: left;
  }
  .menu button:hover,
  .menu button:focus-visible {
    background: var(--fill);
    outline: none;
  }
  .menu button :global(svg) {
    margin-top: 2px;
    color: var(--accent);
  }
  .body {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 1px;
  }
  .name {
    font-size: 12px;
    font-weight: 600;
  }
  .detail {
    font-size: 11px;
    color: var(--text-2);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .mark {
    width: 12px;
    flex-shrink: 0;
    display: flex;
    justify-content: center;
    padding-top: 3px;
  }
  .mark span {
    width: 9px;
    height: 9px;
    border-radius: 50%;
    background: var(--external);
  }
  .mark .user {
    background: var(--you);
  }
  .mark .ai {
    background: var(--ai);
  }
  .mark .ring {
    background: none;
    box-shadow: inset 0 0 0 2px var(--text-2);
  }
  .mark .diamond,
  .mark .git {
    width: 8px;
    height: 8px;
    border-radius: 1px;
    background: var(--git);
    transform: rotate(45deg);
  }
</style>
