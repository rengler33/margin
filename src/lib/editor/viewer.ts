/**
 * A diagram, closer (spec 010): the drawing by itself over the whole window,
 * at whatever size it is asked for.
 *
 * It is plain DOM, like the widgets, because it is opened from one. It knows
 * nothing of mermaid: it is given a drawing and shows it. The styles are
 * under "Diagrams" in editor.css.
 *
 * The drawing is in a box that scrolls, and zooming changes the drawing's
 * size, not a transform on it. So moving about is the system's own
 * scrolling, with its momentum and its bounce, and the text stays sharp.
 */

export interface Size {
  width: number;
  height: number;
}

/** The sizes the buttons and keys step through. */
const STEPS = [0.1, 0.25, 0.5, 0.75, 1, 1.5, 2, 3, 4, 6, 8];
/** Room left around a drawing that fits. */
const MARGIN = 32;
/** A small drawing opens larger, but not as large as would fill the window. */
const MOST_AT_FIRST = 2;
/** How far an arrow key moves the drawing. */
const NUDGE = 80;

/** The scale at which `content` just fits in `room`. */
export function fitScale(content: Size, room: Size): number {
  if (!(content.width > 0 && content.height > 0 && room.width > 0 && room.height > 0)) return 1;
  return Math.min(room.width / content.width, room.height / content.height);
}

/** The next size up or down from `scale`: one of the usual ones, or `also`. */
export function nextScale(scale: number, direction: 1 | -1, range: { min: number; max: number }, also: number): number {
  const stops = [...STEPS, also, range.min, range.max]
    .filter((stop) => stop >= range.min && stop <= range.max)
    .sort((a, b) => a - b);
  // Within half a percent is the same size, as far as anyone can tell.
  const next =
    direction > 0
      ? stops.find((stop) => stop > scale * 1.005)
      : [...stops].reverse().find((stop) => stop < scale * 0.995);
  return next ?? (direction > 0 ? range.max : range.min);
}

/** How large a drawing says it is. */
export function naturalSize(svg: SVGSVGElement): Size {
  const box = (svg.getAttribute("viewBox") ?? "").trim().split(/[\s,]+/).map(Number);
  const [, , boxWidth, boxHeight] = box.length === 4 && box.every(Number.isFinite) ? box : [0, 0, 0, 0];
  // Mermaid says a drawing's width as the most it may be given.
  const width = parseFloat(svg.style.maxWidth) || parseFloat(svg.style.width) || boxWidth;
  if (width > 0 && boxWidth > 0 && boxHeight > 0) return { width, height: (width * boxHeight) / boxWidth };
  const drawn = svg.getBoundingClientRect();
  return drawn.width > 0 && drawn.height > 0 ? { width: drawn.width, height: drawn.height } : { width: 300, height: 150 };
}

/** Take the addresses off a drawing's links: following one would take the
 * window away from the app. */
export function defuse(drawing: Element) {
  for (const link of drawing.querySelectorAll("a")) {
    link.removeAttribute("href");
    link.removeAttributeNS("http://www.w3.org/1999/xlink", "href");
  }
}

const ICONS = {
  minus: "M5 10h10",
  plus: "M10 5v10M5 10h10",
  // Two arrows to opposite corners.
  enlarge: "M11.5 3.5h5v5M16.5 3.5l-5.5 5.5M8.5 16.5h-5v-5M3.5 16.5l5.5-5.5",
};

/** A line icon on the 20 px grid the rest are drawn on (Icon.svelte). */
export function lineIcon(name: keyof typeof ICONS, size = 16): SVGSVGElement {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  for (const [attribute, value] of Object.entries({
    viewBox: "0 0 20 20",
    width: size,
    height: size,
    fill: "none",
    stroke: "currentColor",
    "stroke-width": 1.5,
    "stroke-linecap": "round",
    "stroke-linejoin": "round",
    "aria-hidden": "true",
  })) {
    svg.setAttribute(attribute, String(value));
  }
  const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
  path.setAttribute("d", ICONS[name]);
  svg.appendChild(path);
  return svg;
}

/** WebKit's own event for a pinch on a trackpad. Other engines send a wheel
 * with Control held. */
type Pinch = Event & { scale: number; clientX: number; clientY: number };

export interface Viewer {
  /** Put another drawing in place of the one shown, at the same size. */
  show(svg: string): void;
  close(): void;
  readonly open: boolean;
}

let current: DiagramViewer | null = null;

/** Show a drawing over the window. One at a time: another takes its place. */
export function openViewer(svg: string, onClose?: () => void): Viewer {
  current?.close();
  current = new DiagramViewer(svg, onClose);
  return current;
}

class DiagramViewer implements Viewer {
  open = true;
  private readonly root = document.createElement("div");
  private readonly stage = document.createElement("div");
  private readonly picture = document.createElement("div");
  private readonly size = document.createElement("button");
  private readonly smaller = document.createElement("button");
  private readonly larger = document.createElement("button");
  private readonly done = document.createElement("button");
  /** What had the keyboard, to give it back. */
  private readonly before = document.activeElement;
  private natural: Size = { width: 300, height: 150 };
  private scale = 1;
  /** The size it opens at, and returns to: all of it in view. */
  private whole = 1;
  private range = { min: 0.1, max: 8 };
  private readonly resized = () => this.fitAgain();

  constructor(
    svg: string,
    private readonly onClose?: () => void,
  ) {
    const { root, stage, picture, size, smaller, larger, done } = this;
    root.className = "md-diagram-viewer";
    root.setAttribute("role", "dialog");
    root.setAttribute("aria-modal", "true");
    root.setAttribute("aria-label", "Diagram");

    // A bar where the window's is, with its controls where the window's are.
    const bar = document.createElement("div");
    bar.className = "md-diagram-viewer-bar";
    bar.setAttribute("data-tauri-drag-region", "");
    const zoom = document.createElement("div");
    zoom.className = "glass md-diagram-viewer-zoom";
    const button = (element: HTMLButtonElement, label: string, run: () => void) => {
      element.type = "button";
      element.title = label;
      element.setAttribute("aria-label", label);
      element.addEventListener("click", run);
      return element;
    };
    button(smaller, "Zoom out", () => this.step(-1)).className = "icon-button";
    smaller.appendChild(lineIcon("minus"));
    button(size, "", () => this.toggle()).className = "md-diagram-viewer-size";
    button(larger, "Zoom in", () => this.step(1)).className = "icon-button";
    larger.appendChild(lineIcon("plus"));
    zoom.append(smaller, size, larger);
    done.type = "button";
    done.className = "md-diagram-viewer-done";
    done.textContent = "Done";
    done.addEventListener("click", () => this.close());
    bar.append(document.createElement("span"), zoom, done);

    stage.className = "md-diagram-viewer-stage";
    stage.tabIndex = 0;
    stage.setAttribute("aria-label", "Diagram. Scroll to move, pinch to zoom.");
    const sheet = document.createElement("div");
    sheet.className = "md-diagram-viewer-sheet";
    // Set as a diagram on the page is: see `.cm-md-mermaid` in editor.css.
    picture.className = "cm-md-mermaid cm-md-mermaid-picture";
    sheet.appendChild(picture);
    stage.appendChild(sheet);
    root.append(bar, stage);

    root.addEventListener("keydown", (event) => this.key(event));
    stage.addEventListener("wheel", (event) => this.wheel(event), { passive: false });
    stage.addEventListener("dblclick", (event) => this.toggle({ x: event.clientX, y: event.clientY }));
    stage.addEventListener("pointerdown", (event) => this.drag(event));
    let pinchedFrom = 1;
    root.addEventListener("gesturestart", (event) => {
      event.preventDefault();
      pinchedFrom = this.scale;
    });
    root.addEventListener("gesturechange", (event) => {
      event.preventDefault();
      const pinch = event as Pinch;
      if (pinch.scale > 0) this.zoomTo(pinchedFrom * pinch.scale, { x: pinch.clientX, y: pinch.clientY });
    });
    root.addEventListener("gestureend", (event) => event.preventDefault());
    window.addEventListener("resize", this.resized);

    // Inside what a theme colours (theme.ts), so that it is coloured too.
    (document.getElementById("app") ?? document.body).appendChild(root);
    picture.innerHTML = svg;
    this.took();
    this.measure();
    this.zoomTo(this.whole);
    stage.focus({ preventScroll: true });
  }

  show(svg: string) {
    if (!this.open) return;
    const wasWhole = this.isWhole;
    this.picture.innerHTML = svg;
    this.took();
    this.measure();
    // A drawing of another size, if it was all in view, is all in view.
    this.zoomTo(wasWhole ? this.whole : this.scale);
  }

  close() {
    if (!this.open) return;
    this.open = false;
    if (current === this) current = null;
    window.removeEventListener("resize", this.resized);
    this.root.remove();
    if (this.before instanceof HTMLElement && this.before.isConnected) this.before.focus({ preventScroll: true });
    this.onClose?.();
  }

  private get svg() {
    return this.picture.querySelector<SVGSVGElement>(":scope > svg");
  }

  /** A drawing was put in: what it is, before it is given a size. */
  private took() {
    defuse(this.picture);
    const { svg } = this;
    if (!svg) return;
    this.natural = naturalSize(svg);
    svg.style.maxWidth = "none";
    // A drawing is one thing to a screen reader here, as an image is.
    svg.setAttribute("role", "img");
  }

  /** What sizes there are, in the room there is now. */
  private measure() {
    const room = { width: this.stage.clientWidth - 2 * MARGIN, height: this.stage.clientHeight - 2 * MARGIN };
    const fit = fitScale(this.natural, room);
    this.whole = Math.min(fit, MOST_AT_FIRST);
    // All of it can always be seen, however large it is, and it can always
    // be made eight times its size, however small.
    this.range = { min: Math.min(this.whole, 0.25), max: Math.max(8, this.whole) };
  }

  private get isWhole() {
    return Math.abs(this.scale - this.whole) <= this.whole * 0.005;
  }

  private fitAgain() {
    const wasWhole = this.isWhole;
    this.measure();
    this.zoomTo(wasWhole ? this.whole : this.scale);
  }

  /**
   * Draw at `scale`, keeping what is at `about` (a point in the window)
   * where it is: under the pointer, or in the middle of the view.
   */
  private zoomTo(scale: number, about?: { x: number; y: number }) {
    const { svg, stage } = this;
    this.scale = Math.min(this.range.max, Math.max(this.range.min, scale));
    if (svg) {
      const view = stage.getBoundingClientRect();
      const at = about ?? { x: view.left + view.width / 2, y: view.top + view.height / 2 };
      const was = svg.getBoundingClientRect();
      const across = was.width ? (at.x - was.left) / was.width : 0.5;
      const down = was.height ? (at.y - was.top) / was.height : 0.5;
      svg.style.width = `${this.natural.width * this.scale}px`;
      svg.style.height = `${this.natural.height * this.scale}px`;
      // Where that point of the drawing has gone, and back by as much.
      const now = svg.getBoundingClientRect();
      stage.scrollLeft += now.left + across * now.width - at.x;
      stage.scrollTop += now.top + down * now.height - at.y;
    }
    this.report();
  }

  /** What the controls say about the size it is. */
  private report() {
    const { size, smaller, larger, scale, range } = this;
    size.textContent = `${Math.round(scale * 100)}%`;
    const label = this.isWhole ? (this.whole < 1 ? "Actual size" : "Zoom in") : "Zoom to fit";
    size.title = label;
    size.setAttribute("aria-label", `${size.textContent}. ${label}`);
    smaller.disabled = scale <= range.min * 1.005;
    larger.disabled = scale >= range.max * 0.995;
  }

  private step(direction: 1 | -1) {
    this.zoomTo(nextScale(this.scale, direction, this.range, this.whole));
  }

  /** Between all of it in view and a closer look. */
  private toggle(about?: { x: number; y: number }) {
    const closer = this.whole < 1 ? 1 : this.whole * 2;
    this.zoomTo(this.isWhole ? closer : this.whole, about);
  }

  private key(event: KeyboardEvent) {
    const run: Record<string, (() => void) | undefined> = {
      Escape: () => this.close(),
      "+": () => this.step(1),
      "=": () => this.step(1),
      "-": () => this.step(-1),
      _: () => this.step(-1),
      "0": () => this.zoomTo(this.whole),
      "1": () => this.zoomTo(1),
      // Not left to the box: whether a box that has the keyboard scrolls
      // with the arrow keys is up to the engine, and headless WebKit doesn't.
      ArrowLeft: () => this.stage.scrollBy(-NUDGE, 0),
      ArrowRight: () => this.stage.scrollBy(NUDGE, 0),
      ArrowUp: () => this.stage.scrollBy(0, -NUDGE),
      ArrowDown: () => this.stage.scrollBy(0, NUDGE),
      Tab: () => this.tab(event.shiftKey),
    };
    const action = run[event.key];
    // Option and Control make other characters of these keys.
    if (!action || event.altKey || event.ctrlKey || event.isComposing) return;
    // Not the window's as well: its Escape leaves a review.
    event.preventDefault();
    event.stopPropagation();
    action();
  }

  /** Tab stays among the viewer's own controls: what is under it can't be seen. */
  private tab(back: boolean) {
    const all: HTMLElement[] = [this.stage, this.smaller, this.size, this.larger, this.done];
    const stops = all.filter(
      (stop) => !(stop instanceof HTMLButtonElement && stop.disabled),
    );
    const at = stops.indexOf(document.activeElement as HTMLElement);
    stops[(at + (back ? -1 : 1) + stops.length) % stops.length].focus();
  }

  private wheel(event: WheelEvent) {
    // Two fingers scroll, which the box does by itself. A pinch arrives
    // here with Control held (not in WebKit: see `gesturechange`), and ⌘
    // with the wheel is how a mouse zooms.
    if (!event.ctrlKey && !event.metaKey) return;
    event.preventDefault();
    // A notch of a mouse's wheel is a hundred of these; a pinch, a few.
    const amount = Math.max(-30, Math.min(30, event.deltaY));
    this.zoomTo(this.scale * Math.exp(-amount * 0.01), { x: event.clientX, y: event.clientY });
  }

  /** Dragging moves the drawing, for a mouse, which has no other way that
   * goes sideways. */
  private drag(event: PointerEvent) {
    const { stage } = this;
    if (event.button !== 0 || event.pointerType === "touch") return;
    // Not on the scroll bars, which are the box's own.
    const box = stage.getBoundingClientRect();
    if (event.clientX - box.left > stage.clientWidth || event.clientY - box.top > stage.clientHeight) return;
    const from = { x: event.clientX, y: event.clientY, left: stage.scrollLeft, top: stage.scrollTop };
    const move = (moved: PointerEvent) => {
      stage.classList.add("md-diagram-viewer-dragging");
      stage.scrollLeft = from.left - (moved.clientX - from.x);
      stage.scrollTop = from.top - (moved.clientY - from.y);
    };
    const stop = () => {
      stage.classList.remove("md-diagram-viewer-dragging");
      stage.removeEventListener("pointermove", move);
      stage.removeEventListener("pointerup", stop);
      stage.removeEventListener("pointercancel", stop);
    };
    stage.setPointerCapture?.(event.pointerId);
    stage.addEventListener("pointermove", move);
    stage.addEventListener("pointerup", stop);
    stage.addEventListener("pointercancel", stop);
  }
}
