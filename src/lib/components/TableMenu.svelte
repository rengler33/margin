<script lang="ts">
  import { dismissable } from "../actions";
  import type { TableMenu } from "../editor/tableedit";

  let {
    menu,
    left,
    top,
    onClose,
  }: {
    /** A row's or a column's menu (spec 013). */
    menu: TableMenu;
    left: number;
    top: number;
    onClose: () => void;
  } = $props();

  /** Room for a tick, where any item can have one. */
  const ticks = $derived(menu.items.some((item) => item.checked !== undefined));

  // The cell being typed into keeps the keyboard while the menu is open, so
  // a key pressed is meant for the cell: the menu gets out of the way.
  function closeOnKey(_node: HTMLElement) {
    const onKey = (event: KeyboardEvent) => {
      if (!["Shift", "Meta", "Control", "Alt"].includes(event.key)) onClose();
    };
    document.addEventListener("keydown", onKey, true);
    return { destroy: () => document.removeEventListener("keydown", onKey, true) };
  }
</script>

<!-- Its items don't take focus when pressed: the cell keeps the keyboard,
     and is typed into again once the row or column is there. -->
<div
  class="menu"
  role="menu"
  tabindex="-1"
  aria-label={menu.label}
  style:left="{left}px"
  style:top="{top}px"
  use:dismissable={onClose}
  use:closeOnKey
  onmousedown={(event) => event.preventDefault()}
>
  {#each menu.items as item (item.label)}
    {#if item.rule}<hr />{/if}
    <button
      role={item.checked === undefined ? "menuitem" : "menuitemcheckbox"}
      aria-checked={item.checked}
      disabled={item.disabled}
      tabindex="-1"
      onclick={() => {
        onClose();
        item.run();
      }}
    >
      {#if ticks}<span class="tick" aria-hidden="true">{item.checked ? "✓" : ""}</span>{/if}
      {item.label}
    </button>
  {/each}
</div>

<style>
  .menu {
    position: absolute;
    z-index: 14;
    min-width: 190px;
    padding: 5px;
    display: flex;
    flex-direction: column;
    background: var(--bg-raised);
    border: 1px solid var(--border-strong);
    border-radius: 10px;
    box-shadow: var(--shadow-popover);
    font-size: 13px;
    transform-origin: top left;
    animation: pop 140ms var(--ease-out);
  }
  @keyframes pop {
    from {
      opacity: 0;
      transform: scale(0.97) translateY(-3px);
    }
  }
  button {
    height: 26px;
    display: flex;
    align-items: center;
    padding: 0 12px 0 8px;
    border-radius: 6px;
    text-align: left;
    white-space: nowrap;
  }
  button:hover:not(:disabled) {
    background: var(--accent-fill);
    color: var(--on-accent);
  }
  button:disabled {
    color: var(--text-4);
  }
  .tick {
    width: 16px;
    margin-left: -2px;
    flex: none;
    font-size: 12px;
    text-align: center;
  }
  hr {
    margin: 4px 6px;
    border: 0;
    border-top: 1px solid var(--border);
  }
</style>
