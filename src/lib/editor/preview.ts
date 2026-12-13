/**
 * Live preview: render markdown in place without changing a character of it.
 *
 * Everything here is decoration. Syntax is hidden, styled or swapped for a
 * widget on screen while the buffer keeps the exact source text, which is
 * what makes Read, Live and Source three views of one document rather than
 * three documents.
 *
 * - Read:   everything rendered, nothing revealed.
 * - Live:   rendered, except where the selection is — there the source shows.
 * - Source: no decorations from this file at all.
 */

import {
  Decoration,
  EditorView,
  ViewPlugin,
  type DecorationSet,
  type ViewUpdate,
} from "@codemirror/view";
import {
  Facet,
  StateEffect,
  StateField,
  type EditorState,
  type Extension,
  type Range,
  type SelectionRange,
  type Text,
} from "@codemirror/state";
import { syntaxTree } from "@codemirror/language";
import type { SyntaxNode, SyntaxNodeRef } from "@lezer/common";

import type { Mode } from "../types";
import { safeHref } from "../markdown/inline";
import { alignments, parseRow, type RowSource, type TableSource } from "../markdown/table";
import { DiagramWidget } from "./mermaid";
import {
  BulletWidget,
  CheckboxWidget,
  FenceWidget,
  FootnoteWidget,
  ImageWidget,
  NumberWidget,
  RuleWidget,
  TableWidget,
  tableCoords,
  tablePos,
  type RowStyle,
  type Span,
  type TableData,
  type TableMark,
} from "./widgets";

/** Which of the three views the editor is showing. */
export const modeFacet = Facet.define<Mode, Mode>({
  combine: (values) => values[0] ?? "live",
});

const setFocused = StateEffect.define<boolean>();

/** Whether the editor has focus. Source is only revealed while it does, so a
 * freshly opened document reads cleanly instead of showing `# ` on line one. */
export const focusField = StateField.define<boolean>({
  create: () => false,
  update(value, tr) {
    for (const effect of tr.effects) if (effect.is(setFocused)) value = effect.value;
    return value;
  },
});

/**
 * Tell the state whether the editor has focus, where it doesn't know.
 * CodeMirror reports focus when it changes, and a state given to a view
 * that has it already (`setState`) starts out thinking it hasn't.
 */
export function noteFocus(view: EditorView) {
  const focused = view.hasFocus;
  if (view.state.field(focusField, false) === !focused) view.dispatch({ effects: setFocused.of(focused) });
}

const hide = Decoration.replace({});
const mark = (className: string, attributes?: Record<string, string>) =>
  Decoration.mark({ class: className, attributes });

const syntaxMark = mark("cm-md-syntax");

/**
 * Turns an image's source as written in the document into something the web
 * view may load, or `null` to leave the image as text. The app only resolves
 * files inside the project; nothing is fetched from the network.
 */
export const imageResolver = Facet.define<(src: string) => string | null>();

/** Decides what the selection reveals. */
class Reveal {
  private readonly active: boolean;
  /** Every stretch found to be revealed, as it was asked about. */
  readonly shown: Array<[from: number, to: number]> = [];
  constructor(private readonly state: EditorState) {
    this.active = state.facet(modeFacet) === "live" && state.field(focusField);
  }
  /** The selection touches `[from, to]`. */
  range(from: number, to: number): boolean {
    if (!this.active) return false;
    const touched = this.state.selection.ranges.some((r) => r.from <= to && r.to >= from);
    if (touched) this.shown.push([from, to]);
    return touched;
  }
  /** A selection of some length touches `[from, to]`, and isn't one that
   * `inside` says is shown where it is. A cursor alone doesn't count. */
  selected(from: number, to: number, inside: (range: SelectionRange) => boolean): boolean {
    if (!this.active) return false;
    const touched = this.state.selection.ranges.some((r) => !r.empty && r.from <= to && r.to >= from && !inside(r));
    if (touched) this.shown.push([from, to]);
    return touched;
  }
  /** The selection touches the line containing `pos`. */
  line(pos: number): boolean {
    if (!this.active) return false;
    const line = this.state.doc.lineAt(pos);
    return this.range(line.from, line.to);
  }
}

/** Per-line layout gathered during the walk and emitted once per line. */
interface LineInfo {
  classes: string[];
  /** Nesting depth of the list item this line belongs to (0 = none). */
  list: number;
  /** First line of its list item: the marker hangs in the indent. */
  hang: boolean;
  /** Columns of source indentation the item's content starts at. */
  indent: number;
  quote: number;
  code: boolean;
}

function isSpace(ch: string) {
  return ch === " " || ch === "\t";
}

function listDepth(node: SyntaxNode): number {
  let depth = 0;
  for (let n: SyntaxNode | null = node; n; n = n.parent) {
    if (n.name === "BulletList" || n.name === "OrderedList") depth++;
  }
  return depth;
}

function buildInline(view: EditorView): { decorations: DecorationSet; atomic: DecorationSet } {
  const { state } = view;
  const mode = state.facet(modeFacet);
  if (mode === "source") return { decorations: Decoration.none, atomic: Decoration.none };

  const doc = state.doc;
  const reveal = new Reveal(state);
  const editable = mode === "live";
  const out: Range<Decoration>[] = [];
  const hidden: Range<Decoration>[] = [];
  const lines = new Map<number, LineInfo>();

  const lineInfo = (from: number): LineInfo => {
    let info = lines.get(from);
    if (!info) {
      info = { classes: [], list: 0, hang: false, indent: 0, quote: 0, code: false };
      lines.set(from, info);
    }
    return info;
  };
  const addClass = (pos: number, className: string) => {
    lineInfo(doc.lineAt(pos).from).classes.push(className);
  };
  const conceal = (from: number, to: number, decoration: Decoration = hide) => {
    if (to <= from) return;
    const range = decoration.range(from, to);
    out.push(range);
    hidden.push(range);
  };
  const style = (from: number, to: number, decoration: Decoration) => {
    if (to > from) out.push(decoration.range(from, to));
  };
  const text = (from: number, to: number) => doc.sliceString(from, to);

  for (const visible of view.visibleRanges) {
    const eachLine = (from: number, to: number, f: (lineFrom: number, index: number) => void) => {
      const first = doc.lineAt(from).number;
      const start = Math.max(first, doc.lineAt(Math.max(from, visible.from)).number);
      const end = doc.lineAt(Math.min(to, visible.to)).number;
      for (let n = start; n <= end; n++) f(doc.line(n).from, n - first);
    };

    syntaxTree(state).iterate({
      from: visible.from,
      to: visible.to,
      enter(node: SyntaxNodeRef) {
        const { name, from, to } = node;

        // ── Frontmatter ────────────────────────────────────────────────────
        // Shown as a block of YAML, the way a fenced code block is. What is
        // inside it is YAML, not markdown: nothing below applies to it.
        if (name === "Frontmatter") {
          const fences = node.node.getChildren("DashLine");
          const open = fences[0];
          const close = fences.length > 1 ? fences[fences.length - 1] : null;
          if (!open || !close) return false;
          // A fence's node takes in its line break; the block ends with the
          // closing fence's line, not the one after.
          const firstLine = doc.lineAt(open.from);
          const lastLine = doc.lineAt(close.from);
          eachLine(firstLine.from, lastLine.to, (lineFrom) => {
            const line = lineInfo(lineFrom);
            line.code = true;
            line.classes.push("cm-md-code cm-md-frontmatter");
            if (lineFrom === firstLine.from) line.classes.push("cm-md-code-first");
            if (lineFrom === lastLine.from) line.classes.push("cm-md-code-last");
          });
          if (reveal.range(firstLine.from, lastLine.to)) {
            style(firstLine.from, firstLine.to, syntaxMark);
            style(lastLine.from, lastLine.to, syntaxMark);
          } else {
            addClass(firstLine.from, "cm-md-fence");
            conceal(
              firstLine.from,
              firstLine.to,
              Decoration.replace({ widget: new FenceWidget("frontmatter") }),
            );
            addClass(lastLine.from, "cm-md-fence");
            conceal(lastLine.from, lastLine.to);
          }
          return false;
        }

        // ── Headings ───────────────────────────────────────────────────────
        const atx = /^ATXHeading(\d)$/.exec(name);
        if (atx) {
          addClass(from, `cm-md-h cm-md-h${atx[1]}`);
          return;
        }
        const setext = /^SetextHeading(\d)$/.exec(name);
        if (setext) {
          const underline = node.node.getChild("HeaderMark");
          eachLine(from, to, (lineFrom) => {
            if (!underline || lineFrom < doc.lineAt(underline.from).from) {
              lineInfo(lineFrom).classes.push(`cm-md-h cm-md-h${setext[1]}`);
            }
          });
          return;
        }

        switch (name) {
          case "HeaderMark": {
            const parent = node.node.parent;
            if (!parent || !parent.name.startsWith("ATXHeading")) {
              style(from, to, syntaxMark);
              return;
            }
            if (reveal.line(from)) {
              style(from, to, mark("cm-md-syntax cm-md-heading-mark"));
            } else if (from === parent.from) {
              // Opening run of #s, plus the space after it.
              let end = to;
              while (end < parent.to && isSpace(text(end, end + 1))) end++;
              conceal(from, end);
            } else {
              // Closing run (`## Title ##`), plus the space before it.
              let start = from;
              while (start > parent.from && isSpace(text(start - 1, start))) start--;
              conceal(start, to);
            }
            return;
          }

          // ── Block quotes ─────────────────────────────────────────────────
          case "Blockquote": {
            // A one-line quote straight under the title is the document's
            // status line ("Draft · Target: Q1"); the designs set it as a
            // quiet caption rather than a quotation.
            const parent = node.node.parent;
            const previous = node.node.prevSibling;
            const lede =
              parent?.name === "Document" &&
              previous?.name === "ATXHeading1" &&
              previous.prevSibling === null &&
              doc.lineAt(from).number === doc.lineAt(to).number;
            eachLine(from, to, (lineFrom) => {
              const info = lineInfo(lineFrom);
              if (lede) info.classes.push("cm-md-lede");
              else info.quote++;
            });
            return;
          }
          case "QuoteMark": {
            if (reveal.line(from)) style(from, to, syntaxMark);
            else conceal(from, isSpace(text(to, to + 1)) ? to + 1 : to);
            return;
          }

          // ── Lists ────────────────────────────────────────────────────────
          case "ListItem": {
            const depth = listDepth(node.node);
            const listMark = node.node.getChild("ListMark");
            let indent = 0;
            if (listMark) {
              const line = doc.lineAt(listMark.from);
              let content = listMark.to;
              while (content < line.to && isSpace(text(content, content + 1))) content++;
              indent = content - line.from;
            }
            eachLine(from, to, (lineFrom) => {
              const info = lineInfo(lineFrom);
              // Nested items are entered later and overwrite their own lines.
              info.list = depth;
              info.indent = indent;
              info.hang = false;
            });
            return;
          }
          case "ListMark": {
            const item = node.node.parent;
            if (!item || item.name !== "ListItem") return;
            const line = doc.lineAt(from);
            const depth = listDepth(item);
            const ordered = item.parent?.name === "OrderedList";
            const task = node.node.nextSibling?.name === "Task" ? node.node.nextSibling : null;
            const taskMarker = task?.getChild("TaskMarker") ?? null;

            let prefixFrom = from;
            while (prefixFrom > line.from && isSpace(text(prefixFrom - 1, prefixFrom))) prefixFrom--;
            let contentFrom = taskMarker ? taskMarker.to : to;
            while (contentFrom < line.to && isSpace(text(contentFrom, contentFrom + 1))) contentFrom++;

            const info = lineInfo(line.from);
            info.list = depth;
            info.hang = true;
            info.classes.push("cm-md-li");

            if (reveal.line(from)) {
              // Keep the raw marker in a box as wide as the rendered one so
              // the text doesn't shift sideways when the cursor arrives.
              style(prefixFrom, contentFrom, mark("cm-md-marker-raw"));
              style(from, to, syntaxMark);
              if (taskMarker) style(taskMarker.from, taskMarker.to, syntaxMark);
            } else if (taskMarker) {
              const checked = /[xX]/.test(text(taskMarker.from + 1, taskMarker.to - 1));
              if (checked) info.classes.push("cm-md-task-done");
              conceal(
                prefixFrom,
                contentFrom,
                Decoration.replace({
                  widget: new CheckboxWidget(checked, taskMarker.from, editable),
                }),
              );
            } else if (ordered) {
              conceal(
                prefixFrom,
                contentFrom,
                Decoration.replace({ widget: new NumberWidget(text(from, to)) }),
              );
            } else {
              conceal(
                prefixFrom,
                contentFrom,
                Decoration.replace({ widget: new BulletWidget(depth) }),
              );
            }
            return;
          }

          // ── Code ─────────────────────────────────────────────────────────
          case "FencedCode": {
            // A diagram is drawn by `blockField` in place of these lines,
            // unless its source is on show: then it is a code block like
            // any other, with the diagram under it.
            const diagram = diagramBlock(doc, node.node);
            if (diagram && !diagramShown(state, diagram, reveal)) {
              eachLine(from, to, (lineFrom) => (lineInfo(lineFrom).code = true));
              return false;
            }
            const marks = node.node.getChildren("CodeMark");
            const info = node.node.getChild("CodeInfo");
            const open = marks[0];
            const close = marks.length > 1 ? marks[marks.length - 1] : null;
            const shown = reveal.range(diagram?.from ?? from, diagram?.to ?? to);
            const firstLine = doc.lineAt(from).from;
            const lastLine = doc.lineAt(to).from;

            eachLine(from, to, (lineFrom) => {
              const line = lineInfo(lineFrom);
              line.code = true;
              line.classes.push("cm-md-code");
              if (lineFrom === firstLine) line.classes.push("cm-md-code-first");
              if (lineFrom === lastLine) line.classes.push("cm-md-code-last");
            });

            if (shown) {
              if (open) style(open.from, doc.lineAt(open.from).to, syntaxMark);
              if (close) style(close.from, close.to, syntaxMark);
            } else {
              if (open) {
                const lang = info ? text(info.from, info.to) : "";
                addClass(open.from, "cm-md-fence");
                conceal(
                  open.from,
                  doc.lineAt(open.from).to,
                  Decoration.replace({ widget: new FenceWidget(lang) }),
                );
              }
              if (close && close.from > (open?.to ?? from)) {
                addClass(close.from, "cm-md-fence");
                conceal(close.from, close.to);
              }
            }
            return;
          }
          case "CodeBlock": {
            eachLine(from, to, (lineFrom) => {
              const line = lineInfo(lineFrom);
              line.code = true;
              line.classes.push("cm-md-code");
            });
            return;
          }
          case "InlineCode":
            style(from, to, mark("cm-md-code-inline"));
            return;
          case "CodeMark": {
            const parent = node.node.parent;
            if (!parent || parent.name !== "InlineCode") return;
            if (reveal.range(parent.from, parent.to)) style(from, to, syntaxMark);
            else conceal(from, to);
            return;
          }

          // ── Emphasis ─────────────────────────────────────────────────────
          case "Emphasis":
            style(from, to, mark("cm-md-em"));
            return;
          case "StrongEmphasis":
            style(from, to, mark("cm-md-strong"));
            return;
          case "Strikethrough":
            style(from, to, mark("cm-md-strike"));
            return;
          case "EmphasisMark":
          case "StrikethroughMark": {
            const parent = node.node.parent;
            if (parent && reveal.range(parent.from, parent.to)) style(from, to, syntaxMark);
            else conceal(from, to);
            return;
          }

          // ── Links ────────────────────────────────────────────────────────
          case "Link": {
            const marks = node.node.getChildren("LinkMark");
            const open = marks[0];
            const close = marks[1];
            if (!open || !close || close.from <= open.to) return;
            const url = node.node.getChild("URL");
            // `[text]` on its own is only a link if a definition for it
            // exists somewhere, which the parser doesn't check. Far more
            // often it is just brackets ("[TODO]", "items[0]"): leave it be.
            if (!url && !node.node.getChild("LinkLabel")) return;
            const href = url ? safeHref(text(url.from, url.to)) : null;
            const attributes = href ? { "data-href": href } : undefined;
            style(open.to, close.from, mark("cm-md-link", attributes));
            if (!reveal.range(from, to)) {
              conceal(from, open.to);
              conceal(close.from, to);
            }
            return;
          }
          case "Autolink": {
            if (reveal.range(from, to)) return;
            for (const m of node.node.getChildren("LinkMark")) conceal(m.from, m.to);
            return;
          }
          case "URL": {
            const parent = node.node.parent?.name;
            if (parent === "Link" || parent === "Image" || parent === "LinkReference") {
              style(from, to, mark("cm-md-syntax cm-md-url"));
            } else {
              const href = safeHref(text(from, to));
              style(from, to, mark("cm-md-link", href ? { "data-href": href } : undefined));
            }
            return;
          }
          case "Image": {
            if (reveal.range(from, to)) return;
            const url = node.node.getChild("URL");
            const marks = node.node.getChildren("LinkMark");
            const resolve = state.facet(imageResolver)[0];
            const src = url && resolve ? resolve(text(url.from, url.to)) : null;
            if (!src) return;
            const alt = marks.length > 1 ? text(marks[0].to, marks[1].from) : "";
            conceal(from, to, Decoration.replace({ widget: new ImageWidget(src, alt) }));
            return false;
          }
          case "FootnoteReference": {
            if (reveal.range(from, to)) style(from, to, syntaxMark);
            else conceal(from, to, Decoration.replace({ widget: new FootnoteWidget(text(from + 2, to - 1), false) }));
            return;
          }
          case "FootnoteDefinitionMark": {
            addClass(from, "cm-md-footnote");
            if (reveal.line(from)) style(from, to, syntaxMark);
            else conceal(from, to, Decoration.replace({ widget: new FootnoteWidget(text(from + 2, to - 2), true) }));
            return;
          }
          case "LinkMark":
          case "LinkTitle":
          case "LinkLabel": {
            const parent = node.node.parent;
            const bare =
              parent?.name === "Link" && !parent.getChild("URL") && !parent.getChild("LinkLabel");
            if (!bare) style(from, to, syntaxMark);
            return;
          }

          // ── Everything else ──────────────────────────────────────────────
          case "HorizontalRule": {
            if (reveal.line(from)) style(from, to, syntaxMark);
            else conceal(from, to, Decoration.replace({ widget: new RuleWidget() }));
            return;
          }
          case "Escape": {
            if (!reveal.range(from, to)) conceal(from, from + 1);
            else style(from, from + 1, syntaxMark);
            return;
          }
          case "HTMLTag":
          case "HTMLBlock":
          case "Comment":
          case "CommentBlock":
          case "ProcessingInstruction":
          case "ProcessingInstructionBlock":
            style(from, to, mark("cm-md-html"));
            return false;
          case "Table": {
            // Rendered by `blockField` unless its source is on show, in which
            // case the source rows show in a fixed-width face so they line up.
            if (tableShowsSource(state, reveal, node.node, doc.lineAt(from).from, doc.lineAt(to).to)) {
              eachLine(from, to, (lineFrom) => lineInfo(lineFrom).classes.push("cm-md-table-source"));
            }
            return false;
          }
        }
        return;
      },
    });

    // Blank lines carry the vertical rhythm: a full paragraph gap normally,
    // a tighter one directly under a heading.
    for (let pos = visible.from; pos <= visible.to; ) {
      const line = doc.lineAt(pos);
      if (line.length === 0 && !lines.get(line.from)?.code) {
        const previous = line.number > 1 ? lines.get(doc.line(line.number - 1).from) : undefined;
        const afterHeading = previous?.classes.some((c) => c.startsWith("cm-md-h "));
        lineInfo(line.from).classes.push(afterHeading ? "cm-md-gap-tight" : "cm-md-gap");
      }
      pos = line.to + 1;
    }
  }

  // Lines showing their source say so (see `.cm-md-shown` in editor.css).
  // Only those on screen: a long code block is one stretch.
  const shown = new Set<number>();
  for (const [from, to] of reveal.shown) {
    const first = Math.max(from, view.viewport.from);
    const last = Math.min(to, view.viewport.to);
    for (let pos = first; pos <= last; ) {
      const line = doc.lineAt(pos);
      shown.add(line.from);
      lineInfo(line.from);
      pos = line.to + 1;
    }
  }

  for (const [from, info] of lines) {
    const line = doc.lineAt(from);
    const vars: string[] = [];
    if (shown.has(from)) info.classes.push("cm-md-shown");
    const pad = info.list * LIST_INDENT + info.quote * QUOTE_INDENT;
    if (pad) vars.push(`--md-pad:${pad}`);
    if (info.hang) vars.push(`--md-hang:${LIST_INDENT}`);
    if (info.quote) info.classes.push("cm-md-quote");

    // Continuation lines of a list item: drop the source indentation that
    // only exists to keep them inside the item. Code keeps anything beyond
    // it, since that part is the code's own.
    if (info.list && !info.hang && line.length && !reveal.line(from)) {
      let end = line.from;
      const limit = Math.min(line.to, line.from + info.indent);
      while (end < limit && isSpace(text(end, end + 1))) end++;
      conceal(line.from, end);
    }

    if (info.classes.length || vars.length) {
      out.push(
        Decoration.line({
          class: info.classes.join(" ") || undefined,
          attributes: vars.length ? { style: vars.join(";") } : undefined,
        }).range(from),
      );
    }
  }

  return {
    decorations: Decoration.set(out, true),
    atomic: Decoration.set(hidden, true),
  };
}

/** Indents, in multiples of the reading size. Mirrored in editor.css. */
const LIST_INDENT = 1.3;
const QUOTE_INDENT = 1.1;

const inlinePlugin = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet;
    atomic: DecorationSet;

    constructor(view: EditorView) {
      ({ decorations: this.decorations, atomic: this.atomic } = buildInline(view));
    }

    update(update: ViewUpdate) {
      const { state, startState } = update;
      if (
        update.docChanged ||
        update.viewportChanged ||
        update.selectionSet ||
        syntaxTree(startState) !== syntaxTree(state) ||
        startState.facet(modeFacet) !== state.facet(modeFacet) ||
        startState.field(focusField) !== state.field(focusField)
      ) {
        ({ decorations: this.decorations, atomic: this.atomic } = buildInline(update.view));
      }
    }
  },
  {
    decorations: (plugin) => plugin.decorations,
    // Let the cursor step over hidden syntax instead of into it.
    provide: (plugin) =>
      EditorView.atomicRanges.of((view) => view.plugin(plugin)?.atomic ?? Decoration.none),
  },
);

// ── Tables and diagrams ─────────────────────────────────────────────────────
// Block widgets change the document's vertical layout, so CodeMirror requires
// them to come from state rather than from a view plugin.

/** Lets a diff view mark the rows of a rendered table, which line and mark
 * decorations can't reach. Called with each row's extent in the document,
 * and whether it is the table's first row. */
export const tableRowStyle =
  Facet.define<(from: number, to: number, first: boolean, state: EditorState) => RowStyle | null>();

/**
 * Marks to draw on the text of a rendered table as they are drawn on the
 * text of a line, which a table stands in place of: a thread's highlight.
 * Each needs a class.
 */
export const tableMarks = Facet.define<DecorationSet>();

/** How a table is typed into where it is drawn (spec 013). */
export interface TableEditing {
  /** A selection inside one cell is shown in that cell, by what the cell
   * is typed in. Not with vim keys, whose visual mode selects with the
   * keyboard in the document: the table shows its source for that. */
  inCell: boolean;
}

/**
 * Says that tables are typed into where they are drawn, which they are in
 * Edit: a table then stays drawn with the cursor in it, and shows its source
 * only for a selection that takes in more than the inside of one cell.
 * Without this a table shows its source whenever the selection touches it.
 */
export const tableEditing = Facet.define<TableEditing, TableEditing | null>({
  combine: (values) => values[0] ?? null,
});

/** Ask for the tables to be drawn again, when what `tableRowStyle` would say
 * has changed without anything this module can see having changed. Diagrams
 * are looked at again too, for what `diagramSource` would say. */
export const restyleTables = StateEffect.define<null>();

/** A stretch of the document. */
interface Stretch {
  from: number;
  to: number;
}

/**
 * Lets a view that marks up the text keep a diagram's source on show: a
 * review, where what changed is the source. Called with the extent of a
 * diagram's block. Null leaves the diagram drawn in place of its source.
 * Otherwise the source stays, with the diagram under it, drawn without the
 * stretches in `without`: what a redline shows struck out.
 */
export const diagramSource =
  Facet.define<(from: number, to: number, state: EditorState) => { without: readonly Stretch[] } | null>();

/** A fenced block that is a diagram: its lines, and what they say to draw. */
interface DiagramBlock extends Stretch {
  /** The text between the fences, a stretch for each line of it. */
  lines: Stretch[];
  /** The lines the fences are on. */
  fences: [Stretch, Stretch];
}

/**
 * The diagram a fenced block holds, if it holds one: marked `mermaid`,
 * closed, and not empty. One still being typed has no closing fence, and
 * takes in the rest of the document until it does.
 */
function diagramBlock(doc: Text, node: SyntaxNode): DiagramBlock | null {
  const info = node.getChild("CodeInfo");
  if (!info || !/^mermaid(\s|$)/i.test(doc.sliceString(info.from, info.to))) return null;
  const marks = node.getChildren("CodeMark");
  const first = doc.lineAt(node.from);
  const last = doc.lineAt(node.to);
  if (marks.length < 2 || last.number === first.number) return null;
  // Sharing its line with something that isn't its own indentation or a
  // quote's mark (`- ```mermaid`): drawn in its place, that would go too.
  if (/[^\s>]/.test(doc.sliceString(first.from, node.from))) return null;

  // The text comes in pieces, without the indentation or quote marks of
  // whatever the block is inside: a line or several, and a piece that isn't
  // the last ends with its line's break.
  const lines: Stretch[] = [];
  let blank = true;
  for (const piece of node.getChildren("CodeText")) {
    const parts = doc.sliceString(piece.from, piece.to).split("\n");
    if (parts.length > 1 && parts[parts.length - 1] === "") parts.pop();
    let at = piece.from;
    for (const part of parts) {
      lines.push({ from: at, to: at + part.length });
      if (part.trim()) blank = false;
      at += part.length + 1;
    }
  }
  if (blank) return null;
  return { from: first.from, to: last.to, lines, fences: [first, last] };
}

const touches = (a: Stretch, b: Stretch) => a.from <= b.to && a.to >= b.from;

/** A diagram's source, less the stretches in `without`. A line that is
 * wholly among them goes with its line break; one that was empty stays. */
function diagramText(doc: Text, block: DiagramBlock, without: readonly Stretch[] = []): string {
  // With a fence struck out or put in, what is left isn't this block.
  if (without.some((gone) => block.fences.some((fence) => touches(gone, fence)))) return "";
  const gaps = [...without].sort((a, b) => a.from - b.from);
  const out: string[] = [];
  for (const line of block.lines) {
    let text = "";
    let at = line.from;
    for (const gone of gaps) {
      if (gone.to <= at || gone.from >= line.to) continue;
      text += doc.sliceString(at, Math.max(at, gone.from));
      at = Math.max(at, Math.min(gone.to, line.to));
    }
    text += doc.sliceString(at, line.to);
    if (text || line.from === line.to) out.push(text);
  }
  return out.join("\n");
}

/**
 * Whether a diagram's source is on show: where the selection is, in Live,
 * or where a review says. If it is, what to draw under it.
 */
function diagramShown(state: EditorState, block: DiagramBlock, reveal: Reveal): { draw: string } | null {
  for (const source of state.facet(diagramSource)) {
    const found = source(block.from, block.to, state);
    if (found) return { draw: diagramText(state.doc, block, found.without) };
  }
  return reveal.range(block.from, block.to) ? { draw: diagramText(state.doc, block) } : null;
}

/** The lines of the table at `pos`, if there is one. */
function tableLines(state: EditorState, pos: number): Stretch | null {
  const line = state.doc.lineAt(pos);
  let found: Stretch | null = null;
  syntaxTree(state).iterate({
    from: line.from,
    to: line.to,
    enter(node) {
      if (found) return false;
      if (node.name !== "Table") return;
      const lines = { from: state.doc.lineAt(node.from).from, to: state.doc.lineAt(node.to).to };
      if (pos >= lines.from && pos <= lines.to) found = lines;
      return false;
    },
  });
  return found;
}

/**
 * The table that is being written by hand, as markdown: where it starts.
 * A few lines become a table part of the way through the row of dashes,
 * with the cursor in them. Drawn then, the rest of the dashes would be
 * typed into a cell. So a table that comes to be round the cursor keeps
 * its source on show until the cursor leaves it, as every table did before
 * they were typed into as drawn.
 */
const writing = StateField.define<number | null>({
  create: () => null,
  update(value, tr) {
    const { state } = tr;
    if (!state.facet(tableEditing)) return null;
    const { main } = state.selection;
    if (value !== null) {
      const lines = tableLines(state, tr.changes.mapPos(value, -1));
      return lines && main.from >= lines.from && main.to <= lines.to ? lines.from : null;
    }
    if (!tr.docChanged || !main.empty) return null;
    // Not a change made in a table that was drawn: that is its cell's.
    const { head } = tr.startState.selection.main;
    let drawn = false;
    tr.startState.field(blockField, false)?.between(head, head, (_from, _to, { spec }) => {
      if (spec.widget instanceof TableWidget) drawn = true;
    });
    return drawn ? null : (tableLines(state, main.head)?.from ?? null);
  },
});

/** A table as it is written: its rows, and where each is in the document. */
function tableSource(doc: Text, table: SyntaxNode): TableSource | null {
  const header = table.getChild("TableHeader");
  // The delimiter row (`|---|:-:|`) is the Table's own TableDelimiter child.
  let delimiter: SyntaxNode | null = null;
  for (let child = table.firstChild; child && !delimiter; child = child.nextSibling) {
    if (child.name === "TableDelimiter") delimiter = child;
  }
  if (!header || !delimiter) return null;
  // A row starts after the marks of the list or quote the table is in.
  const row = (node: SyntaxNode): RowSource => {
    const line = doc.lineAt(node.from);
    return { from: node.from, text: doc.sliceString(node.from, line.to), prefix: doc.sliceString(line.from, node.from) };
  };
  return { header: row(header), delimiter: row(delimiter), rows: table.getChildren("TableRow").map(row) };
}

/** Where the text of each cell of a row is in the document. */
const cellsOf = (row: RowSource): Stretch[] =>
  parseRow(row.text).cells.map((cell) => ({ from: row.from + cell.textFrom, to: row.from + cell.textTo }));

/**
 * Whether a table shows its source in place of itself. Where tables are
 * typed into as drawn (`tableEditing`), only for a selection that isn't
 * shown in a cell. Otherwise whenever the selection touches it.
 */
function tableShowsSource(state: EditorState, reveal: Reveal, table: SyntaxNode, from: number, to: number): boolean {
  const editing = state.facet(tableEditing);
  if (!editing || state.field(writing, false) === from) return reveal.range(from, to);
  let cells: Stretch[] | null = null;
  return reveal.selected(from, to, (range) => {
    if (!editing.inCell) return false;
    if (!cells) {
      const source = tableSource(state.doc, table);
      cells = source ? [source.header, ...source.rows].flatMap(cellsOf) : [];
    }
    return cells.some((cell) => cell.from <= range.from && range.to <= cell.to);
  });
}

/**
 * What a table says, read from where its first line starts (`from`), which
 * is where the widget that draws it starts. A table in a list or a quote
 * has their marks before it on that line.
 */
function readTable(state: EditorState, table: SyntaxNode, from: number, to: number): TableData | null {
  const doc = state.doc;
  const source = tableSource(doc, table);
  const header = table.getChild("TableHeader");
  if (!source || !header) return null;
  // A row's cells, an empty one included: two pipes with nothing between
  // them, which has no node of its own.
  const cells = (row: RowSource): Span[] => cellsOf(row).map((cell) => ({ from: cell.from - from, to: cell.to - from }));
  const align = alignments(source.delimiter.text);

  const rows = table.getChildren("TableRow");
  const stylers = state.facet(tableRowStyle);
  const styles = stylers.length
    ? [header, ...rows].map((row) => {
        for (const style of stylers) {
          const found = style(row.from, row.to, row === header, state);
          if (found) return found;
        }
        return null;
      })
    : [];

  const marks: TableMark[] = [];
  for (const set of state.facet(tableMarks)) {
    set.between(from, to, (start, end, { spec }) => {
      if (typeof spec.class !== "string" || end <= from || start >= to) return;
      marks.push({ from: start - from, to: end - from, class: spec.class, attributes: spec.attributes });
    });
  }

  return {
    source: doc.sliceString(from, to),
    align,
    header: cells(source.header),
    rows: source.rows.map(cells),
    styles: styles.some(Boolean) ? styles : undefined,
    marks: marks.length ? marks : undefined,
    select: state.facet(modeFacet) === "read",
    edit: state.facet(tableEditing) !== null,
  };
}

function buildBlocks(state: EditorState): DecorationSet {
  if (state.facet(modeFacet) === "source") return Decoration.none;
  const reveal = new Reveal(state);
  const doc = state.doc;
  const out: Range<Decoration>[] = [];

  syntaxTree(state).iterate({
    enter(node) {
      if (node.name === "FencedCode") {
        const block = diagramBlock(doc, node.node);
        if (!block) return false;
        const shown = diagramShown(state, block, reveal);
        if (!shown) {
          const widget = new DiagramWidget(diagramText(doc, block), false);
          out.push(Decoration.replace({ widget, block: true }).range(block.from, block.to));
        } else if (shown.draw.trim()) {
          const widget = new DiagramWidget(shown.draw, true);
          out.push(Decoration.widget({ widget, block: true, side: 1 }).range(block.to));
        }
        return false;
      }
      if (node.name === "Table") {
        const from = doc.lineAt(node.from).from;
        const to = doc.lineAt(node.to).to;
        const data = tableShowsSource(state, reveal, node.node, from, to)
          ? null
          : readTable(state, node.node, from, to);
        if (data) {
          out.push(
            Decoration.replace({ widget: new TableWidget(data), block: true }).range(from, to),
          );
        }
        return false;
      }
      // Both only occur at block level; don't descend into inline content.
      return (
        node.name === "Document" ||
        node.name === "Blockquote" ||
        node.name === "BulletList" ||
        node.name === "OrderedList" ||
        node.name === "ListItem"
      );
    },
  });
  return Decoration.set(out, true);
}

const blockField = StateField.define<DecorationSet>({
  create: buildBlocks,
  update(value, tr) {
    if (
      tr.docChanged ||
      tr.selection ||
      syntaxTree(tr.startState) !== syntaxTree(tr.state) ||
      tr.startState.facet(modeFacet) !== tr.state.facet(modeFacet) ||
      tr.startState.facet(tableRowStyle) !== tr.state.facet(tableRowStyle) ||
      tr.startState.facet(tableMarks) !== tr.state.facet(tableMarks) ||
      tr.startState.facet(tableEditing) !== tr.state.facet(tableEditing) ||
      tr.startState.field(writing, false) !== tr.state.field(writing, false) ||
      tr.startState.facet(diagramSource) !== tr.state.facet(diagramSource) ||
      tr.effects.some((e) => e.is(restyleTables)) ||
      tr.startState.field(focusField) !== tr.state.field(focusField)
    ) {
      return buildBlocks(tr.state);
    }
    return value;
  },
  provide: (field) => [
    EditorView.decorations.from(field),
    EditorView.atomicRanges.of((view) => view.state.field(field)),
  ],
});

/** A table that is drawn in place of its source. */
export interface DrawnTable extends Stretch {
  data: TableData;
}

/** The drawn tables that touch `[from, to]`, in the order they come. */
export function drawnTables(state: EditorState, from: number, to: number): DrawnTable[] {
  const out: DrawnTable[] = [];
  state.field(blockField, false)?.between(from, to, (start, end, { spec }) => {
    if (spec.widget instanceof TableWidget) out.push({ from: start, to: end, data: spec.widget.data });
  });
  return out;
}

/** The table at `pos` as it is written, drawn or not, and where it starts. */
export function writtenTable(state: EditorState, pos: number): { from: number; source: TableSource } | null {
  const line = state.doc.lineAt(pos);
  let found: { from: number; source: TableSource } | null = null;
  syntaxTree(state).iterate({
    from: line.from,
    to: line.to,
    enter(node) {
      if (found) return false;
      if (node.name !== "Table") return;
      const from = state.doc.lineAt(node.from).from;
      const source = pos >= from && pos <= state.doc.lineAt(node.to).to ? tableSource(state.doc, node.node) : null;
      if (source) found = { from, source };
      return false;
    },
  });
  return found;
}

// ── The page's selection ────────────────────────────────────────────────────
// CodeMirror's own selection can't be inside a rendered table: it takes the
// table for one thing. In Read the browser selects a table's text, and that
// selection is read from the page.

/**
 * Where the text at `pos` is drawn. As `view.coordsAtPos`, but for a place
 * in a rendered table it is where that cell's text is, not the whole table.
 */
export function coordsAtPos(view: EditorView, pos: number): { top: number; bottom: number } | null {
  return tableCoords(view, pos) ?? view.coordsAtPos(pos);
}

/**
 * Scrolling to a place in a rendered table goes to the row it is in: a
 * thread's text, when the thread is chosen in the panel. CodeMirror would
 * go to the table, and in a long one the row could be anywhere.
 */
const scrollIntoTables = EditorView.scrollHandler.of((view, range, options) => {
  const box = tableCoords(view, range.head);
  if (!box) return false;
  const scroller = view.scrollDOM;
  const frame = scroller.getBoundingClientRect();
  const toTop = box.top - frame.top - options.yMargin;
  const toBottom = box.bottom - frame.bottom + options.yMargin;
  if (options.y === "center") scroller.scrollTop += (box.top + box.bottom) / 2 - (frame.top + frame.bottom) / 2;
  else if (options.y === "start") scroller.scrollTop += toTop;
  else if (options.y === "end") scroller.scrollTop += toBottom;
  else if (toTop < 0) scroller.scrollTop += toTop;
  else if (toBottom > 0) scroller.scrollTop += toBottom;
  return true;
});

/** A stretch of the document that is selected in the page. */
export interface PageSelection extends Stretch {
  /** Where the selection is drawn, in the window. */
  box: DOMRect;
  /** It starts or ends in a rendered table, where CodeMirror can't follow. */
  inTable: boolean;
}

/** What is selected in the page, if it is some of this document. */
export function pageSelection(view: EditorView): PageSelection | null {
  const native = view.dom.ownerDocument.getSelection();
  if (!native || native.isCollapsed || !native.rangeCount) return null;
  const range = native.getRangeAt(0);
  const { contentDOM } = view;
  if (!contentDOM.contains(range.startContainer) || !contentDOM.contains(range.endContainer)) return null;
  const start = tablePos(view, range.startContainer, range.startOffset, 1);
  const end = tablePos(view, range.endContainer, range.endOffset, -1);
  const from = start ?? view.posAtDOM(range.startContainer, range.startOffset);
  const to = end ?? view.posAtDOM(range.endContainer, range.endOffset);
  // Nothing of the document: the room between two cells, say.
  if (from >= to) return null;
  return { from, to, box: range.getBoundingClientRect(), inTable: start !== null || end !== null };
}

/**
 * Copying a selection that is in a table copies the markdown it covers, as
 * copying any other selection in the document does. CodeMirror copies its
 * own selection, which isn't this one.
 */
const copyFromTables = EditorView.domEventHandlers({
  copy(event, view) {
    const selected = pageSelection(view);
    if (!selected?.inTable || !event.clipboardData) return false;
    event.clipboardData.setData("text/plain", view.state.sliceDoc(selected.from, selected.to));
    return true;
  },
});

// ── Links ───────────────────────────────────────────────────────────────────

/** Called when the reader follows a link. */
export const linkHandler = Facet.define<(href: string) => void>();

const followLinks = EditorView.domEventHandlers({
  mousedown(event, view) {
    const target = (event.target as HTMLElement | null)?.closest<HTMLElement>("[data-href]");
    const href = target?.dataset.href;
    if (!href || event.button !== 0) return false;
    // In Read mode a click follows the link. While editing, a plain click
    // places the cursor and ⌘/Ctrl-click follows.
    const reading = view.state.facet(modeFacet) === "read";
    if (!reading && !(event.metaKey || event.ctrlKey)) return false;
    event.preventDefault();
    for (const handler of view.state.facet(linkHandler)) handler(href);
    return true;
  },
});

export function livePreview(): Extension {
  return [
    focusField,
    EditorView.focusChangeEffect.of((_state, focusing) => setFocused.of(focusing)),
    inlinePlugin,
    writing,
    blockField,
    copyFromTables,
    scrollIntoTables,
    followLinks,
  ];
}
