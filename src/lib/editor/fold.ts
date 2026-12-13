/**
 * Collapsing sections (spec 012).
 *
 * A heading with something under it can be collapsed. Everything down to
 * the next heading of its level or above is then hidden, in Read, Edit and
 * Raw alike: the three share one state, so what is collapsed in one is
 * collapsed in the others.
 *
 * What is kept is which headings are collapsed, as where their lines
 * start. What each one hides is worked out from the document as it stands,
 * so text an agent adds under a collapsed heading is hidden with the rest,
 * and a line that stops being a heading stops hiding anything.
 *
 * All of it is decoration. The document is never changed.
 */

import {
  EditorSelection,
  EditorState,
  MapMode,
  Prec,
  StateEffect,
  StateField,
  type Extension,
  type Range,
  type SelectionRange,
  type Transaction,
} from "@codemirror/state";
import { Decoration, EditorView, WidgetType, type DecorationSet, type ViewUpdate } from "@codemirror/view";
import { ensureSyntaxTree, syntaxTree, syntaxTreeAvailable } from "@codemirror/language";
import type { Tree } from "@lezer/common";

import { changedField, external, placeOf, scrollTo, settle, type Place } from "./setup";
import { foldHandler, type FoldKey as VimFold } from "./vim";

/** A heading with something under it. */
export interface Section {
  /** Where the heading's line starts. */
  at: number;
  level: number;
  /** Where what is under it starts: the end of the heading's last line. */
  from: number;
  /** Where it ends: the end of the last line before the next heading that
   * isn't under this one. Blank lines after that stay, as the gap between
   * one section and the next. */
  to: number;
}

const levelOf = (name: string): number => {
  const heading = /^(?:ATX|Setext)Heading(\d)$/.exec(name);
  return heading ? Number(heading[1]) : 0;
};

/**
 * The headings of a document that have something under them, in order.
 * Only headings that stand by themselves: one inside a quote or a list
 * item is part of that, and has no section of its own.
 */
export function sectionsOf(state: EditorState, tree: Tree = syntaxTree(state)): Section[] {
  const doc = state.doc;
  const top = tree.topNode;
  // With frontmatter the markdown is one level down, beside it.
  const body = top.getChild("Frontmatter") ? top.getChild("Document") : top;
  const out: Section[] = [];
  const open: Section[] = [];
  let end = 0;
  // A heading ends the sections of its level and below.
  const close = (level: number) => {
    while (open.length && open[open.length - 1].level >= level) open.pop()!.to = end;
  };
  for (let node = body?.firstChild ?? null; node; node = node.nextSibling) {
    const level = levelOf(node.name);
    // Some nodes take in their line break; the line is the one before it.
    const last = doc.lineAt(Math.max(node.from, node.to - 1)).to;
    if (level) {
      close(level);
      const section = { at: doc.lineAt(node.from).from, level, from: last, to: last };
      out.push(section);
      open.push(section);
    }
    end = last;
  }
  close(0);
  return out.filter((section) => section.to > section.from);
}

/** The sections a reader is left with when everything is put away: the
 * outermost ones, looking past a title that has the whole document under
 * it, since collapsing that would leave one line. */
function outline(sections: readonly Section[]): Section[] {
  const depths: number[] = [];
  const over: Section[] = [];
  for (const section of sections) {
    while (over.length && over[over.length - 1].to < section.at) over.pop();
    depths.push(over.length);
    over.push(section);
  }
  for (let depth = 0; ; depth++) {
    const row = sections.filter((_, index) => depths[index] === depth);
    if (row.length !== 1 || !depths.includes(depth + 1)) return row;
  }
}

// ── What is collapsed ───────────────────────────────────────────────────────

/** Replace the set of collapsed headings: where each one's line starts. */
const setFolds = StateEffect.define<readonly number[]>();

interface Folds {
  sections: readonly Section[];
  /** Where the collapsed headings' lines start, ascending. One may have no
   * section yet, in a document that isn't parsed that far. */
  closed: readonly number[];
  decorations: DecorationSet;
}

const tidy = (positions: readonly number[]) => [...new Set(positions)].sort((a, b) => a - b);

const same = (a: readonly number[], b: readonly number[]) =>
  a === b || (a.length === b.length && a.every((at, index) => at === b[index]));

/** `range` is in what `section` hides, where nothing can be seen of it. */
function inside(range: SelectionRange, section: Section): boolean {
  const { from, to } = section;
  if (range.head > from && range.head < to) return true;
  // What was typed at the end of what is hidden would be hidden too.
  if (range.empty) return range.head === to;
  return range.from > from && range.to <= to;
}

/** Whether the document is parsed far enough to say what the line at `at`
 * is. A heading underlined on the next line needs that one too. */
function parsedAt(state: EditorState, at: number): boolean {
  const doc = state.doc;
  const line = doc.lineAt(Math.min(at, doc.length));
  const next = line.number < doc.lines ? doc.line(line.number + 1) : line;
  return syntaxTreeAvailable(state, next.to);
}

/**
 * Which of `closed` stay collapsed. Not a line that is no longer a heading,
 * or has nothing under it. And not a section the cursor has been put in:
 * by Find, by undo, by anything that goes to a place. The cursor is never
 * in text that can't be seen.
 */
function stillClosed(state: EditorState, sections: readonly Section[], closed: readonly number[]) {
  const byLine = new Map(sections.map((section) => [section.at, section]));
  const kept = closed.filter((at) => {
    const section = byLine.get(at);
    if (!section) return !parsedAt(state, at);
    return !state.selection.ranges.some((range) => inside(range, section));
  });
  return kept.length === closed.length ? closed : kept;
}

/** Whether `tr` changes what the heading at `at` hid before it. Not what
 * is typed at the end of the heading, which is the heading's. */
function touched(tr: Transaction, sections: readonly Section[], at: number): boolean {
  const section = sections.find((s) => s.at === at);
  if (!section) return false;
  const { from, to } = section;
  let hit = false;
  tr.changes.iterChangedRanges((fromA, toA) => {
    if (fromA === toA ? fromA > from && fromA <= to : toA > from && fromA < to) hit = true;
  });
  return hit;
}

function build(state: EditorState, sections: readonly Section[], closed: readonly number[]): Folds {
  const doc = state.doc;
  const shut = new Set(closed);
  const changed = state.field(changedField, false);
  const out: Range<Decoration>[] = [];
  for (const section of sections) {
    const isShut = shut.has(section.at);
    out.push((isShut ? closedToggle : openToggle).range(section.at));
    if (!isShut) continue;
    // The lines under the heading go whole, as a block of no height, and
    // the mark for them is after the heading. Replaced in the line instead,
    // from the heading's end, the hidden text would end on the heading's
    // line: a click past the mark, or `j` onto the line from further
    // right, would be at the end of what can't be seen.
    const lines = doc.lineAt(section.to).number - doc.lineAt(section.from).number;
    out.push(hiddenMark(lines).range(section.from));
    out.push(hiddenLines.range(section.from + 1, section.to));
    // A change since last read has a bar beside its line. Hidden, it is
    // beside the heading, or nothing would say the section had changed.
    let bar: string | undefined;
    changed?.between(section.from + 1, section.to, (_from, _to, { spec }) => {
      bar = spec.class;
      return false;
    });
    if (bar) out.push(Decoration.line({ class: bar }).range(section.at));
  }
  return { sections, closed, decorations: Decoration.set(out, true) };
}

const field = StateField.define<Folds>({
  create: (state) => build(state, sectionsOf(state), []),
  update(value, tr) {
    const { state, startState } = tr;
    let closed = value.closed;
    if (tr.docChanged && closed.length) {
      // What the reader changes they see: undo, say, in what is hidden.
      // An agent's change leaves the section as it is (see `build`).
      if (!tr.annotation(external)) closed = closed.filter((at) => !touched(tr, value.sections, at));
      // A heading's line going takes its mark with it. One put in above
      // it, or a `#` more at its start, doesn't.
      const moved = closed
        .map((at) => tr.changes.mapPos(at, 1, MapMode.TrackAfter))
        .filter((at): at is number => at !== null)
        .map((at) => state.doc.lineAt(at).from);
      closed = tidy(moved);
    }
    for (const effect of tr.effects) if (effect.is(setFolds)) closed = tidy(effect.value);

    const reparsed = tr.docChanged || syntaxTree(startState) !== syntaxTree(state);
    let sections = value.sections;
    if (reparsed) {
      // Parsed short of its end, a document would show what is hidden
      // below that point until the parser got there.
      const tree = closed.length ? ensureSyntaxTree(state, state.doc.length, 100) : null;
      sections = sectionsOf(state, tree ?? syntaxTree(state));
    }
    if (closed.length) closed = stillClosed(state, sections, closed);
    const marked = startState.field(changedField, false) !== state.field(changedField, false);
    if (!reparsed && !marked && same(closed, value.closed)) return value;
    return build(state, sections, closed);
  },
  // Ahead of the other decorations: a table that opens a hidden section
  // starts where the hidden lines do, and the first of the two is drawn.
  provide: (f) => Prec.high(EditorView.decorations.from(f, (value) => value.decorations)),
});

/**
 * Where the cursor may be put beside a collapsed section. The arrow keys
 * step over what is hidden, as they step over anything else that isn't
 * drawn. Going into it any other way opens the section (`stillClosed`).
 */
const stepOver = EditorState.transactionFilter.of((tr: Transaction) => {
  if (!tr.selection || tr.docChanged) return tr;
  const value = tr.startState.field(field, false);
  if (!value) return tr;
  let closed = value.closed;
  for (const effect of tr.effects) if (effect.is(setFolds)) closed = effect.value;
  if (!closed.length) return tr;

  const length = tr.startState.doc.length;
  // In the order of the document, so the first found is the outermost.
  const shut = value.sections.filter((section) => closed.includes(section.at));
  const before = tr.startState.selection.ranges;
  const after = tr.selection.ranges;
  const keys =
    tr.isUserEvent("select") &&
    !tr.isUserEvent("select.pointer") &&
    !tr.isUserEvent("select.search") &&
    before.length === after.length;
  let moved = false;
  const ranges = after.map((range, index) => {
    const section = shut.find(({ from, to }) => range.head > from && range.head <= to);
    if (!section) return range;
    let head = range.head;
    if (range.head === section.to) {
      if (range.empty) head = section.from;
    } else if (keys) {
      const was = before[index].head;
      if (was <= section.from) head = section.to < length ? section.to + 1 : section.from;
      else if (was > section.to) head = section.from;
    }
    if (head === range.head) return range;
    moved = true;
    return range.empty ? EditorSelection.cursor(head) : EditorSelection.range(range.anchor, head);
  });
  return moved ? [tr, { selection: EditorSelection.create(ranges, tr.selection.mainIndex) }] : tr;
});

// ── What is drawn ───────────────────────────────────────────────────────────

const SVG = "http://www.w3.org/2000/svg";

function icon(paths: string): SVGElement {
  const svg = document.createElementNS(SVG, "svg");
  svg.setAttribute("viewBox", "0 0 20 20");
  svg.setAttribute("aria-hidden", "true");
  svg.innerHTML = paths;
  return svg;
}

/** The arrow beside a heading: in the margin, so it takes no room in the
 * line. Styled under "Collapsing sections" in editor.css. */
class ToggleWidget extends WidgetType {
  constructor(readonly closed: boolean) {
    super();
  }
  eq(other: ToggleWidget) {
    return other.closed === this.closed;
  }
  toDOM(view: EditorView) {
    const wrap = document.createElement("span");
    const button = wrap.appendChild(document.createElement("span"));
    button.className = "cm-md-fold-toggle";
    button.setAttribute("role", "button");
    button.appendChild(icon('<path d="M8 6l4 4-4 4"/>'));
    button.addEventListener("mousedown", (event) => {
      if (event.button !== 0) return;
      // The cursor and the keyboard stay where they are.
      event.preventDefault();
      toggleSection(view, view.posAtDOM(wrap));
    });
    this.updateDOM(wrap);
    return wrap;
  }
  /** The same arrow, turned: it is seen to turn. */
  updateDOM(wrap: HTMLElement) {
    wrap.className = this.closed ? "cm-md-fold cm-md-fold-closed" : "cm-md-fold";
    const button = wrap.firstElementChild!;
    button.setAttribute("aria-label", this.closed ? "Expand section" : "Collapse section");
    button.setAttribute("aria-expanded", String(!this.closed));
    return true;
  }
  ignoreEvent() {
    return true;
  }
}

const openToggle = Decoration.widget({ widget: new ToggleWidget(false), side: -1 });
const closedToggle = Decoration.widget({ widget: new ToggleWidget(true), side: -1 });

/** What is drawn of the hidden lines: nothing. */
class HiddenLines extends WidgetType {
  eq() {
    return true;
  }
  toDOM() {
    const lines = document.createElement("div");
    lines.className = "cm-md-folded-lines";
    lines.setAttribute("aria-hidden", "true");
    return lines;
  }
  get estimatedHeight() {
    return 0;
  }
}

const hiddenLines = Decoration.replace({ widget: new HiddenLines(), block: true });

/** What stands for the hidden lines, after their heading. */
class HiddenWidget extends WidgetType {
  constructor(readonly lines: number) {
    super();
  }
  eq(other: HiddenWidget) {
    return other.lines === this.lines;
  }
  toDOM(view: EditorView) {
    const mark = document.createElement("span");
    const count = this.lines === 1 ? "1 line" : `${this.lines} lines`;
    mark.className = "cm-md-folded";
    mark.setAttribute("role", "button");
    mark.setAttribute("aria-label", `Expand section, ${count} hidden`);
    mark.title = `${count} hidden`;
    mark.appendChild(
      icon('<circle cx="4.5" cy="10" r="1.25"/><circle cx="10" cy="10" r="1.25"/><circle cx="15.5" cy="10" r="1.25"/>'),
    );
    mark.addEventListener("mousedown", (event) => {
      if (event.button !== 0) return;
      event.preventDefault();
      toggleSection(view, view.posAtDOM(mark));
    });
    return mark;
  }
  ignoreEvent() {
    return true;
  }
}

const hiddenMark = (lines: number) => Decoration.widget({ widget: new HiddenWidget(lines), side: 1 });

// ── Collapsing and expanding ────────────────────────────────────────────────

/** The sections as the whole document has them, and which are collapsed.
 * The editor parses a long document a part at a time, and may know less. */
function current(state: EditorState): { sections: Section[]; closed: readonly number[] } | null {
  const value = state.field(field, false);
  if (!value) return null;
  const tree = ensureSyntaxTree(state, state.doc.length, 200) ?? syntaxTree(state);
  return { sections: sectionsOf(state, tree), closed: value.closed };
}

/** The section whose heading `pos` is on. */
const headed = (sections: readonly Section[], pos: number) =>
  sections.find((section) => section.at <= pos && pos <= section.from);

/**
 * Collapse `closed` and nothing else. A cursor in what is hidden goes to
 * the end of its heading. `place`, if given, is put back where it was in
 * the window.
 */
function put(view: EditorView, sections: readonly Section[], closed: readonly number[], place?: Place | null) {
  const shut = sections.filter((section) => closed.includes(section.at));
  const out = (pos: number) => shut.find(({ from, to }) => pos > from && pos <= to)?.from ?? pos;
  const { ranges, mainIndex } = view.state.selection;
  const kept = ranges.map((range) => EditorSelection.range(out(range.anchor), out(range.head)));
  view.dispatch({
    effects: [setFolds.of(closed), ...(place ? [scrollTo(place)] : [])],
    selection: kept.some((range, index) => !range.eq(ranges[index]))
      ? EditorSelection.create(kept, mainIndex)
      : undefined,
  });
  if (place) void settle(view, place);
}

/** Collapse the section whose heading `pos` is on, or expand it. */
export function toggleSection(view: EditorView, pos: number): boolean {
  const now = current(view.state);
  const section = now && headed(now.sections, pos);
  if (!now || !section) return false;
  const closed = now.closed.includes(section.at)
    ? now.closed.filter((at) => at !== section.at)
    : [...now.closed, section.at];
  put(view, now.sections, closed);
  return true;
}

/** Where the reader is: the cursor if it is in view, or the middle of the
 * window. */
const reading = (view: EditorView) => placeOf(view)?.pos ?? view.state.selection.main.head;

/**
 * Collapse the section the reader is in: the innermost one still open, so
 * that collapsing again takes in the section that one is part of.
 */
export function collapseSection(view: EditorView): boolean {
  const now = current(view.state);
  if (!now) return false;
  const pos = reading(view);
  const section = [...now.sections]
    .reverse()
    .find(({ at, to }) => at <= pos && pos <= to && !now.closed.includes(at));
  if (!section) return false;
  put(view, now.sections, [...now.closed, section.at]);
  // Its heading may be a long way up.
  view.dispatch({ effects: EditorView.scrollIntoView(section.at, { y: "nearest", yMargin: 80 }) });
  return true;
}

/** Expand the collapsed section whose heading the reader is on. */
export function expandSection(view: EditorView): boolean {
  const now = current(view.state);
  const section = now && headed(now.sections, reading(view));
  if (!now || !section || !now.closed.includes(section.at)) return false;
  put(
    view,
    now.sections,
    now.closed.filter((at) => at !== section.at),
  );
  return true;
}

/**
 * Collapse every section, leaving the document as its outline. Sections
 * inside those stay as they were, to be found that way when one is opened.
 */
export function collapseAll(view: EditorView): boolean {
  const now = current(view.state);
  if (!now) return false;
  const closed = tidy([...now.closed, ...outline(now.sections).map((section) => section.at)]);
  if (same(closed, now.closed)) return false;
  // What was being read is now hidden, most likely: its heading goes where
  // it was in the window.
  const place = placeOf(view);
  const shut = now.sections.filter((section) => closed.includes(section.at));
  const over = place && shut.find(({ from, to }) => place.pos > from && place.pos <= to);
  put(view, now.sections, closed, place && { pos: over ? over.at : place.pos, offset: place.offset });
  return true;
}

/** Expand every section. What was being read stays where it was. */
export function expandAll(view: EditorView): boolean {
  const now = current(view.state);
  if (!now?.closed.length) return false;
  put(view, now.sections, [], placeOf(view));
  return true;
}

/**
 * What opens the sections that hide `pos`, for going to a place the cursor
 * isn't taken to: a thread's text, from the panel.
 */
export function unfoldAt(state: EditorState, pos: number): StateEffect<unknown>[] {
  const value = state.field(field, false);
  if (!value?.closed.length) return [];
  const hiding = new Set(
    value.sections.filter(({ from, to }) => pos > from && pos <= to).map((section) => section.at),
  );
  const closed = value.closed.filter((at) => !hiding.has(at));
  return closed.length === value.closed.length ? [] : [setFolds.of(closed)];
}

/** The collapsed sections, outermost first. */
export function collapsed(state: EditorState): Section[] {
  const value = state.field(field, false);
  return value ? value.sections.filter((section) => value.closed.includes(section.at)) : [];
}

// ── Kept between visits ─────────────────────────────────────────────────────

/**
 * A collapsed heading, said so that it can be found in the file another
 * day, when everything may have moved: its line as written, and which of
 * the headings that say the same it is.
 */
export type FoldKey = [line: string, nth: number];

const lineOf = (state: EditorState, section: Section) => state.doc.lineAt(section.at).text.trim();

/** The collapsed headings of `state`, to keep. */
export function foldKeys(state: EditorState): FoldKey[] {
  const value = state.field(field, false);
  if (!value?.closed.length) return [];
  const seen = new Map<string, number>();
  const out: FoldKey[] = [];
  for (const section of value.sections) {
    const line = lineOf(state, section);
    const nth = seen.get(line) ?? 0;
    seen.set(line, nth + 1);
    if (value.closed.includes(section.at)) out.push([line, nth]);
  }
  return out;
}

/** `state` with the headings in `keys` collapsed, those it still has. */
export function withFolds(state: EditorState, keys: readonly FoldKey[]): EditorState {
  const now = keys.length ? current(state) : null;
  if (!now) return state;
  const wanted = new Set(keys.map(([line, nth]) => `${nth}\n${line}`));
  const seen = new Map<string, number>();
  const closed: number[] = [];
  for (const section of now.sections) {
    const line = lineOf(state, section);
    const nth = seen.get(line) ?? 0;
    seen.set(line, nth + 1);
    if (wanted.has(`${nth}\n${line}`)) closed.push(section.at);
  }
  return closed.length ? state.update({ effects: setFolds.of(closed) }).state : state;
}

/** Whether an update may have changed what `foldKeys` would say. */
export function foldsChanged(update: ViewUpdate): boolean {
  const before = update.startState.field(field, false)?.closed;
  const after = update.state.field(field, false)?.closed;
  return before !== after;
}

// ── Vim ─────────────────────────────────────────────────────────────────────

const vimFolds: Record<VimFold, (view: EditorView) => boolean> = {
  close: collapseSection,
  open: expandSection,
  toggle: (view) => expandSection(view) || collapseSection(view),
  closeAll: collapseAll,
  openAll: expandAll,
};

/** Sections that collapse, for the editor a document is read and written
 * in. Not the views of a review: a change there is never out of sight. */
export const folding: Extension = [field, stepOver, foldHandler.of((view, how) => vimFolds[how](view))];
