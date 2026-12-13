/** The small DOM pieces live preview puts in place of markdown syntax. */

import { EditorView, WidgetType } from "@codemirror/view";
import { renderInline } from "../markdown/inline";
import { cellText } from "../markdown/table";

export class BulletWidget extends WidgetType {
  constructor(readonly depth: number) {
    super();
  }
  eq(other: BulletWidget) {
    return other.depth === this.depth;
  }
  toDOM() {
    const span = document.createElement("span");
    span.className = "cm-md-marker cm-md-bullet";
    span.setAttribute("aria-hidden", "true");
    // Alternate the glyph by nesting level, like a rendered list would.
    span.textContent = ["•", "◦", "▪"][(this.depth - 1) % 3];
    return span;
  }
  ignoreEvent() {
    return false;
  }
}

export class NumberWidget extends WidgetType {
  constructor(readonly label: string) {
    super();
  }
  eq(other: NumberWidget) {
    return other.label === this.label;
  }
  toDOM() {
    const span = document.createElement("span");
    span.className = "cm-md-marker cm-md-number";
    span.textContent = this.label;
    return span;
  }
  ignoreEvent() {
    return false;
  }
}

export class CheckboxWidget extends WidgetType {
  /** `pos` is where the `[ ]` / `[x]` marker starts in the document. */
  constructor(
    readonly checked: boolean,
    readonly pos: number,
    readonly editable: boolean,
  ) {
    super();
  }
  eq(other: CheckboxWidget) {
    return (
      other.checked === this.checked && other.pos === this.pos && other.editable === this.editable
    );
  }
  toDOM(view: EditorView) {
    const wrap = document.createElement("span");
    wrap.className = "cm-md-marker cm-md-task";
    const box = document.createElement("input");
    box.type = "checkbox";
    box.checked = this.checked;
    box.disabled = !this.editable;
    box.setAttribute("aria-label", this.checked ? "Completed task" : "Task");
    box.addEventListener("mousedown", (event) => {
      // Toggle by editing the one character between the brackets; the
      // rebuilt widget then reflects the document.
      event.preventDefault();
      if (!this.editable) return;
      view.dispatch({
        changes: { from: this.pos + 1, to: this.pos + 2, insert: this.checked ? " " : "x" },
        userEvent: "input.toggle",
      });
    });
    wrap.appendChild(box);
    return wrap;
  }
  ignoreEvent() {
    return true;
  }
}

export class RuleWidget extends WidgetType {
  eq() {
    return true;
  }
  toDOM() {
    const span = document.createElement("span");
    span.className = "cm-md-hr";
    span.setAttribute("role", "separator");
    return span;
  }
  ignoreEvent() {
    return false;
  }
}

/** Shown in place of a code fence's opening line: just the language. */
export class FenceWidget extends WidgetType {
  constructor(readonly lang: string) {
    super();
  }
  eq(other: FenceWidget) {
    return other.lang === this.lang;
  }
  toDOM() {
    const span = document.createElement("span");
    span.className = "cm-md-fence-lang";
    span.textContent = this.lang;
    return span;
  }
  ignoreEvent() {
    return false;
  }
}

/** A footnote reference or the label opening its definition. */
export class FootnoteWidget extends WidgetType {
  constructor(
    readonly label: string,
    readonly definition: boolean,
  ) {
    super();
  }
  eq(other: FootnoteWidget) {
    return other.label === this.label && other.definition === this.definition;
  }
  toDOM() {
    const el = document.createElement(this.definition ? "span" : "sup");
    el.className = this.definition ? "cm-md-fn-def" : "cm-md-fn";
    el.textContent = this.definition ? `${this.label}.` : this.label;
    return el;
  }
  ignoreEvent() {
    return false;
  }
}

export class ImageWidget extends WidgetType {
  constructor(
    readonly src: string,
    readonly alt: string,
  ) {
    super();
  }
  eq(other: ImageWidget) {
    return other.src === this.src && other.alt === this.alt;
  }
  toDOM() {
    const img = document.createElement("img");
    img.className = "cm-md-img";
    img.alt = this.alt;
    img.loading = "lazy";
    img.draggable = false;
    // A missing or unreadable file shows as its description, not a broken icon.
    img.addEventListener("error", () => {
      const fallback = document.createElement("span");
      fallback.className = "cm-md-img-missing";
      fallback.textContent = this.alt || "Image not found";
      img.replaceWith(fallback);
    });
    img.src = this.src;
    return img;
  }
  ignoreEvent() {
    return false;
  }
}

export type Align = "left" | "center" | "right" | null;

/** How a diff view marks one table row: classes for the row, and for the
 * span wrapped round each cell's content. */
export interface RowStyle {
  row: string;
  cell: string;
  /** Classes the whole table takes when every row asks for the same ones. */
  table: string;
  /** Something to show on a row of its own above this one. `key` says when
   * two of them are the same thing. */
  above?: { key: string; dom: () => HTMLElement };
}

/** A stretch of a table's source, counted from where the source starts. */
export interface Span {
  from: number;
  to: number;
}

/** Something drawn on a stretch of a table's text, as a mark is on the text
 * of a line: a thread's highlight. */
export interface TableMark extends Span {
  class: string;
  attributes?: Record<string, string>;
}

export interface TableData {
  /** The table's source text, from the start of its first line; two tables
   * with equal source render alike. */
  source: string;
  align: Align[];
  /** Where each cell's text is in `source`. An empty cell is an empty stretch. */
  header: Span[];
  rows: Span[][];
  /** One per rendered row, header first; absent when nothing is marked. */
  styles?: Array<RowStyle | null>;
  /** In the order they are drawn, outermost last. */
  marks?: TableMark[];
  /** Its text is selected as a line's is, a letter at a time: in Read, where
   * the table is never swapped for its source to select that. */
  select: boolean;
  /** Its cells are typed into where they stand (spec 013): in Edit. */
  edit: boolean;
}

/** What a row's style changes about the table's structure, as opposed to
 * which classes its rows carry. */
const shapeKey = (data: TableData) =>
  data.styles?.map((s) => (s ? `${s.cell}/${s.above?.key ?? ""}` : "")).join("|") ?? "";
const classKey = (data: TableData) =>
  data.styles?.map((s) => (s ? `${s.row}/${s.table}` : "")).join("|") ?? "";
const marksKey = (data: TableData) =>
  data.marks?.map((m) => `${m.from}-${m.to} ${m.class} ${JSON.stringify(m.attributes ?? null)}`).join("|") ?? "";

const tableClass = (styles: Array<RowStyle | null>) => {
  const shared = styles[0]?.table;
  const marked = styles.some(Boolean) ? "cm-md-table cm-md-table-marked" : "cm-md-table";
  return shared && styles.every((s) => s?.table === shared) ? `${marked} ${shared}` : marked;
};

/** The table each rendered element was built from. */
const rendered = new WeakMap<HTMLElement, TableData>();

/** Where in its table's source each piece of a rendered table's text
 * starts. Every piece is shown as it is written, so a place in one is that
 * many characters further on in the source. */
const places = new WeakMap<Text, number>();

/** The cell of a table that is being typed into, and what it is typed in:
 * the cell's source, as text. One at most in a table. */
export interface OpenCell {
  row: number;
  column: number;
  element: HTMLElement;
}
const open = new WeakMap<HTMLElement, OpenCell>();

/** Where a cell's text is in its table's source. Row 0 is the header. */
export const cellSpan = (data: TableData, row: number, column: number): Span | undefined =>
  (row === 0 ? data.header : data.rows[row - 1])?.[column];

/** A run of a cell's text, with the marks that reach it drawn on it. */
function run(text: string, at: number, marks: readonly TableMark[]): Node {
  const end = at + text.length;
  const piece = (from: number, to: number) => {
    const node = document.createTextNode(text.slice(from - at, to - at));
    places.set(node, from);
    return node;
  };
  const over = marks.filter((m) => m.from < end && m.to > at);
  if (!over.length) return piece(at, end);
  const inside = over.flatMap((m) => [m.from, m.to]).filter((cut) => cut > at && cut < end);
  const cuts = [...new Set([at, ...inside, end])].sort((a, b) => a - b);
  const out = document.createDocumentFragment();
  for (let i = 0; i + 1 < cuts.length; i++) {
    let node: Node = piece(cuts[i], cuts[i + 1]);
    for (const mark of over) {
      if (mark.from > cuts[i] || mark.to < cuts[i + 1]) continue;
      const span = document.createElement("span");
      span.className = mark.class;
      for (const [name, value] of Object.entries(mark.attributes ?? {})) span.setAttribute(name, value);
      span.appendChild(node);
      node = span;
    }
    out.appendChild(node);
  }
  return out;
}

/**
 * Where in its source a place in a rendered table is: in a piece of its
 * text, that place. Anywhere else (between two cells, on a rule) the nearest
 * text on one side: the end of the text before it (`side` -1), which is
 * where a selection that runs to there ends, or the start of the text after
 * it (1), where one that runs from there begins. The other side's when that
 * side has none. Null outside a table, and in one with no text.
 */
function placeIn(node: Node, offset: number, side: -1 | 1): { table: HTMLElement; at: number } | null {
  const element = node.nodeType === 1 ? (node as Element) : node.parentElement;
  const table = element?.closest<HTMLElement>(".cm-md-table");
  const data = table && rendered.get(table);
  if (!table || !data) return null;
  const start = places.get(node as Text);
  if (start !== undefined) return { table, at: start + offset };
  // In the cell being typed into, which shows its source: that far into it.
  // Spaces typed at either end of it aren't in the source.
  const typing = open.get(table);
  if (typing?.element.contains(node)) {
    const span = cellSpan(data, typing.row, typing.column);
    if (!span) return null;
    const before = document.createRange();
    before.setStart(typing.element, 0);
    before.setEnd(node, offset);
    const text = typing.element.textContent ?? "";
    const lead = text.length - text.trimStart().length;
    return { table, at: span.from + Math.max(0, Math.min(before.toString().length - lead, span.to - span.from)) };
  }

  const point = document.createRange();
  point.setStart(node, offset);
  const walker = document.createTreeWalker(table, NodeFilter.SHOW_TEXT);
  let before: number | null = null;
  let after: number | null = null;
  for (let text = walker.nextNode() as Text | null; text; text = walker.nextNode() as Text | null) {
    const at = places.get(text);
    if (at === undefined) continue;
    if (point.comparePoint(text, 0) < 0) {
      before = at + text.length;
    } else {
      after = at;
      break;
    }
  }
  const at = side < 0 ? (before ?? after) : (after ?? before);
  return at === null ? null : { table, at };
}

/**
 * Where in the document a place in a rendered table is, or null if the
 * place isn't in one. For `side` see `placeIn`. CodeMirror takes a drawn
 * table for one thing, and knows no place in it but its two ends.
 */
export function tablePos(view: EditorView, node: Node, offset: number, side: -1 | 1): number | null {
  const place = placeIn(node, offset, side);
  if (!place || !view.contentDOM.contains(place.table)) return null;
  return view.posAtDOM(place.table) + place.at;
}

/**
 * Where the text at a place in the document is drawn, if that is in a
 * rendered table: the box of the cell it is in, or of the next one. The
 * cell and not the text, which sits lower in it and is somewhere else again
 * while the cell is typed into. CodeMirror's answer for anywhere in a table
 * is the whole table.
 */
export function tableCoords(view: EditorView, pos: number): DOMRect | null {
  for (const table of view.contentDOM.querySelectorAll<HTMLElement>(".cm-md-table")) {
    const data = rendered.get(table);
    if (!data) continue;
    const at = pos - view.posAtDOM(table);
    if (at < 0 || at > data.source.length) continue;
    const typing = open.get(table);
    const span = typing && cellSpan(data, typing.row, typing.column);
    const box = (inside: Element | null | undefined) => (inside?.closest("th, td") ?? table).getBoundingClientRect();
    if (typing && span && at >= span.from && at <= span.to) return box(typing.element);
    const walker = document.createTreeWalker(table, NodeFilter.SHOW_TEXT);
    let found: Text | null = null;
    for (let text = walker.nextNode() as Text | null; text; text = walker.nextNode() as Text | null) {
      const start = places.get(text);
      if (start === undefined) continue;
      found = text;
      if (start + text.length >= at) break;
    }
    return box(found?.parentElement);
  }
  return null;
}

/** The text under a point of the window. */
export function textAt(x: number, y: number): { node: Node; offset: number } | null {
  // The first is the standard one, and WebKit has had it only since 2025.
  const position = document.caretPositionFromPoint?.(x, y);
  if (position) return { node: position.offsetNode, offset: position.offset };
  const range = document.caretRangeFromPoint?.(x, y);
  return range ? { node: range.startContainer, offset: range.startOffset } : null;
}

/** A press of the mouse that starts selecting a table's text: not one on a
 * link, which is followed, or on a control a review has put in the table. */
function selecting(data: TableData | undefined, event: Event): boolean {
  if (!data?.select || (event as MouseEvent).button !== 0) return false;
  const target = event.target instanceof Element ? event.target : null;
  return !target?.closest("[data-href], button");
}

/** The table a place in the page is in, if it is in a drawn one. */
export function tableOf(node: Node | null): { table: HTMLElement; data: TableData } | null {
  const element = node instanceof Element ? node : node?.parentElement;
  const table = element?.closest<HTMLElement>(".cm-md-table");
  const data = table && rendered.get(table);
  return table && data ? { table, data } : null;
}

/** The drawn tables of a document that are on the page, and where each
 * starts in the document. */
export function tableElements(view: EditorView): Array<{ table: HTMLElement; data: TableData; from: number }> {
  const out = [];
  for (const table of view.contentDOM.querySelectorAll<HTMLElement>(".cm-md-table")) {
    const data = rendered.get(table);
    if (data) out.push({ table, data, from: view.posAtDOM(table) });
  }
  return out;
}

/** The element a cell is drawn in. */
export function cellElement(table: HTMLElement, row: number, column: number): HTMLElement | null {
  const tr = table.querySelector<HTMLElement>(`tr[data-row="${row}"]`);
  return (tr?.children[column] as HTMLElement | undefined) ?? null;
}

/** Which cell a place in the page is in. */
export function cellAt(node: Node | null): { table: HTMLElement; row: number; column: number } | null {
  const element = node instanceof Element ? node : node?.parentElement;
  const cell = element?.closest<HTMLElement>("th, td");
  const found = cell && tableOf(cell);
  const row = cell?.parentElement?.dataset.row;
  if (!cell || !found || row === undefined || cell.dataset.col === undefined) return null;
  return { table: found.table, row: Number(row), column: Number(cell.dataset.col) };
}

/**
 * The cell a press of the mouse is on, where that is the start of typing
 * into it: in Edit, and not a ⌘-click on a link, which follows it.
 */
export function pressedCell(event: Event): { table: HTMLElement; row: number; column: number } | null {
  const mouse = event as MouseEvent;
  const target = event.target instanceof Node ? event.target : null;
  const cell = cellAt(target);
  if (!cell || !rendered.get(cell.table)?.edit || mouse.button !== 0) return null;
  const element = target instanceof Element ? target : target?.parentElement;
  if ((mouse.metaKey || mouse.ctrlKey) && element?.closest("[data-href]")) return null;
  return cell;
}

/** The cell of `table` that is being typed into. */
export const openCell = (table: HTMLElement): OpenCell | null => open.get(table) ?? null;

/**
 * Show a cell's source in place of the cell, to be typed into. A cell is
 * drawn from its source, and what is typed is source: the stars round bold
 * text show while the cell is open, as they do on a line in Edit.
 */
export function editCell(table: HTMLElement, row: number, column: number): OpenCell | null {
  const data = rendered.get(table);
  const was = open.get(table);
  if (was && was.row === row && was.column === column && was.element.isConnected) return was;
  const cell = cellElement(table, row, column);
  if (!data || !cell) return null;
  if (was) closeCell(table);
  const span = cellSpan(data, row, column);
  const element = document.createElement("div");
  element.className = "cm-md-cell-edit";
  // Text only: nothing pasted brings its own markup.
  element.contentEditable = "plaintext-only";
  if (element.contentEditable !== "plaintext-only") element.contentEditable = "true";
  element.spellcheck = true;
  // Tab is the next cell (`tableedit.ts`), never the browser's way in.
  element.tabIndex = -1;
  element.textContent = span ? data.source.slice(span.from, span.to) : "";
  cell.replaceChildren(element);
  cell.classList.add("cm-md-cell-open");
  const now = { row, column, element };
  open.set(table, now);
  return now;
}

/** Draw the cell that was being typed into as its source now says. */
export function closeCell(table: HTMLElement) {
  const data = rendered.get(table);
  const was = open.get(table);
  if (!was) return;
  open.delete(table);
  const cell = cellElement(table, was.row, was.column);
  if (!data || !cell) return;
  cell.classList.remove("cm-md-cell-open");
  fillCell(cell, data, was.row, was.column);
}

/** Draw a cell: its text, with what markdown it has. */
function fillCell(el: HTMLElement, data: TableData, row: number, column: number) {
  const style = data.styles?.[row] ?? null;
  const span = cellSpan(data, row, column);
  el.style.textAlign = data.align[column] ?? "";
  el.replaceChildren();
  if (!span || span.to <= span.from) return;
  const marks = data.marks ?? [];
  const content = renderInline(data.source.slice(span.from, span.to), document, (text, at) =>
    run(text, span.from + at, marks),
  );
  if (style?.cell) {
    const inner = document.createElement("span");
    inner.className = style.cell;
    inner.appendChild(content);
    el.appendChild(inner);
  } else {
    el.appendChild(content);
  }
}

export class TableWidget extends WidgetType {
  constructor(readonly data: TableData) {
    super();
  }
  eq(other: TableWidget) {
    return (
      other.data.source === this.data.source &&
      other.data.select === this.data.select &&
      other.data.edit === this.data.edit &&
      shapeKey(other.data) === shapeKey(this.data) &&
      classKey(other.data) === classKey(this.data) &&
      marksKey(other.data) === marksKey(this.data)
    );
  }
  /**
   * Change the table where it stands, when it is still the same shape. When
   * only the rows' classes differ: a control inside it may be in the middle
   * of being clicked. And in Edit when what its cells say differs: one of
   * them is being typed into, and every letter typed is a change.
   */
  updateDOM(dom: HTMLElement) {
    const before = rendered.get(dom);
    if (!before || shapeKey(before) !== shapeKey(this.data)) return false;
    const same = before.source === this.data.source && marksKey(before) === marksKey(this.data);
    const typed =
      before.edit &&
      this.data.edit &&
      before.header.length === this.data.header.length &&
      before.rows.length === this.data.rows.length;
    if (!same && !typed) return false;
    // No longer typed into: in Read now.
    if (!this.data.edit) closeCell(dom);
    if (!same) this.redraw(dom);
    const styles = this.data.styles ?? [];
    dom.className = tableClass(styles);
    dom.querySelectorAll<HTMLElement>("tr[data-row]").forEach((tr) => {
      tr.className = styles[Number(tr.dataset.row)]?.row ?? "";
    });
    this.takesFocus(dom);
    rendered.set(dom, this.data);
    return true;
  }
  /**
   * A table whose text can be selected takes focus when it is clicked.
   * CodeMirror puts the page's selection back where its own is whenever it
   * draws, on a scroll as much as an edit, and its own can't be inside a
   * table. It leaves the page's alone while something in the document has
   * focus.
   */
  private takesFocus(dom: HTMLElement) {
    if (this.data.select) dom.tabIndex = -1;
    else dom.removeAttribute("tabindex");
  }
  /** Draw every cell again but the one being typed into, which shows
   * what was typed unless the source now says something else: after an
   * undo, or a change made on disk. */
  private redraw(dom: HTMLElement) {
    const { data } = this;
    const typing = open.get(dom);
    for (let row = 0; row <= data.rows.length; row++) {
      for (let column = 0; column < data.header.length; column++) {
        const cell = cellElement(dom, row, column);
        if (!cell) continue;
        if (typing && typing.row === row && typing.column === column) {
          const span = cellSpan(data, row, column);
          const text = span ? data.source.slice(span.from, span.to) : "";
          cell.style.textAlign = data.align[column] ?? "";
          if (cellText(typing.element.textContent ?? "").trim() !== text) typing.element.textContent = text;
        } else {
          fillCell(cell, data, row, column);
        }
      }
    }
  }
  toDOM(view: EditorView) {
    const styles = this.data.styles ?? [];
    const wrap = document.createElement("div");
    wrap.className = tableClass(styles);
    this.takesFocus(wrap);
    rendered.set(wrap, this.data);
    // The browser selects the text (`ignoreEvent`), so CodeMirror hears
    // nothing of the click. Its cursor goes where the click was all the
    // same, as it does for a click on a line: Edit opens with it there. And
    // a selection it was holding is let go of, which it would otherwise put
    // back once the table lost focus. Not with shift, which carries on from
    // the selection there is.
    wrap.addEventListener("mousedown", (event) => {
      if (!selecting(rendered.get(wrap), event) || event.shiftKey) return;
      const under = textAt(event.clientX, event.clientY);
      const pos = (under && tablePos(view, under.node, under.offset, 1)) ?? view.posAtDOM(wrap);
      const { main } = view.state.selection;
      if (!main.empty || main.head !== pos) view.dispatch({ selection: { anchor: pos }, userEvent: "select" });
    });
    const table = document.createElement("table");
    // The stylesheet lays the table out as a grid (see "Tables" in
    // editor.css), which needs to be told how many columns there are. A
    // table that isn't displayed as one loses its roles in WebKit, so they
    // are spelled out.
    table.style.setProperty("--md-columns", String(Math.max(1, this.data.header.length)));
    table.setAttribute("role", "table");
    const cell = (tag: "th" | "td", row: number, column: number) => {
      const el = document.createElement(tag);
      el.setAttribute("role", tag === "th" ? "columnheader" : "cell");
      el.dataset.col = String(column);
      fillCell(el, this.data, row, column);
      return el;
    };
    const fill = (tr: HTMLTableRowElement, tag: "th" | "td", index: number) => {
      const style = styles[index] ?? null;
      tr.setAttribute("role", "row");
      tr.dataset.row = String(index);
      if (style?.row) tr.className = style.row;
      if (style?.above) {
        const aside = document.createElement("tr");
        aside.className = "cm-md-table-aside";
        aside.setAttribute("role", "row");
        const td = aside.insertCell();
        td.setAttribute("role", "cell");
        td.colSpan = Math.max(1, this.data.header.length);
        td.appendChild(style.above.dom());
        tr.before(aside);
      }
      // Short rows are padded so every row has a cell per column.
      for (let i = 0; i < this.data.header.length; i++) tr.appendChild(cell(tag, index, i));
    };

    const head = table.createTHead();
    head.setAttribute("role", "rowgroup");
    fill(head.insertRow(), "th", 0);
    const body = table.createTBody();
    body.setAttribute("role", "rowgroup");
    this.data.rows.forEach((_, i) => fill(body.insertRow(), "td", i + 1));
    wrap.appendChild(table);
    return wrap;
  }
  /**
   * Selecting a table's text is left to the browser: CodeMirror would put
   * the selection at one end of the table or the other. So are the keys
   * pressed while the table has focus, which would move a cursor that isn't
   * shown. Everything else is CodeMirror's still: a click on a link or a
   * thread, a copy.
   */
  ignoreEvent(event: Event) {
    if (this.data.edit) {
      // Typing in a cell is the cell's own business (`tableedit.ts`), and
      // so is the click that starts it.
      const target = event.target instanceof Element ? event.target : null;
      if (target?.closest(".cm-md-cell-edit")) return true;
      return event.type === "mousedown" && !!pressedCell(event);
    }
    if (!this.data.select) return false;
    if (event.type === "mousedown") return selecting(this.data, event);
    return event.type === "selectionchange" || event.type === "dragstart" || event.type.startsWith("key");
  }
}
