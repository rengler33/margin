/**
 * Code that scrolls sideways instead of wrapping (spec 011).
 *
 * Every line of the document wraps: that is one setting for the whole of a
 * CodeMirror editor. With code wrapping off, each line of a code block is
 * put in a box of its own, inside the line, that doesn't wrap and can be
 * scrolled. This file keeps the boxes of a block scrolled alike, so the
 * block moves as one thing. With wrapping on there are no boxes, and
 * nothing here does anything.
 *
 * The boxes are decorations. The document is never changed.
 */

import {
  EditorSelection,
  Facet,
  MapMode,
  Prec,
  type EditorState,
  type Extension,
  type Range,
  type SelectionRange,
} from "@codemirror/state";
import {
  Decoration,
  EditorView,
  ViewPlugin,
  type DecorationSet,
  type KeyBinding,
  type ViewUpdate,
} from "@codemirror/view";
import { deleteToLineEnd, deleteToLineStart } from "@codemirror/commands";
import { syntaxTree } from "@codemirror/language";

import { modeFacet } from "./preview";

/** Long lines of code wrap. Off, their block scrolls sideways instead. */
export const codeWrap = Facet.define<boolean, boolean>({
  combine: (values) => values[0] ?? true,
});

/**
 * Called when a block has been scrolled sideways. Anything drawn over the
 * text by where the text is, as vim's cursor is, has to be drawn again:
 * CodeMirror doesn't know the text moved.
 */
export const codeScrolled = Facet.define<(view: EditorView) => void>();

/** The class of a line's box. Styled under "Code that scrolls" in editor.css. */
const BOX = "cm-md-code-x";

/**
 * The width of the blank each box ends with (`::after` in editor.css; the
 * two match). A box can only be scrolled as far as what is in it, and a
 * short line has to go as far as the longest in its block. With the blank,
 * every line can go further than any is long.
 */
const BLANK = 100_000;

/** Kept clear after the end of the longest line, for the caret. */
const CARET = 2;

/** How near the edge of its block the caret may get before the block
 * scrolls to keep it in view. */
const MARGIN = 32;

/** How long the bar that shows how far a block is scrolled stays. */
const LINGER = 900;

const scrolls = (state: EditorState) => !state.facet(codeWrap) && state.facet(modeFacet) !== "source";

/** A code block: fenced, indented, or the frontmatter. */
interface Block {
  /** From the start of its first line to the end of its last, fences
   * included. */
  from: number;
  to: number;
  /** Where each line of its code starts. The fences aren't code. */
  lines: number[];
}

/** The code blocks that touch `from`–`to`. Only their lines in that stretch
 * are listed: a block can be thousands of lines long. */
function blocksIn(state: EditorState, from: number, to: number): Block[] {
  const doc = state.doc;
  const low = doc.lineAt(from).number;
  const high = doc.lineAt(to).number;
  const out: Block[] = [];
  syntaxTree(state).iterate({
    from,
    to,
    enter(node) {
      const lines: number[] = [];
      // `end` may be the start of the line after: a piece of code that
      // isn't its block's last takes in its line break.
      const add = (start: number, end: number) => {
        const first = Math.max(low, doc.lineAt(start).number);
        const last = Math.min(high, doc.lineAt(Math.max(start, end - 1)).number);
        for (let n = first; n <= last; n++) lines.push(doc.line(n).from);
      };
      if (node.name === "Frontmatter") {
        const fences = node.node.getChildren("DashLine");
        if (fences.length < 2) return false;
        const open = doc.lineAt(fences[0].from);
        const close = doc.lineAt(fences[fences.length - 1].from);
        if (close.number > open.number + 1) add(open.to + 1, close.from);
      } else if (node.name === "FencedCode" || node.name === "CodeBlock") {
        for (const piece of node.node.getChildren("CodeText")) add(piece.from, piece.to);
      } else {
        return;
      }
      out.push({ from: doc.lineAt(node.from).from, to: doc.lineAt(node.to).to, lines });
      return false;
    },
  });
  return out;
}

/** Whether `pos` is on a line of code that scrolls instead of wrapping. */
function onScrollingLine(state: EditorState, pos: number): boolean {
  if (!scrolls(state)) return false;
  const line = state.doc.lineAt(pos);
  return blocksIn(state, line.from, line.to).some((block) => block.lines.includes(line.from));
}

const box = Decoration.mark({ class: BOX, inclusive: true });

function boxes(view: EditorView): DecorationSet {
  if (!scrolls(view.state)) return Decoration.none;
  const doc = view.state.doc;
  const out: Range<Decoration>[] = [];
  // Everything drawn, and not only what is in sight: a diagram's source is
  // out of sight while the diagram stands in its place, and is code when
  // the cursor brings it back.
  const { from, to } = view.viewport;
  for (const block of blocksIn(view.state, from, to)) {
    for (const start of block.lines) {
      const line = doc.lineAt(start);
      // An empty line has nothing to scroll, and a mark can't be empty.
      if (line.length) out.push(box.range(line.from, line.to));
    }
  }
  return Decoration.set(out, true);
}

/** A block on screen, with the boxes of those of its lines that are drawn. */
interface Shown {
  block: Block;
  boxes: HTMLElement[];
}

/** A block to scroll to `x`. `show` if that is news to the reader. */
interface Move {
  shown: Shown;
  x: number;
  show: boolean;
}

/** What a box was last scrolled to: what was asked for, and what the
 * browser made of it, which may be rounded. */
interface Put {
  asked: number;
  got: number;
}

class CodeScroll {
  decorations: DecorationSet;
  /** How far each scrolled block is scrolled, by where the block starts. */
  private offsets = new Map<number, number>();
  private put = new WeakMap<HTMLElement, Put>();
  /** Boxes the browser has scrolled by itself: to follow a selection being
   * dragged, or the caret as text is typed. */
  private own = new Set<HTMLElement>();
  /** The blocks on screen, until the next update draws them again. */
  private shown: Shown[] | null = null;
  /** The cursor has moved, and is to be brought into view. */
  private follow = false;
  /** Somewhere else to bring into view. */
  private target: number | null = null;
  private bar: HTMLElement | null = null;
  private fade: ReturnType<typeof setTimeout> | undefined;
  private readonly settle = { read: () => this.plan(), write: (moves: Move[]) => this.apply(moves) };

  constructor(private readonly view: EditorView) {
    this.decorations = boxes(view);
    const scroller = view.scrollDOM;
    scroller.addEventListener("wheel", this.onWheel, { passive: true });
    // A box's scroll event doesn't bubble.
    scroller.addEventListener("scroll", this.onScroll, { passive: true, capture: true });
  }

  update(update: ViewUpdate) {
    const { state, startState, view } = update;
    const now = scrolls(state);
    if (
      update.docChanged ||
      update.viewportChanged ||
      now !== scrolls(startState) ||
      syntaxTree(startState) !== syntaxTree(state)
    ) {
      this.decorations = boxes(view);
    }
    this.shown = null;

    // Wrapped, a block isn't scrolled. Raw has nothing to scroll, but the
    // blocks are where they were left on coming back from it.
    if (state.facet(codeWrap)) this.offsets.clear();
    if (update.docChanged && this.offsets.size) {
      const moved = new Map<number, number>();
      for (const [from, x] of this.offsets) {
        const at = update.changes.mapPos(from, 1, MapMode.TrackDel);
        if (at !== null) moved.set(state.doc.lineAt(at).from, x);
      }
      this.offsets = moved;
    }
    if (!now) {
      this.hideBar(true);
      return;
    }

    // A click is on text that is in view already, and a block that moved
    // under the pointer would be a surprise.
    if (
      update.transactions.some(
        (tr) => (tr.selection || tr.scrollIntoView) && !tr.isUserEvent("select.pointer"),
      )
    ) {
      this.follow = true;
    }
    // Lines are drawn again as the document changes, and a line just drawn
    // isn't scrolled.
    if (this.offsets.size || this.follow) view.requestMeasure(this.settle);
  }

  destroy() {
    const scroller = this.view.scrollDOM;
    scroller.removeEventListener("wheel", this.onWheel);
    scroller.removeEventListener("scroll", this.onScroll, { capture: true });
    clearTimeout(this.fade);
    this.bar?.remove();
  }

  /** Bring `pos` into view, if it is in a block scrolled away from it. */
  reveal(pos: number) {
    if (!scrolls(this.view.state)) return;
    this.target = pos;
    this.view.requestMeasure(this.settle);
  }

  // ── What is on screen ─────────────────────────────────────────────────────

  private blocks(): Shown[] {
    if (this.shown) return this.shown;
    const view = this.view;
    const { from, to } = view.viewport;
    const shown: Shown[] = blocksIn(view.state, from, to).map((block) => ({ block, boxes: [] }));
    let at = 0;
    for (const element of view.contentDOM.querySelectorAll<HTMLElement>(`.cm-md-code > .${BOX}`)) {
      const pos = view.posAtDOM(element);
      // Both are in the order of the document.
      while (at < shown.length && shown[at].block.to < pos) at++;
      if (at < shown.length && shown[at].block.from <= pos) shown[at].boxes.push(element);
    }
    return (this.shown = shown.filter((block) => block.boxes.length));
  }

  /** How wide the widest line drawn is. */
  private widest(shown: Shown): number {
    let width = 0;
    for (const element of shown.boxes) width = Math.max(width, element.scrollWidth - BLANK);
    return width;
  }

  /**
   * `x`, kept to where the block can be scrolled: from its start, to where
   * its longest line ends. Never back from where it is, though (`old`).
   * Only the lines on screen are measured, and a block scrolled to the end
   * of a long line doesn't jump when that line is scrolled off the top.
   */
  private within(shown: Shown, x: number, old: number): number {
    const most = Math.max(0, this.widest(shown) + CARET - shown.boxes[0].clientWidth);
    return Math.max(0, Math.min(x, Math.max(most, old)));
  }

  /** Where to scroll a block, now at `x`, so that `pos` is in view. */
  private toShow(pos: number, x: number): number {
    const view = this.view;
    const { node } = view.domAtPos(pos);
    const element = (node instanceof Element ? node : node.parentElement)?.closest<HTMLElement>(`.${BOX}`);
    const caret = view.coordsAtPos(pos);
    if (!element || !caret) return x;
    const frame = element.getBoundingClientRect();
    // How far along the line's text `pos` is, however the line is scrolled.
    const along = caret.left - frame.left + element.scrollLeft;
    const room = Math.min(MARGIN, frame.width / 4);
    if (along - x < room) return Math.max(0, along - room);
    if (along - x > frame.width - room) return along - frame.width + room;
    return x;
  }

  // ── Scrolling ─────────────────────────────────────────────────────────────

  /** Whether the browser has scrolled a box since it was last put. */
  private moved(element: HTMLElement): boolean {
    const now = element.scrollLeft;
    if (now === (this.put.get(element)?.got ?? 0)) return false;
    // Back at 0 with nothing to say it was scrolled there, a box has been
    // taken out of the page and put back, which forgets where it was.
    return now !== 0 || this.own.has(element);
  }

  /** What has to move for every block to be where it should. */
  private plan(): Move[] {
    const view = this.view;
    const follow = this.follow ? view.state.selection.main.head : null;
    const places = [follow, this.target].filter((pos): pos is number => pos !== null);
    this.follow = false;
    this.target = null;
    if (!scrolls(view.state)) return [];

    const moves: Move[] = [];
    for (const shown of this.blocks()) {
      const { block } = shown;
      const old = this.offsets.get(block.from) ?? 0;
      let x = old;
      const own = shown.boxes.find((element) => this.moved(element));
      if (own) x = own.scrollLeft;
      for (const pos of places) {
        if (pos >= block.from && pos <= block.to) x = this.toShow(pos, x);
      }
      if (x !== old) x = this.within(shown, x, old);
      const inPlace = shown.boxes.every((element) => {
        const put = this.put.get(element);
        return put ? put.asked === x && element.scrollLeft === put.got : x === 0 && element.scrollLeft === 0;
      });
      if (x !== old || !inPlace) moves.push({ shown, x, show: x !== old });
    }
    this.own.clear();
    return moves;
  }

  private apply(moves: Move[]) {
    if (!moves.length) return;
    for (const { shown, x, show } of moves) {
      for (const element of shown.boxes) {
        if (!element.isConnected) continue;
        element.scrollLeft = x;
        this.put.set(element, { asked: x, got: element.scrollLeft });
      }
      if (x) this.offsets.set(shown.block.from, x);
      else this.offsets.delete(shown.block.from);
      if (show) this.showBar(shown, x);
    }
    for (const scrolled of this.view.state.facet(codeScrolled)) scrolled(this.view);
  }

  private onWheel = (event: WheelEvent) => {
    const view = this.view;
    if (!scrolls(view.state) || event.ctrlKey || event.metaKey) return;
    // Shift turns a mouse's wheel sideways. macOS has done that already.
    const turned = event.shiftKey && !event.deltaX;
    const across = turned ? event.deltaY : event.deltaX;
    const down = turned ? 0 : event.deltaY;
    if (!across || Math.abs(across) <= Math.abs(down)) return;
    const line = (event.target as Element | null)?.closest?.(".cm-line.cm-md-code");
    if (!line || !view.contentDOM.contains(line)) return;
    const pos = view.posAtDOM(line);
    const shown = this.blocks().find(({ block }) => block.from <= pos && pos <= block.to);
    if (!shown) return;
    const old = this.offsets.get(shown.block.from) ?? 0;
    // A wheel that counts in lines: about a word to the notch.
    const by = event.deltaMode === 1 ? across * 40 : across;
    const x = this.within(shown, old + by, old);
    if (x !== old) this.apply([{ shown, x, show: true }]);
  };

  private onScroll = (event: Event) => {
    const element = event.target;
    if (!(element instanceof HTMLElement) || !element.classList.contains(BOX)) return;
    if (element.scrollLeft === (this.put.get(element)?.got ?? 0)) return;
    this.own.add(element);
    this.view.requestMeasure(this.settle);
  };

  // ── The bar ───────────────────────────────────────────────────────────────
  // macOS shows a scroll bar while something scrolls and takes it away
  // after. The boxes have none of their own, one to a line as they are, so
  // a block is given one bar, the same way.

  private showBar(shown: Shown, x: number) {
    const scroller = this.view.scrollDOM;
    const first = shown.boxes[0];
    const last = shown.boxes[shown.boxes.length - 1];
    const width = first.clientWidth;
    // Scrolled past the end of the lines on screen, the block is as wide
    // as it has been scrolled.
    const all = Math.max(this.widest(shown) + CARET, x + width);
    if (all <= width) {
      this.hideBar(true);
      return;
    }
    if (!this.bar) {
      this.bar = document.createElement("div");
      this.bar.className = "cm-md-code-bar";
      this.bar.setAttribute("aria-hidden", "true");
    }
    const bar = this.bar;
    if (bar.parentElement !== scroller) scroller.appendChild(bar);
    const frame = scroller.getBoundingClientRect();
    const top = first.getBoundingClientRect();
    const foot = last.getBoundingClientRect();
    const length = Math.max(24, (width * width) / all);
    const left = top.left - frame.left + scroller.scrollLeft + ((width - length) * x) / (all - width);
    // In the block's bottom padding, where a hidden fence leaves room;
    // otherwise over the foot of its last line.
    const fenced = last.parentElement?.nextElementSibling?.classList.contains("cm-md-fence");
    const down = foot.bottom - frame.top + scroller.scrollTop + (fenced ? 3 : -5);
    bar.style.width = `${length}px`;
    bar.style.transform = `translate(${left}px, ${down}px)`;
    bar.classList.add("cm-md-code-bar-on");
    clearTimeout(this.fade);
    this.fade = setTimeout(() => this.hideBar(), LINGER);
  }

  private hideBar(now = false) {
    clearTimeout(this.fade);
    if (now) this.bar?.remove();
    else this.bar?.classList.remove("cm-md-code-bar-on");
  }
}

// The boxes go round everything else drawn on a line: a mark of lower
// precedence is the outer one.
const plugin = ViewPlugin.fromClass(CodeScroll, { decorations: (value) => value.decorations });

/** Draws code without wrapping it, where `codeWrap` says to. */
export const codeScroll: Extension = Prec.lowest(plugin);

/**
 * Bring `pos` into view in its code block, if the block is scrolled away
 * from it. CodeMirror's own scrolling moves the document, and knows
 * nothing of a block scrolled sideways inside it.
 */
export function revealInCode(view: EditorView, pos: number) {
  view.plugin(plugin)?.reveal(pos);
}

/**
 * Scroll the code in `copy`, a copy of an editor's elements, as it is
 * scrolled in `original`. A copy of an element isn't scrolled.
 */
export function copyCodeScroll(original: HTMLElement, copy: HTMLElement) {
  const from = original.querySelectorAll<HTMLElement>(`.${BOX}`);
  const to = copy.querySelectorAll<HTMLElement>(`.${BOX}`);
  from.forEach((element, index) => {
    if (element.scrollLeft && to[index]) to[index].scrollLeft = element.scrollLeft;
  });
}

// ── Keys ─────────────────────────────────────────────────────────────────────
// CodeMirror takes the end of a line to be where the line meets the edge of
// the window, since its lines wrap. A line of code that doesn't wrap goes on
// past the edge, and ⌘→ would stop part of the way along it.

/** The start or end of the line of code `range` is on. Home goes to where
 * the code starts, and then to the start of the line, as it does elsewhere. */
function boundary(state: EditorState, range: SelectionRange, forward: boolean): SelectionRange {
  const line = state.doc.lineAt(range.head);
  if (forward) return EditorSelection.cursor(line.to, -1);
  const indent = /^\s*/.exec(line.text)![0].length;
  const start = indent && range.head !== line.from + indent ? line.from + indent : line.from;
  return EditorSelection.cursor(start, 1);
}

const toBoundary =
  (forward: boolean, extend: boolean) =>
  (view: EditorView): boolean => {
    const { state } = view;
    const { ranges, mainIndex } = state.selection;
    if (!ranges.some((range) => onScrollingLine(state, range.head))) return false;
    const moved = ranges.map((range) => {
      const to = onScrollingLine(state, range.head)
        ? boundary(state, range, forward)
        : view.moveToLineBoundary(range, forward);
      return extend ? EditorSelection.range(range.anchor, to.head) : to;
    });
    view.dispatch({
      selection: EditorSelection.create(moved, mainIndex),
      scrollIntoView: true,
      userEvent: "select",
    });
    return true;
  };

const onCode = (run: (view: EditorView) => boolean) => (view: EditorView) =>
  onScrollingLine(view.state, view.state.selection.main.head) && run(view);

/**
 * The keys that go to, select to or delete to the start or end of a line,
 * for a line of code that scrolls. Anywhere else they do nothing, and the
 * usual ones run. They go ahead of the usual ones.
 */
export const codeLineKeys: readonly KeyBinding[] = [
  { mac: "Cmd-ArrowLeft", run: toBoundary(false, false), shift: toBoundary(false, true) },
  { mac: "Cmd-ArrowRight", run: toBoundary(true, false), shift: toBoundary(true, true) },
  { key: "Home", run: toBoundary(false, false), shift: toBoundary(false, true) },
  { key: "End", run: toBoundary(true, false), shift: toBoundary(true, true) },
  { mac: "Mod-Backspace", run: onCode(deleteToLineStart) },
  { mac: "Mod-Delete", run: onCode(deleteToLineEnd) },
];
