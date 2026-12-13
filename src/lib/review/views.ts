/**
 * The three ways of looking at a comparison, each a read-only CodeMirror view
 * so that a diff is typeset exactly like the document it is about.
 */

import { EditorState, StateEffect, StateField, type Extension, type Range } from "@codemirror/state";
import { Decoration, EditorView, WidgetType } from "@codemirror/view";
import { MergeView, getChunks, unifiedMergeView } from "@codemirror/merge";

import { documentExtensions } from "../editor/setup";
import { diagramSource, linkHandler, restyleTables, tableRowStyle } from "../editor/preview";
import type { RowStyle } from "../editor/widgets";
import { authorLabel, clockTime } from "../format";
import type { FileDiff, Hunk } from "../types";
import { buildRedline, type Redline } from "./redline";

const readOnly: Extension = [EditorState.readOnly.of(true), EditorView.editable.of(false)];

export interface HunkActions {
  canKeep: boolean;
  canRevert: boolean;
  onKeep(index: number): void;
  onRevert(index: number): void;
  onFocus(index: number): void;
}

// ── Redline ──────────────────────────────────────────────────────────────────

/** Which change is the one being stepped through. */
export const focusHunk = StateEffect.define<number>();

const icon = (path: string) => {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", "0 0 20 20");
  svg.setAttribute("width", "12");
  svg.setAttribute("height", "12");
  svg.setAttribute("fill", "none");
  svg.setAttribute("stroke", "currentColor");
  svg.setAttribute("stroke-width", "2.2");
  svg.setAttribute("stroke-linecap", "round");
  svg.setAttribute("stroke-linejoin", "round");
  svg.setAttribute("aria-hidden", "true");
  for (const d of path.split("|")) {
    const p = document.createElementNS("http://www.w3.org/2000/svg", "path");
    p.setAttribute("d", d);
    svg.appendChild(p);
  }
  return svg;
};

/** The line above a change: who made it, when, and what to do about it. */
class HunkHeader extends WidgetType {
  constructor(
    readonly index: number,
    readonly hunk: Hunk,
    readonly actions: HunkActions,
  ) {
    super();
  }
  eq(other: HunkHeader) {
    return other.index === this.index && other.hunk === this.hunk;
  }
  toDOM() {
    const { hunk, actions, index } = this;
    const row = document.createElement("div");
    row.className = `rv-hunk-head rv-author-${hunk.author?.kind ?? "none"}`;

    if (hunk.author) {
      const who = document.createElement("span");
      who.className = "rv-who";
      who.textContent = authorLabel(hunk.author.kind, hunk.author.name);
      const when = document.createElement("span");
      when.className = "rv-when";
      when.textContent = clockTime(hunk.author.at);
      row.append(who, when);
    }
    const spacer = document.createElement("span");
    spacer.className = "rv-spacer";
    row.appendChild(spacer);

    const button = (label: string, cls: string, path: string, run: () => void) => {
      const b = document.createElement("button");
      b.className = cls;
      b.type = "button";
      b.append(icon(path), label);
      b.addEventListener("mousedown", (e) => e.preventDefault());
      b.addEventListener("click", run);
      row.appendChild(b);
    };
    if (actions.canRevert) {
      button("Revert", "rv-revert", "M7 5L3 9l4 4|M3 9h9a5 5 0 0 1 0 10h-2", () => actions.onRevert(index));
    }
    if (actions.canKeep) {
      button("Keep", "rv-keep", "M4 10.5l4 4 8-9", () => actions.onKeep(index));
    }
    row.addEventListener("mousedown", () => actions.onFocus(index));
    return row;
  }
  ignoreEvent() {
    return true;
  }
}

function redlineDecorations(redline: Redline, diff: FileDiff, actions: HunkActions, focused: number, doc: EditorState["doc"]) {
  const out: Range<Decoration>[] = [];
  for (const mark of redline.marks) {
    out.push(Decoration.mark({ class: mark.kind === "ins" ? "rv-ins" : "rv-del" }).range(mark.from, mark.to));
  }
  for (const span of redline.hunks) {
    const hunk = diff.hunks[span.index];
    const first = doc.lineAt(span.from);
    const last = doc.lineAt(span.to);
    out.push(
      Decoration.widget({ widget: new HunkHeader(span.index, hunk, actions), block: true, side: -1 }).range(first.from),
    );
    for (let n = first.number; n <= last.number; n++) {
      const classes = hunkLineClasses(hunk, n === first.number, n === last.number, span.index === focused);
      out.push(Decoration.line({ class: classes }).range(doc.line(n).from));
    }
  }
  return Decoration.set(out, true);
}

/** What marks a line as part of a change: the bar beside it, in its author's
 * colour, and the highlight when it is the change being looked at. */
function hunkLineClasses(hunk: Hunk, first: boolean, last: boolean, focused: boolean): string {
  const classes = ["rv-hunk", `rv-author-${hunk.author?.kind ?? "none"}`];
  if (first) classes.push("rv-hunk-first");
  if (last) classes.push("rv-hunk-last");
  if (focused) classes.push("rv-hunk-focus");
  return classes.join(" ");
}

/** The same marking for the rows of a rendered table, which stands in for
 * its lines and so never receives their decorations. */
function tableRowStyler(redline: Redline, diff: FileDiff, actions: HunkActions, focused: number) {
  return (from: number, to: number, firstRow: boolean): RowStyle | null => {
    const span = redline.hunks.find((h) => h.from <= from && from <= h.to);
    const mark = redline.marks.find((m) => m.from <= from && to <= m.to);
    if (!span && !mark) return null;
    const cell = mark ? (mark.kind === "ins" ? "rv-ins" : "rv-del") : "";
    if (!span) return { row: "", cell, table: "" };
    const isFocused = span.index === focused;
    const hunk = diff.hunks[span.index];
    // A hunk's extent runs from the start of its first line.
    const starts = from === span.from;
    return {
      row: hunkLineClasses(hunk, starts, to >= span.to, isFocused),
      cell,
      table: isFocused ? "rv-hunk-focus" : "",
      // A change that begins part-way down a table has its heading hidden
      // along with the table's lines, so the table shows it instead. One
      // that begins on the first row has it drawn above the table as usual.
      above:
        starts && !firstRow
          ? { key: `hunk-${span.index}`, dom: () => new HunkHeader(span.index, hunk, actions).toDOM() }
          : undefined,
    };
  };
}

/**
 * A diagram a change touches keeps its source on show, marked as any other
 * change is, with the diagram as it is now drawn under it: the source less
 * what is struck out. A change's extent is asked, not its marks: a blank
 * line put in or taken out has none, and its controls still need a line.
 */
function changedDiagrams(redline: Redline) {
  const within = (from: number, to: number) => (span: { from: number; to: number }) =>
    span.from <= to && span.to >= from;
  return (from: number, to: number) => {
    if (!redline.hunks.some(within(from, to))) return null;
    return { without: redline.marks.filter((m) => m.kind === "del").filter(within(from, to)) };
  };
}

export interface RedlineView {
  state: EditorState;
  redline: Redline;
}

export function redlineState(
  diff: FileDiff,
  oldText: string,
  newText: string,
  actions: HunkActions,
  onLink: (href: string) => void,
  wrapCode = true,
): RedlineView {
  const redline = buildRedline(oldText, newText, diff.hunks);
  const marking = (focused: number, doc: EditorState["doc"]) => ({
    focused,
    set: redlineDecorations(redline, diff, actions, focused, doc),
    rows: tableRowStyler(redline, diff, actions, focused),
  });
  const field = StateField.define<ReturnType<typeof marking>>({
    create: (state) => marking(-1, state.doc),
    update(value, tr) {
      for (const effect of tr.effects) {
        if (effect.is(focusHunk) && effect.value !== value.focused) {
          return marking(effect.value, tr.state.doc);
        }
      }
      return value;
    },
    provide: (f) => [
      EditorView.decorations.from(f, (v) => v.set),
      tableRowStyle.from(f, (v) => v.rows),
    ],
  });
  const state = EditorState.create({
    doc: redline.text,
    extensions: [
      documentExtensions("read", true, false, wrapCode),
      readOnly,
      field,
      diagramSource.of(changedDiagrams(redline)),
      linkHandler.of(onLink),
      EditorView.contentAttributes.of({ "aria-label": "Changes, shown inline" }),
    ],
  });
  return { state, redline };
}

/** Scroll a change into view and mark it as the focused one. */
export function showHunk(view: EditorView, redline: Redline, index: number) {
  const span = redline.hunks.find((h) => h.index === index);
  if (!span) return;
  view.dispatch({
    effects: [focusHunk.of(index), EditorView.scrollIntoView(span.from, { y: "start", yMargin: 96 })],
  });
}

// ── Source ───────────────────────────────────────────────────────────────────

/** A unified line diff of the raw markdown. */
export function sourceDiffState(oldText: string, newText: string): EditorState {
  return EditorState.create({
    doc: newText,
    extensions: [
      documentExtensions("source"),
      readOnly,
      unifiedMergeView({
        original: oldText,
        mergeControls: false,
        highlightChanges: true,
        gutter: false,
        syntaxHighlightDeletions: true,
      }),
      EditorView.contentAttributes.of({ "aria-label": "Changes, as source" }),
    ],
  });
}

// ── Side by side ─────────────────────────────────────────────────────────────

/**
 * The engine hunk a merge-view chunk corresponds to. The two are computed
 * separately and usually coincide; where they don't, the hunk that overlaps
 * the chunk's lines is the one the reader is pointing at.
 */
function hunkForChunk(view: MergeView, chunkIndex: number, hunks: readonly Hunk[]): number {
  const chunk = view.chunks[chunkIndex];
  if (!chunk) return -1;
  const doc = view.b.state.doc;
  const first = doc.lineAt(Math.min(chunk.fromB, doc.length)).number - 1;
  const last = chunk.toB > chunk.fromB ? doc.lineAt(Math.min(chunk.toB - 1, doc.length)).number - 1 : first;
  return hunks.findIndex((h) =>
    h.newLines ? h.newStart <= last && h.newStart + h.newLines > first : h.newStart >= first && h.newStart <= last + 1,
  );
}

export function splitView(
  parent: HTMLElement,
  oldText: string,
  newText: string,
  hunks: readonly Hunk[],
  actions: HunkActions,
  wrapCode = true,
): MergeView {
  // Changed lines are shaded by the merge view; a rendered table stands in
  // for its lines, so its rows are shaded here.
  const changedRows = (which: "a" | "b") =>
    tableRowStyle.of((from, _to, _first, state) => {
      const chunks = getChunks(state)?.chunks ?? [];
      const changed = chunks.some((c) =>
        which === "a" ? c.fromA <= from && from < c.endA : c.fromB <= from && from < c.endB,
      );
      return changed ? { row: "rv-row-changed", cell: "", table: "rv-table-changed" } : null;
    });
  // A changed diagram shows its source on each side, shaded as changed lines
  // are, with that side's diagram under it.
  const changedDiagram = (which: "a" | "b") =>
    diagramSource.of((from, to, state) => {
      const chunks = getChunks(state)?.chunks ?? [];
      const changed = chunks.some((c) => {
        const [start, end] = which === "a" ? [c.fromA, c.endA] : [c.fromB, c.endB];
        // Lines the other side has and this one hasn't are a point here:
        // inside the block it counts, at the block's first line it is
        // something put in above it.
        return end > start ? start <= to && end >= from : start > from && start <= to;
      });
      return changed ? { without: [] } : null;
    });
  const side = (label: string, which: "a" | "b"): Extension => [
    documentExtensions("read", false, false, wrapCode),
    readOnly,
    changedRows(which),
    changedDiagram(which),
    EditorView.contentAttributes.of({ "aria-label": label }),
  ];
  const withControls = actions.canKeep || actions.canRevert;

  // The merge view places one control per change between the two sides and
  // tags it with the change's index. Ours asks the engine to act instead of
  // editing the right-hand side in place.
  const control = () => {
    const box = document.createElement("div");
    box.className = "rv-gutter-control";
    const button = (label: string, cls: string, path: string, run: (index: number) => void) => {
      const b = document.createElement("button");
      b.type = "button";
      b.className = cls;
      b.title = label;
      b.setAttribute("aria-label", label);
      b.appendChild(icon(path));
      // Stop the merge view's own handler, which would apply the revert
      // locally without saving it.
      b.addEventListener("mousedown", (e) => {
        e.preventDefault();
        e.stopPropagation();
      });
      b.addEventListener("click", () => {
        const index = hunkForChunk(view, Number(box.dataset.chunk), hunks);
        if (index !== -1) run(index);
      });
      box.appendChild(b);
    };
    if (actions.canRevert) button("Revert this change", "rv-revert", "M7 5L3 9l4 4|M3 9h9a5 5 0 0 1 0 10h-2", actions.onRevert);
    if (actions.canKeep) button("Keep this change", "rv-keep", "M4 10.5l4 4 8-9", actions.onKeep);
    return box;
  };

  const view: MergeView = new MergeView({
    parent,
    a: { doc: oldText, extensions: side("Before", "a") },
    b: { doc: newText, extensions: side("After", "b") },
    highlightChanges: true,
    gutter: false,
    collapseUnchanged: { margin: 2, minSize: 6 },
    ...(withControls ? { revertControls: "a-to-b" as const, renderRevertControl: control } : {}),
  });
  // The merge view works out what changed only after both sides exist, by
  // which time their tables have been drawn unshaded, and their diagrams
  // without their source.
  for (const editor of [view.a, view.b]) editor.dispatch({ effects: restyleTables.of(null) });
  return view;
}

/** Line positions (in the "after" editor) of each change, for navigation. */
export function chunkStarts(view: EditorView): number[] {
  return getChunks(view.state)?.chunks.map((c) => c.fromB) ?? [];
}

// ── A past version, on its own ───────────────────────────────────────────────

/** A read-only rendering of one version: typeset, or as its source. */
export function versionState(text: string, mode: "read" | "source", wrapCode = true): EditorState {
  return EditorState.create({
    doc: text,
    extensions: [
      documentExtensions(mode, true, false, wrapCode),
      readOnly,
      EditorView.contentAttributes.of({ "aria-label": "This version" }),
    ],
  });
}
