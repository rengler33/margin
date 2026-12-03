/** Close a popover when the user clicks elsewhere or presses Escape. */
export function dismissable(node: HTMLElement, onDismiss: () => void) {
  const onPointer = (event: PointerEvent) => {
    if (!node.contains(event.target as Node)) onDismiss();
  };
  const onKey = (event: KeyboardEvent) => {
    if (event.key === "Escape") {
      event.stopPropagation();
      onDismiss();
    }
  };
  // Deferred so the click that opened the popover doesn't close it.
  const timer = setTimeout(() => {
    document.addEventListener("pointerdown", onPointer, true);
    document.addEventListener("keydown", onKey, true);
  });
  return {
    destroy() {
      clearTimeout(timer);
      document.removeEventListener("pointerdown", onPointer, true);
      document.removeEventListener("keydown", onKey, true);
    },
  };
}
