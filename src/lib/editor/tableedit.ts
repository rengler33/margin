/**
 * Typing into a table where it is drawn, in Edit (spec 013).
 *
 * A table is drawn in place of its source, and CodeMirror takes a drawn
 * table for one thing: its cursor can be put inside but not shown or typed
 * at there. So the cell the cursor is in shows its own source in a small
 * editable of its own (`editCell` in widgets.ts), and this file keeps the
 * two in step: what is typed there is written to the document letter by
 * letter, as an ordinary change, and the caret there is the document's
 * selection. Saving, undo, threads and the other modes see nothing unusual.
 *
 * The rest is moving about: between cells, in and out of the table, and
 * adding and taking out rows and columns. With vim keys the cell the cursor
 * is in is marked in normal mode and typed into in insert mode.
 */

import { EditorSelection, Facet, Prec, type EditorState, type Extension } from "@codemirror/state";
import { EditorView, ViewPlugin } from "@codemirror/view";
import { redo, undo } from "@codemirror/commands";

import {
  cellText,
  columnWidth,
  columns,
  deleteColumn,
  deleteRow,
  insertColumn,
  insertRow,
  alignments,
  parseRow,
  rowAt,
  setAlign,
  setCell,
  type Align,
  type Change,
  type TableSource,
} from "../markdown/table";
import { threadClick } from "../threads/marks";
import { drawnTables, tableEditing, writtenTable } from "./preview";
import { modeHandler, pressKey, startInsert, vimIdle, vimMode } from "./vim";
import { cellAt, cellElement, closeCell, editCell, openCell, pressedCell, tableElements, tablePos, textAt } from "./widgets";

// ── Where the cursor is ─────────────────────────────────────────────────────

/** A cell of a drawn table. */
export interface Place {
  /** Where the table starts in the document. */
  from: number;
  /** Where it ends. */
  to: number;
  source: TableSource;
  /** 0 is the header. */
  row: number;
  column: number;
  /** Where the cell's text is in the document: an empty stretch in an empty
   * cell, and at the end of its row in one the row leaves out. */
  text: { from: number; to: number };
}

/** How many rows the table has, the header among them. */
const rowCount = (source: TableSource) => source.rows.length + 1;

function placeIn(table: { from: number; to: number; source: TableSource }, row: number, column: number): Place | null {
  const written = rowAt(table.source, row);
  if (!written || column < 0 || column >= columns(table.source)) return null;
  const cells = parseRow(written.text).cells;
  const cell = cells[column];
  const end = written.from + written.text.trimEnd().length;
  const text = cell ? { from: written.from + cell.textFrom, to: written.from + cell.textTo } : { from: end, to: end };
  return { ...table, row, column, text };
}

/** The table at `pos`, if it is drawn and typed into where it is. */
function tableAt(state: EditorState, pos: number): { from: number; to: number; source: TableSource } | null {
  if (!state.facet(tableEditing)) return null;
  const [drawn] = drawnTables(state, pos, pos);
  const written = drawn && writtenTable(state, pos);
  return written && written.from === drawn.from ? { from: drawn.from, to: drawn.to, source: written.source } : null;
}

/** The cell of a drawn table that `pos` is in. Somewhere in the table that
 * is no cell's (the row of dashes, a pipe) is the cell nearest it. */
export function placeAt(state: EditorState, pos: number): Place | null {
  const table = tableAt(state, pos);
  if (!table) return null;
  const { source } = table;
  const line = state.doc.lineAt(pos).number - state.doc.lineAt(source.header.from).number;
  // The row of dashes is the header's, for want of anything of its own.
  const row = Math.max(0, Math.min(line - 1, source.rows.length));
  const written = line === 1 ? source.delimiter : rowAt(source, row)!;
  const cells = parseRow(written.text).cells;
  const at = pos - written.from;
  let column = cells.findIndex((cell) => at <= cell.to);
  // Past the last cell of a row that stops short: the first it leaves out.
  if (column < 0) column = Math.min(cells.length, columns(source) - 1);
  return placeIn(table, row, Math.min(column, columns(source) - 1));
}

/** The cell the cursor is in, or the one a selection is inside. */
export function cursorPlace(state: EditorState): Place | null {
  const { ranges, main } = state.selection;
  if (ranges.length !== 1) return null;
  const place = placeAt(state, main.head);
  if (!place) return null;
  if (!main.empty && (main.from < place.text.from || main.to > place.text.to)) return null;
  return place;
}

// ── The menus ───────────────────────────────────────────────────────────────

export interface TableMenuItem {
  label: string;
  run: () => void;
  disabled?: boolean;
  /** Ticked: the way the column is aligned now. */
  checked?: boolean;
  /** A rule above this item. */
  rule?: boolean;
}

export interface TableMenu {
  /** What it is a menu for, said aloud. */
  label: string;
  /** The handle it was opened from, to put it beside. */
  anchor: DOMRect;
  items: TableMenuItem[];
}

/** Shows a row's or a column's menu. An editor with nobody to show one has
 * no handles to ask for it with. */
export const tableMenu = Facet.define<(menu: TableMenu) => void>();

// ── Changes ─────────────────────────────────────────────────────────────────

/** Make `changes`, and leave the cursor in a cell of the table as it then
 * is: in one step, so one undo takes both back. */
function change(view: EditorView, place: Place, changes: Change[], row: number, column: number) {
  // The table as it will be, to find the cell in.
  const made = view.state.update({ changes });
  const next = tableAt(made.state, made.changes.mapPos(place.from, -1));
  const then = next && placeIn(next, Math.min(row, rowCount(next.source) - 1), Math.min(column, columns(next.source) - 1));
  view.dispatch({
    changes,
    selection: then ? { anchor: then.text.from } : undefined,
    scrollIntoView: true,
    userEvent: "input",
  });
}

/** A new row above or below the cursor's. Above the header there is none. */
export function addRow(view: EditorView, where: "above" | "below"): boolean {
  const place = cursorPlace(view.state);
  if (!place || (place.row === 0 && where === "above")) return false;
  const at = where === "above" ? place.row - 1 : place.row;
  change(view, place, insertRow(place.source, at), at + 1, place.column);
  return true;
}

/** Take out the cursor's row. Not the header, which a table can't lack. */
export function removeRow(view: EditorView): boolean {
  const place = cursorPlace(view.state);
  if (!place || place.row === 0) return false;
  change(view, place, deleteRow(place.source, place.row - 1), place.row, place.column);
  return true;
}

export function addColumn(view: EditorView, where: "before" | "after"): boolean {
  const place = cursorPlace(view.state);
  if (!place) return false;
  const at = where === "before" ? place.column : place.column + 1;
  change(view, place, insertColumn(place.source, at), place.row, at);
  return true;
}

/** Take out the cursor's column. Not the only one. */
export function removeColumn(view: EditorView): boolean {
  const place = cursorPlace(view.state);
  if (!place || columns(place.source) < 2) return false;
  change(view, place, deleteColumn(place.source, place.column), place.row, place.column);
  return true;
}

export function alignColumn(view: EditorView, align: Align): boolean {
  const place = cursorPlace(view.state);
  if (!place) return false;
  const changes = setAlign(place.source, place.column, align);
  if (changes.length) view.dispatch({ changes, userEvent: "input" });
  return true;
}

function rowMenu(view: EditorView, place: Place, anchor: DOMRect): TableMenu {
  const header = place.row === 0;
  return {
    label: "Row",
    anchor,
    items: [
      { label: "Add Row Above", run: () => addRow(view, "above"), disabled: header },
      { label: "Add Row Below", run: () => addRow(view, "below") },
      { label: "Delete Row", run: () => removeRow(view), disabled: header, rule: true },
    ],
  };
}

function columnMenu(view: EditorView, place: Place, anchor: DOMRect): TableMenu {
  const now = alignments(place.source.delimiter.text)[place.column] ?? null;
  // Choosing the way it is aligned already takes the alignment off.
  const align = (label: string, how: Align, rule = false): TableMenuItem => ({
    label,
    checked: now === how,
    rule,
    run: () => alignColumn(view, now === how ? null : how),
  });
  return {
    label: "Column",
    anchor,
    items: [
      { label: "Add Column Before", run: () => addColumn(view, "before") },
      { label: "Add Column After", run: () => addColumn(view, "after") },
      align("Align Left", "left", true),
      align("Align Center", "center"),
      align("Align Right", "right"),
      { label: "Delete Column", run: () => removeColumn(view), disabled: columns(place.source) < 2, rule: true },
    ],
  };
}

// ── Moving ──────────────────────────────────────────────────────────────────

/** Where in a cell the cursor goes: an end of its text, all of it selected,
 * or the letter nearest `x` on its first or last line. */
type Where = "start" | "end" | "all" | { x: number; edge: "top" | "bottom" };

function tableElement(view: EditorView, from: number): HTMLElement | null {
  return tableElements(view).find((drawn) => drawn.from === from)?.table ?? null;
}

function select(view: EditorView, place: Place, where: Where) {
  let selection = EditorSelection.cursor(where === "end" ? place.text.to : place.text.from);
  if (where === "all") selection = EditorSelection.range(place.text.from, place.text.to);
  else if (typeof where === "object") {
    // The letter under where the caret was, as the arrow keys have it
    // anywhere else. The cell is drawn, not open, so its text is asked.
    const table = tableElement(view, place.from);
    const box = table && cellElement(table, place.row, place.column)?.getBoundingClientRect();
    const under = box && box.height > 0 ? textAt(where.x, where.edge === "top" ? box.top + 12 : box.bottom - 12) : null;
    const pos = under && tablePos(view, under.node, under.offset, 1);
    if (typeof pos === "number" && pos >= place.text.from && pos <= place.text.to) selection = EditorSelection.cursor(pos);
    else selection = EditorSelection.cursor(place.text.to);
  }
  view.dispatch({ selection, scrollIntoView: true, userEvent: "select" });
}

/** Out of the table: to the line above it or below, near `x`. False when
 * the table is the first or the last thing in the document. */
function leave(view: EditorView, place: Place, forward: boolean, x: number | null): boolean {
  const { doc } = view.state;
  if (forward ? place.to >= doc.length : place.from === 0) return false;
  const line = doc.lineAt(forward ? place.to + 1 : place.from - 1);
  let pos = forward ? line.from : line.to;
  if (x !== null) {
    const block = view.lineBlockAt(pos);
    const y = view.documentTop + (forward ? block.top + 2 : block.bottom - 2);
    const near = view.posAtCoords({ x, y }, false);
    if (near >= line.from && near <= line.to) pos = near;
  }
  view.dispatch({ selection: { anchor: pos }, scrollIntoView: true, userEvent: "select" });
  return true;
}

/** To the cell `rows` down and `cols` across, or out of the table past its
 * first or last row. Past either end of a row there is nowhere to go. */
function step(view: EditorView, place: Place, rows: number, cols: number, where: Where): boolean {
  const row = place.row + rows;
  if (row < 0 || row >= rowCount(place.source)) {
    return leave(view, place, rows > 0, typeof where === "object" ? where.x : null);
  }
  const next = placeIn(place, row, place.column + cols);
  if (next) select(view, next, where);
  return true;
}

/** To the next cell as they are read, or the one before. After the last, a
 * new row. */
function tab(view: EditorView, place: Place, forward: boolean) {
  const count = columns(place.source);
  const index = place.row * count + place.column + (forward ? 1 : -1);
  if (index < 0) return;
  if (index >= rowCount(place.source) * count) {
    change(view, place, insertRow(place.source, place.source.rows.length), place.row + 1, 0);
    return;
  }
  const next = placeIn(place, Math.floor(index / count), index % count);
  if (next) select(view, next, "all");
}

/**
 * Into a table from the line beside it, where an arrow key or `j` or `k`
 * would otherwise step over the whole table. `x` is where the caret is
 * across the window, to land under or over it; null lands on the cell's
 * first letter.
 */
function enter(view: EditorView, forward: boolean, x: number | null): boolean {
  const { state } = view;
  const { main } = state.selection;
  if (!main.empty || !state.facet(tableEditing)) return false;
  const moved = view.moveVertically(main, forward);
  const line = state.doc.lineAt(main.head);
  const tables = forward
    ? drawnTables(state, main.head, Math.max(moved.head, Math.min(state.doc.length, line.to + 1)))
    : drawnTables(state, Math.min(moved.head, Math.max(0, line.from - 1)), main.head);
  const drawn = forward ? tables.find((t) => t.from > main.head) : tables.reverse().find((t) => t.to < main.head);
  if (!drawn) return false;
  // Stepped over, to its far end at least, or stopped by: nothing after
  // the table to step to.
  const over = forward ? moved.head >= drawn.to : moved.head <= drawn.from;
  const stuck = moved.head === main.head && (forward ? drawn.from === line.to + 1 : drawn.to === line.from - 1);
  if (!over && !stuck) return false;
  const table = tableAt(state, drawn.from);
  if (!table) return false;
  const row = forward ? 0 : rowCount(table.source) - 1;
  let column = 0;
  const element = x === null ? null : tableElement(view, table.from);
  if (element && x !== null) {
    // The column under the caret.
    for (let i = 0; i < columns(table.source); i++) {
      const box = cellElement(element, row, i)?.getBoundingClientRect();
      if (box && box.width > 0 && x >= box.left) column = i;
    }
  }
  const place = placeIn(table, row, column);
  if (!place) return false;
  select(view, place, x === null ? "start" : { x, edge: forward ? "top" : "bottom" });
  return true;
}

/** Where the document's caret is across the window. */
const caretX = (view: EditorView) => view.coordsAtPos(view.state.selection.main.head)?.left ?? null;

// ── The cell being typed into ───────────────────────────────────────────────

/** How far into `element`'s text a place in it is. */
function offsetIn(element: HTMLElement, node: Node, offset: number): number {
  const range = document.createRange();
  range.setStart(element, 0);
  range.setEnd(node, offset);
  return range.toString().length;
}

/** The place in `element` that far into its text. */
function pointIn(element: HTMLElement, offset: number): [Node, number] {
  const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
  let last: Text | null = null;
  for (let text = walker.nextNode() as Text | null; text; text = walker.nextNode() as Text | null) {
    if (offset <= text.length) return [text, offset];
    offset -= text.length;
    last = text;
  }
  return last ? [last, last.length] : [element, 0];
}

/** The spaces typed before a cell's text, which aren't in its source. */
const leadOf = (text: string) => text.length - text.trimStart().length;

class TableEditor {
  /** A cell has the keyboard, or had it when it was last drawn again. */
  private typing = false;
  /** The cell that is open, and how wide its column was written when it
   * was opened if the table's pipes lined up there. */
  private session: { element: HTMLElement; width: number | null } | null = null;
  /** The cell marked as the cursor's. */
  private marked: HTMLElement | null = null;
  private readonly handles: HTMLElement;
  private readonly rowHandle: HTMLButtonElement;
  private readonly columnHandle: HTMLButtonElement;
  /** A cell is being closed here, which takes the keyboard out of it:
   * not the reader taking it somewhere else. */
  private closing = false;

  constructor(private readonly view: EditorView) {
    const { contentDOM } = view;
    contentDOM.addEventListener("mousedown", this.onMouseDown);
    contentDOM.addEventListener("dblclick", this.onDoubleClick);
    contentDOM.addEventListener("beforeinput", this.onBeforeInput);
    contentDOM.addEventListener("input", this.onInput);
    contentDOM.addEventListener("compositionend", this.onInput);
    contentDOM.addEventListener("keydown", this.onKeyDown);
    contentDOM.addEventListener("paste", this.onPaste);
    contentDOM.addEventListener("focusin", this.onFocusIn);
    contentDOM.addEventListener("focusout", this.onFocusOut);
    view.dom.ownerDocument.addEventListener("selectionchange", this.onSelectionChange);

    const handle = (label: string, className: string, menu: (place: Place, anchor: DOMRect) => TableMenu) => {
      const button = document.createElement("button");
      button.type = "button";
      button.className = `cm-md-table-handle ${className}`;
      button.setAttribute("aria-label", label);
      button.setAttribute("aria-haspopup", "menu");
      button.tabIndex = -1;
      // The cell keeps the keyboard.
      button.addEventListener("mousedown", (event) => event.preventDefault());
      button.addEventListener("click", () => {
        const place = cursorPlace(view.state);
        const show = view.state.facet(tableMenu)[0];
        if (place && show) show(menu(place, button.getBoundingClientRect()));
      });
      return button;
    };
    this.rowHandle = handle("Row", "cm-md-table-handle-row", (place, anchor) => rowMenu(view, place, anchor));
    this.columnHandle = handle("Column", "cm-md-table-handle-column", (place, anchor) =>
      columnMenu(view, place, anchor),
    );
    this.handles = document.createElement("div");
    this.handles.className = "cm-md-table-handles";
    this.handles.hidden = true;
    this.handles.append(this.rowHandle, this.columnHandle);
    view.scrollDOM.appendChild(this.handles);
  }

  destroy() {
    const { contentDOM } = this.view;
    contentDOM.removeEventListener("mousedown", this.onMouseDown);
    contentDOM.removeEventListener("dblclick", this.onDoubleClick);
    contentDOM.removeEventListener("beforeinput", this.onBeforeInput);
    contentDOM.removeEventListener("input", this.onInput);
    contentDOM.removeEventListener("compositionend", this.onInput);
    contentDOM.removeEventListener("keydown", this.onKeyDown);
    contentDOM.removeEventListener("paste", this.onPaste);
    contentDOM.removeEventListener("focusin", this.onFocusIn);
    contentDOM.removeEventListener("focusout", this.onFocusOut);
    this.view.dom.ownerDocument.removeEventListener("selectionchange", this.onSelectionChange);
    this.handles.remove();
    this.view.scrollDOM.classList.remove("cm-md-in-cell");
    this.marked?.classList.remove("cm-md-cell-active");
  }

  /** The keyboard is the document's: in its text, or in a cell of it. */
  private get hasKeyboard() {
    return this.view.hasFocus || this.typing;
  }

  /** Cells are typed into: always without vim keys, and with them in
   * insert mode. In normal mode the cursor's cell is only marked. */
  private get inserting() {
    const mode = vimMode(this.view);
    return mode === null || mode === "insert" || mode === "replace";
  }

  /** The open cell the page's focus is in. */
  private focused(): { table: HTMLElement; element: HTMLElement } | null {
    const active = this.view.dom.ownerDocument.activeElement;
    const element = active instanceof HTMLElement && active.classList.contains("cm-md-cell-edit") ? active : null;
    const table = element?.closest<HTMLElement>(".cm-md-table");
    return element && table && this.view.contentDOM.contains(table) ? { table, element } : null;
  }

  /**
   * Bring the page into line with the state: the cursor's cell marked, and
   * open with the keyboard in it when it is being typed into. Run after
   * every update, and whenever vim changes mode, which is no update.
   */
  reconcile = () => {
    const { view } = this;
    const place = this.hasKeyboard ? cursorPlace(view.state) : null;
    const table = place && tableElement(view, place.from);
    const cell = place && table ? cellElement(table, place.row, place.column) : null;

    if (this.marked !== cell) {
      this.marked?.classList.remove("cm-md-cell-active");
      cell?.classList.add("cm-md-cell-active");
      this.marked = cell;
    }
    view.scrollDOM.classList.toggle("cm-md-in-cell", !!cell);

    const typing = cell && this.inserting;
    for (const drawn of tableElements(view)) {
      const was = openCell(drawn.table);
      if (!was || (typing && drawn.table === table && was.row === place!.row && was.column === place!.column)) continue;
      this.closing = true;
      closeCell(drawn.table);
      this.closing = false;
    }

    if (place && table && typing) {
      const opened = editCell(table, place.row, place.column);
      if (opened) {
        if (this.session?.element !== opened.element) {
          this.session = { element: opened.element, width: columnWidth(place.source, place.column) };
        }
        this.typing = true;
        const page = view.dom.ownerDocument;
        if (page.activeElement !== opened.element) opened.element.focus({ preventScroll: true });
        // Only where the cell took the keyboard: a selection put in it
        // while the document has focus would be read back as the document's.
        if (page.activeElement === opened.element) this.showSelection(opened.element, place);
      }
    } else {
      this.session = null;
      // The keyboard was in a cell that is closed now: it is the document's.
      if (this.typing) {
        this.typing = false;
        const active = view.dom.ownerDocument.activeElement;
        if (!active || active === view.dom.ownerDocument.body || !active.isConnected) view.focus();
      }
    }
    this.placeHandles(cell);
  };

  /** Put the page's selection in the open cell where the document's is. */
  private showSelection(element: HTMLElement, place: Place) {
    const { main } = this.view.state.selection;
    const text = element.textContent ?? "";
    const lead = leadOf(text);
    const length = place.text.to - place.text.from;
    const at = (pos: number) => lead + Math.max(0, Math.min(pos - place.text.from, length));
    const native = this.view.dom.ownerDocument.getSelection();
    if (!native) return;
    if (native.anchorNode && native.focusNode && element.contains(native.anchorNode) && element.contains(native.focusNode)) {
      const anchor = offsetIn(element, native.anchorNode, native.anchorOffset);
      const head = offsetIn(element, native.focusNode, native.focusOffset);
      // Spaces typed at either end aren't the document's to place a caret in.
      const same = (dom: number, pos: number) => dom === at(pos) || text.slice(Math.min(dom, at(pos)), Math.max(dom, at(pos))).trim() === "";
      if (same(anchor, main.anchor) && same(head, main.head)) return;
    }
    const [anchorNode, anchorOffset] = pointIn(element, at(main.anchor));
    const [headNode, headOffset] = pointIn(element, at(main.head));
    native.setBaseAndExtent(anchorNode, anchorOffset, headNode, headOffset);
  }

  /** The handles for the cursor's row and column, beside the table. */
  private placeHandles(cell: HTMLElement | null) {
    if (!cell || !this.view.state.facet(tableMenu).length) {
      this.handles.hidden = true;
      return;
    }
    this.view.requestMeasure({
      key: this,
      read: () => {
        const table = cell.closest("table");
        if (!cell.isConnected || !table) return null;
        return {
          cell: cell.getBoundingClientRect(),
          table: table.getBoundingClientRect(),
          frame: this.view.scrollDOM.getBoundingClientRect(),
        };
      },
      write: (boxes) => {
        this.handles.hidden = !boxes;
        if (!boxes) return;
        const { scrollLeft, scrollTop } = this.view.scrollDOM;
        const left = (x: number) => `${x - boxes.frame.left + scrollLeft}px`;
        const top = (y: number) => `${y - boxes.frame.top + scrollTop}px`;
        this.rowHandle.style.left = left(boxes.table.left);
        this.rowHandle.style.top = top((boxes.cell.top + boxes.cell.bottom) / 2);
        this.columnHandle.style.left = left((boxes.cell.left + boxes.cell.right) / 2);
        // Over the table, or over the cursor's row when the top of a long
        // table is out of sight.
        const over = boxes.table.top > boxes.frame.top + 56 ? boxes.table.top : boxes.cell.top;
        this.columnHandle.style.top = top(over);
      },
    });
  }

  // ── What happens in a cell ────────────────────────────────────────────────

  private onMouseDown = (event: MouseEvent) => {
    const pressed = pressedCell(event);
    if (!pressed) return;
    const { view } = this;
    const target = event.target as Element;
    // In the open cell already: the browser places its caret.
    if (target.closest?.(".cm-md-cell-edit")) return;
    // On a thread's highlight, which the cell won't show once it is open:
    // the click chooses the thread, as one on a line's highlight does.
    const thread = target.closest?.<HTMLElement>("[data-thread]")?.dataset.thread;
    const under = textAt(event.clientX, event.clientY);
    const drawn = tableElements(view).find((t) => t.table === pressed.table);
    const table = drawn && tableAt(view.state, drawn.from);
    const place = table && placeIn(table, pressed.row, pressed.column);
    if (!place) return;
    const over = under && cellAt(under.node);
    const clicked =
      under && over?.row === pressed.row && over.column === pressed.column
        ? tablePos(view, under.node, under.offset, 1)
        : null;
    const pos = typeof clicked === "number" && clicked >= place.text.from && clicked <= place.text.to ? clicked : place.text.to;
    // The press isn't left to the browser. What was pressed is drawn text
    // that is gone once the cell shows its source, and the browser would
    // look for its caret there.
    event.preventDefault();
    // In normal mode the cell is the cursor's and the document keeps the
    // keyboard. Otherwise the cell opens with its caret at the letter that
    // was pressed.
    if (this.inserting) this.typing = true;
    else if (!view.hasFocus) view.focus();
    view.dispatch({ selection: { anchor: pos }, userEvent: "select" });
    if (this.inserting) this.dragFrom(pressed.table);
    if (thread) for (const handler of view.state.facet(threadClick)) handler(Number(thread));
  };

  /** Select as the pointer is dragged from the press that opened a cell,
   * which the browser would have done had the press been left to it. */
  private dragFrom(table: HTMLElement) {
    const page = this.view.dom.ownerDocument;
    const element = openCell(table)?.element;
    if (!element) return;
    const drag = (event: MouseEvent) => {
      const under = textAt(event.clientX, event.clientY);
      const native = page.getSelection();
      if (!under || !native?.anchorNode || !element.contains(under.node) || !element.contains(native.anchorNode)) return;
      native.extend(under.node, under.offset);
    };
    const stop = () => {
      page.removeEventListener("mousemove", drag);
      page.removeEventListener("mouseup", stop);
    };
    page.addEventListener("mousemove", drag);
    page.addEventListener("mouseup", stop);
  }

  /** With vim keys, a double click is `i`: it types into the cell. */
  private onDoubleClick = (event: MouseEvent) => {
    if (!pressedCell(event) || this.inserting) return;
    startInsert(this.view);
    this.reconcile();
  };

  /**
   * Nothing is typed over a selection that reaches out of the open cell.
   * The cell is inside the document, which can be typed in too, and the
   * browser would take out everything selected: other cells, other lines.
   * `onSelectionChange` keeps the selection from getting out; this is for
   * the keystroke that beats it.
   */
  private onBeforeInput = (event: Event) => {
    const open = this.focused();
    if (!open || event.target !== open.element) return;
    const native = this.view.dom.ownerDocument.getSelection();
    const inside = (node: Node | null | undefined) => !!node && open.element.contains(node);
    if (!native || !inside(native.anchorNode) || !inside(native.focusNode)) event.preventDefault();
  };

  /** A letter was typed in the open cell, or taken out: write the cell. */
  private onInput = (event: Event) => {
    const { view } = this;
    const open = this.focused();
    const cell = open && openCell(open.table);
    if (!open || !cell || event.target !== open.element) return;
    const drawn = tableElements(view).find((t) => t.table === open.table);
    const table = drawn && tableAt(view.state, drawn.from);
    const place = table && placeIn(table, cell.row, cell.column);
    if (!place) return;

    const { element } = open;
    const native = view.dom.ownerDocument.getSelection();
    let caret =
      native?.focusNode && element.contains(native.focusNode)
        ? offsetIn(element, native.focusNode, native.focusOffset)
        : (element.textContent ?? "").length;
    let typed = element.textContent ?? "";
    const clean = cellText(typed);
    // A pipe typed is escaped, or it would end the cell. Not in the middle
    // of composing a letter, which rewriting the text would break off.
    if (clean !== typed && !(event as InputEvent).isComposing) {
      caret = cellText(typed.slice(0, caret)).length;
      element.textContent = typed = clean;
      const [node, offset] = pointIn(element, caret);
      native?.setBaseAndExtent(node, offset, node, offset);
    }
    const text = clean.trim();
    const result = setCell(place.source, place.row, place.column, text, this.session?.width ?? null);
    if (!result) return;
    const head = result.at + Math.max(0, Math.min(cellText(typed.slice(0, caret)).length - leadOf(clean), text.length));
    const deleting = (event as InputEvent).inputType?.startsWith("delete");
    view.dispatch({
      changes: result.changes,
      selection: { anchor: head },
      userEvent: deleting ? "delete" : "input.type",
    });
  };

  /** What is pasted goes in as one line of text. */
  private onPaste = (event: ClipboardEvent) => {
    const open = this.focused();
    if (!open || event.target !== open.element || !event.clipboardData) return;
    event.preventDefault();
    const text = event.clipboardData.getData("text/plain").replace(/\s*\r?\n\s*/g, " ").trim();
    if (text) open.element.ownerDocument.execCommand("insertText", false, text);
  };

  private onFocusIn = (event: FocusEvent) => {
    if ((event.target as Element).classList?.contains("cm-md-cell-edit")) this.typing = true;
  };

  private onFocusOut = (event: FocusEvent) => {
    const element = event.target as HTMLElement;
    if (!element.classList?.contains("cm-md-cell-edit") || this.closing) return;
    const { view } = this;
    const to = event.relatedTarget as Node | null;
    // To the document itself, or to another cell: whatever moved it there
    // says what happens next.
    if (to && view.contentDOM.contains(to)) return;
    // The window lost focus and the cell didn't: it has the keyboard again
    // when the window does.
    if (!to && !view.dom.ownerDocument.hasFocus()) return;
    this.typing = false;
    queueMicrotask(this.reconcile);
  };

  /** The caret moved in the open cell: the document's cursor follows. */
  private onSelectionChange = () => {
    const { view } = this;
    const open = this.focused();
    const cell = open && openCell(open.table);
    const native = view.dom.ownerDocument.getSelection();
    if (!open || !cell || !native?.anchorNode || !native.focusNode) return;
    const { element } = open;
    if (!element.contains(native.anchorNode) || !element.contains(native.focusNode)) {
      // The selection got out of the cell that has the keyboard: Select
      // All, which the browser takes to mean the whole document. It is all
      // of the cell.
      native.selectAllChildren(element);
      return;
    }
    const drawn = tableElements(view).find((t) => t.table === open.table);
    const table = drawn && tableAt(view.state, drawn.from);
    const place = table && placeIn(table, cell.row, cell.column);
    if (!place) return;
    const text = element.textContent ?? "";
    // What is typed and not yet written: the letter's own change says
    // where the caret is.
    if (cellText(text).trim() !== view.state.sliceDoc(place.text.from, place.text.to)) return;
    const lead = leadOf(text);
    const length = place.text.to - place.text.from;
    const pos = (node: Node, offset: number) =>
      place.text.from + Math.max(0, Math.min(offsetIn(element, node, offset) - lead, length));
    const anchor = pos(native.anchorNode, native.anchorOffset);
    const head = pos(native.focusNode, native.focusOffset);
    const { main } = view.state.selection;
    if (main.anchor === anchor && main.head === head) return;
    view.dispatch({ selection: { anchor, head }, userEvent: "select" });
  };

  /** The keys that mean something else in a cell than in a line. */
  private onKeyDown = (event: KeyboardEvent) => {
    const { view } = this;
    const open = this.focused();
    if (!open || event.target !== open.element || event.isComposing || event.keyCode === 229) return;
    const place = cursorPlace(view.state);
    if (!place) return;
    const handled = () => {
      event.preventDefault();
      event.stopPropagation();
    };
    const mod = event.metaKey || event.ctrlKey;
    const plain = !mod && !event.altKey && !event.shiftKey;

    if (mod && !event.altKey && !event.shiftKey && event.key.toLowerCase() === "a") {
      // All of the cell. The browser would select all of the document.
      handled();
      view.dom.ownerDocument.getSelection()?.selectAllChildren(open.element);
    } else if (mod && !event.altKey && event.key.toLowerCase() === "z") {
      // The document's history, which every letter typed here is in.
      handled();
      (event.shiftKey ? redo : undo)(view);
    } else if (event.key === "Tab" && !mod && !event.altKey) {
      handled();
      tab(view, place, !event.shiftKey);
    } else if (event.key === "Enter" && !mod && !event.altKey) {
      // A cell is one line. Return is the cell below, as in a spreadsheet,
      // and under the last row a new one.
      handled();
      if (event.shiftKey) return;
      if (place.row === rowCount(place.source) - 1) addRow(view, "below");
      else step(view, place, 1, 0, "all");
    } else if (event.key === "Escape" && plain) {
      // With vim keys, back to normal mode, the cell still the cursor's.
      if (vimMode(view) === null) return;
      handled();
      this.typing = false;
      view.focus();
      pressKey(view, event);
      this.reconcile();
    } else if ((event.key === "ArrowUp" || event.key === "ArrowDown") && plain) {
      const down = event.key === "ArrowDown";
      const caret = this.caretBox(open.element);
      const box = open.element.getBoundingClientRect();
      // On a cell's first or last line. A long cell wraps, and the arrows
      // go through its lines first.
      const edge = !caret || (down ? box.bottom - caret.bottom : caret.top - box.top) < caret.height / 2;
      if (!edge) return;
      handled();
      const x = caret ? caret.left : box.left;
      step(view, place, down ? 1 : -1, 0, { x, edge: down ? "top" : "bottom" });
    } else if ((event.key === "ArrowLeft" || event.key === "ArrowRight") && plain) {
      const { main } = view.state.selection;
      const right = event.key === "ArrowRight";
      if (!main.empty || main.head !== (right ? place.text.to : place.text.from)) return;
      // Past the end of a cell's text is the next cell, and past the last
      // cell the line after the table.
      handled();
      const count = columns(place.source);
      const index = place.row * count + place.column + (right ? 1 : -1);
      if (index < 0 || index >= rowCount(place.source) * count) leave(view, place, right, null);
      else {
        const next = placeIn(place, Math.floor(index / count), index % count);
        if (next) select(view, next, right ? "start" : "end");
      }
    }
  };

  /** Where the caret is drawn in the open cell, if it can be told. */
  private caretBox(element: HTMLElement): DOMRect | null {
    const native = this.view.dom.ownerDocument.getSelection();
    if (!native?.rangeCount || !native.focusNode || !element.contains(native.focusNode)) return null;
    const range = document.createRange();
    range.setStart(native.focusNode, native.focusOffset);
    const box = range.getClientRects?.()[0];
    return box && box.height > 0 ? box : null;
  }
}

const editor = ViewPlugin.fromClass(TableEditor);

/**
 * The keys that go into a table, or about in one, while the document has
 * the keyboard: the arrow keys from the line beside it, and with vim keys
 * in normal mode `h`, `j`, `k` and `l` between cells and the keys that
 * start typing. Ahead of vim, which would step over the table.
 */
function documentKey(event: KeyboardEvent, view: EditorView): boolean {
  if (event.isComposing || event.metaKey || event.ctrlKey || event.altKey) return false;
  if (!view.state.facet(tableEditing) || !view.state.selection.main.empty) return false;
  const mode = vimMode(view);
  const { key } = event;
  const plugin = view.plugin(editor);

  if (mode === null || mode === "insert") {
    if (event.shiftKey) return false;
    if (key === "ArrowDown" || key === "ArrowUp") return enter(view, key === "ArrowDown", caretX(view));
    const { state } = view;
    const { head } = state.selection.main;
    const line = state.doc.lineAt(head);
    if (key === "ArrowRight" && head === line.to && head < state.doc.length) {
      const table = tableAt(state, head + 1);
      const place = table && table.from === head + 1 && placeIn(table, 0, 0);
      if (place) select(view, place, "start");
      return !!place;
    }
    if (key === "ArrowLeft" && head === line.from && head > 0) {
      const table = tableAt(state, head - 1);
      const place =
        table && table.to === head - 1 && placeIn(table, rowCount(table.source) - 1, columns(table.source) - 1);
      if (place) select(view, place, "end");
      return !!place;
    }
    return false;
  }
  if (mode !== "normal" || !vimIdle(view)) return false;

  const place = cursorPlace(view.state);
  const vertical = key === "j" || key === "ArrowDown" ? 1 : key === "k" || key === "ArrowUp" ? -1 : 0;
  const across = key === "l" || key === "ArrowRight" ? 1 : key === "h" || key === "ArrowLeft" ? -1 : 0;
  if (!place) return vertical !== 0 && !event.shiftKey && enter(view, vertical > 0, null);
  if (vertical && !event.shiftKey) return step(view, place, vertical, 0, "start");
  if (across && !event.shiftKey) {
    step(view, place, 0, across, "start");
    return true;
  }
  // The keys that start typing: where the cursor is, at either end of the
  // cell, or in a new row.
  if (key === "i" || key === "I" || key === "a" || key === "A") {
    if (key !== "i") select(view, place, key === "I" ? "start" : "end");
    startInsert(view);
    plugin?.reconcile();
    return true;
  }
  if (key === "o" || (key === "O" && place.row > 0)) {
    addRow(view, key === "o" ? "below" : "above");
    startInsert(view);
    plugin?.reconcile();
    return true;
  }
  return false;
}

/**
 * Tables typed into where they are drawn, for an editor in Edit. `vim`:
 * with vim keys.
 */
export function tableEditor(vim: boolean): Extension {
  return [
    tableEditing.of({ inCell: !vim }),
    editor,
    EditorView.updateListener.of((update) => update.view.plugin(editor)?.reconcile()),
    modeHandler.of((view) => queueMicrotask(() => view.plugin(editor)?.reconcile())),
    Prec.highest(EditorView.domEventHandlers({ keydown: documentKey })),
  ];
}
