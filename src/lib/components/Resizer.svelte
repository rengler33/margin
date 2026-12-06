<script lang="ts">
  // The draggable edge of a side panel. It sits on the panel's inner edge
  // and is otherwise invisible, as a split view's divider is on macOS.

  let {
    edge,
    label,
    width,
    min,
    max,
    onResize,
    onCommit,
    onReset,
  }: {
    /** Which edge of the panel this is: the one facing the document. */
    edge: "left" | "right";
    label: string;
    width: number;
    /** How narrow and how wide the panel can be made now. */
    min: number;
    max: number;
    /** The width being asked for; the owner applies its own limits. */
    onResize: (width: number) => void;
    /** The drag is over: the width is settled. */
    onCommit: () => void;
    /** Double-clicked: back to the standard width. */
    onReset: () => void;
  } = $props();

  let dragging = $state(false);
  let from = { x: 0, width: 0 };
  // Dragging away from the panel's own side makes it wider.
  const direction = $derived(edge === "right" ? 1 : -1);
  // The cursor says which way the edge can go, as a split view's does: both
  // ways, or only one way once the panel is as narrow or as wide as it gets.
  const cursor = $derived.by(() => {
    const wider = width < max - 0.5;
    const narrower = width > min + 0.5;
    if (wider && narrower) return "col-resize";
    if (!wider && !narrower) return "default";
    return (wider ? direction : -direction) > 0 ? "e-resize" : "w-resize";
  });

  function down(event: PointerEvent) {
    if (event.button !== 0) return;
    event.preventDefault();
    // Keeps the drag going if the pointer leaves the window. Not every
    // pointer can be captured, and the drag works without it.
    try {
      (event.currentTarget as HTMLElement).setPointerCapture(event.pointerId);
    } catch {
      // Carry on uncaptured.
    }
    from = { x: event.clientX, width };
    dragging = true;
  }
  function move(event: PointerEvent) {
    if (dragging) onResize(from.width + direction * (event.clientX - from.x));
  }
  function up() {
    if (!dragging) return;
    dragging = false;
    onCommit();
  }
  function key(event: KeyboardEvent) {
    const step = event.key === "ArrowRight" ? 16 : event.key === "ArrowLeft" ? -16 : 0;
    if (!step) return;
    event.preventDefault();
    onResize(width + direction * step);
    onCommit();
  }
</script>

<svelte:document
  onpointermove={dragging ? move : undefined}
  onpointerup={dragging ? up : undefined}
  onpointercancel={dragging ? up : undefined}
/>

<!-- While dragging, a cover over the window keeps the cursor one shape
     wherever the pointer goes, and keeps what it passes over from reacting:
     no hover, no I-beam over the text. -->
{#if dragging}
  <div class="cover" style:cursor={cursor}></div>
{/if}

<!-- svelte-ignore a11y_no_noninteractive_tabindex, a11y_no_noninteractive_element_interactions -->
<div
  class="resizer {edge}"
  style:cursor={cursor}
  class:dragging
  role="separator"
  aria-orientation="vertical"
  aria-label={label}
  aria-valuenow={Math.round(width)}
  aria-valuemin={Math.round(min)}
  aria-valuemax={Math.round(max)}
  tabindex="0"
  onpointerdown={down}
  ondblclick={onReset}
  onkeydown={key}
></div>

<style>
  .resizer {
    position: absolute;
    top: 0;
    bottom: 0;
    z-index: 15;
    /* A wider target than the hairline it stands on. */
    width: 9px;
    touch-action: none;
  }
  .cover {
    position: fixed;
    inset: 0;
    z-index: 1000;
  }
  .resizer.right {
    right: -5px;
  }
  .resizer.left {
    left: -5px;
  }
  .resizer::after {
    content: "";
    position: absolute;
    top: 0;
    bottom: 0;
    left: 3px;
    width: 3px;
    background: var(--accent);
    opacity: 0;
    transition: opacity 120ms;
  }
  /* Shown once the pointer has settled on it, not as it passes over. */
  .resizer:hover::after {
    opacity: 0.5;
    transition-delay: 240ms;
  }
  .resizer.dragging::after,
  .resizer:focus-visible::after {
    opacity: 1;
    transition-delay: 0s;
  }
  .resizer:focus-visible {
    outline: none;
  }
</style>
