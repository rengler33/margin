/** The small DOM pieces live preview puts in place of markdown syntax. */

import { EditorView, WidgetType } from "@codemirror/view";
import { renderInline } from "../markdown/inline";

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

export interface TableData {
  /** The table's source text; two tables with equal source render alike. */
  source: string;
  align: Align[];
  header: string[];
  rows: string[][];
  /** One per rendered row, header first; absent when nothing is marked. */
  styles?: Array<RowStyle | null>;
}

/** What a row's style changes about the table's structure, as opposed to
 * which classes its rows carry. */
const shapeKey = (data: TableData) =>
  data.styles?.map((s) => (s ? `${s.cell}/${s.above?.key ?? ""}` : "")).join("|") ?? "";
const classKey = (data: TableData) =>
  data.styles?.map((s) => (s ? `${s.row}/${s.table}` : "")).join("|") ?? "";

const tableClass = (styles: Array<RowStyle | null>) => {
  const shared = styles[0]?.table;
  const marked = styles.some(Boolean) ? "cm-md-table cm-md-table-marked" : "cm-md-table";
  return shared && styles.every((s) => s?.table === shared) ? `${marked} ${shared}` : marked;
};

/** The table each rendered element was built from. */
const rendered = new WeakMap<HTMLElement, TableData>();

export class TableWidget extends WidgetType {
  constructor(readonly data: TableData) {
    super();
  }
  eq(other: TableWidget) {
    return (
      other.data.source === this.data.source &&
      shapeKey(other.data) === shapeKey(this.data) &&
      classKey(other.data) === classKey(this.data)
    );
  }
  /** When only the rows' classes differ, restyle the table where it stands:
   * a control inside it may be in the middle of being clicked. */
  updateDOM(dom: HTMLElement) {
    const before = rendered.get(dom);
    if (!before || before.source !== this.data.source || shapeKey(before) !== shapeKey(this.data)) {
      return false;
    }
    const styles = this.data.styles ?? [];
    dom.className = tableClass(styles);
    dom.querySelectorAll<HTMLElement>("tr[data-row]").forEach((tr) => {
      tr.className = styles[Number(tr.dataset.row)]?.row ?? "";
    });
    rendered.set(dom, this.data);
    return true;
  }
  toDOM() {
    const styles = this.data.styles ?? [];
    const wrap = document.createElement("div");
    wrap.className = tableClass(styles);
    rendered.set(wrap, this.data);
    const table = document.createElement("table");
    // The stylesheet lays the table out as a grid (see "Tables" in
    // editor.css), which needs to be told how many columns there are. A
    // table that isn't displayed as one loses its roles in WebKit, so they
    // are spelled out.
    table.style.setProperty("--md-columns", String(Math.max(1, this.data.header.length)));
    table.setAttribute("role", "table");
    const cell = (tag: "th" | "td", text: string, column: number, style: RowStyle | null) => {
      const el = document.createElement(tag);
      el.setAttribute("role", tag === "th" ? "columnheader" : "cell");
      const align = this.data.align[column];
      if (align) el.style.textAlign = align;
      const content = renderInline(text);
      if (style?.cell && text) {
        const span = document.createElement("span");
        span.className = style.cell;
        span.appendChild(content);
        el.appendChild(span);
      } else {
        el.appendChild(content);
      }
      return el;
    };
    const fill = (tr: HTMLTableRowElement, tag: "th" | "td", cells: string[], index: number) => {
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
      for (let i = 0; i < this.data.header.length; i++) {
        tr.appendChild(cell(tag, cells[i] ?? "", i, style));
      }
    };

    const head = table.createTHead();
    head.setAttribute("role", "rowgroup");
    fill(head.insertRow(), "th", this.data.header, 0);
    const body = table.createTBody();
    body.setAttribute("role", "rowgroup");
    this.data.rows.forEach((row, i) => fill(body.insertRow(), "td", row, i + 1));
    wrap.appendChild(table);
    return wrap;
  }
  ignoreEvent() {
    return false;
  }
}
