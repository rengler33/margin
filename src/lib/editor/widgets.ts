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

export interface TableData {
  /** The table's source text; two tables with equal source render alike. */
  source: string;
  align: Align[];
  header: string[];
  rows: string[][];
}

export class TableWidget extends WidgetType {
  constructor(readonly data: TableData) {
    super();
  }
  eq(other: TableWidget) {
    return other.data.source === this.data.source;
  }
  toDOM() {
    const wrap = document.createElement("div");
    wrap.className = "cm-md-table";
    const table = document.createElement("table");
    const cell = (tag: "th" | "td", text: string, column: number) => {
      const el = document.createElement(tag);
      const align = this.data.align[column];
      if (align) el.style.textAlign = align;
      el.appendChild(renderInline(text));
      return el;
    };

    const head = table.createTHead().insertRow();
    this.data.header.forEach((text, i) => head.appendChild(cell("th", text, i)));
    const body = table.createTBody();
    for (const row of this.data.rows) {
      const tr = body.insertRow();
      // Short rows are padded so every row has a cell per column.
      for (let i = 0; i < this.data.header.length; i++) tr.appendChild(cell("td", row[i] ?? "", i));
    }
    wrap.appendChild(table);
    return wrap;
  }
  ignoreEvent() {
    return false;
  }
}
