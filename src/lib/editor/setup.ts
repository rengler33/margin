/** Assembling the CodeMirror editor: one buffer, three modes. */

import {
  Annotation,
  Compartment,
  EditorState,
  Facet,
  StateEffect,
  StateField,
  type Extension,
  type SelectionRange,
  type Text,
} from "@codemirror/state";
import {
  Decoration,
  EditorView,
  ViewPlugin,
  keymap,
  lineNumbers,
  type DecorationSet,
  type ViewUpdate,
} from "@codemirror/view";
import { defaultKeymap, history, historyKeymap, indentWithTab } from "@codemirror/commands";
import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import { languages } from "@codemirror/language-data";
import { HighlightStyle, syntaxHighlighting } from "@codemirror/language";
import { tags as t } from "@lezer/highlight";

import type { Mode } from "../types";
import { openSearchPanel, search, searchKeymap } from "@codemirror/search";

import { Footnotes } from "../markdown/footnotes";
import { withFrontmatter } from "../markdown/frontmatter";
import { codeLineKeys, codeScroll, codeScrolled, codeWrap, copyCodeScroll } from "./codescroll";
import { coordsAtPos, imageResolver, linkHandler, livePreview, modeFacet, noteFocus } from "./preview";
import { tableEditor } from "./tableedit";
import { pressKey, redrawCursor, saveHandler, vimKeys } from "./vim";

/** Marks a transaction that mirrors a change made on disk, not by the user. */
export const external = Annotation.define<boolean>();

// Colours come from CSS custom properties so light and dark share one style.
const highlight = HighlightStyle.define([
  { tag: t.heading, fontWeight: "600" },
  { tag: t.strong, fontWeight: "600" },
  { tag: t.emphasis, fontStyle: "italic" },
  { tag: t.strikethrough, textDecoration: "line-through" },
  { tag: [t.processingInstruction, t.meta, t.contentSeparator], color: "var(--syntax)" },
  { tag: [t.url, t.link], color: "var(--link)" },
  { tag: t.quote, color: "var(--text-2)" },
  { tag: [t.keyword, t.modifier, t.operatorKeyword], color: "var(--hl-keyword)" },
  { tag: [t.string, t.special(t.string), t.regexp], color: "var(--hl-string)" },
  { tag: [t.number, t.bool, t.null, t.atom], color: "var(--hl-number)" },
  { tag: [t.comment, t.lineComment, t.blockComment], color: "var(--hl-comment)", fontStyle: "italic" },
  { tag: [t.function(t.variableName), t.function(t.propertyName)], color: "var(--hl-function)" },
  { tag: [t.typeName, t.className, t.namespace, t.tagName], color: "var(--hl-type)" },
  { tag: [t.propertyName, t.attributeName], color: "var(--hl-property)" },
]);

// Structure only; everything visual lives in styles/editor.css, whose
// selectors are specific enough to win over CodeMirror's own base theme.
const baseTheme = EditorView.theme({
  "&": { backgroundColor: "transparent", color: "inherit" },
  "&.cm-focused": { outline: "none" },
  ".cm-scroller": { fontFamily: "inherit", lineHeight: "inherit" },
  ".cm-content": { caretColor: "var(--accent)" },
  ".cm-gutters": {
    backgroundColor: "transparent",
    border: "none",
    color: "var(--text-4)",
  },
});

/** For an editor that fills its container and scrolls inside it. */
const fillTheme = EditorView.theme({
  "&": { height: "100%" },
  ".cm-scroller": { overflowX: "hidden", overflowY: "auto" },
});

// ── Changed-since-last-read markers ─────────────────────────────────────────

export interface ChangedRange {
  from: number;
  to: number;
}

/** Replace the set of lines marked as changed since the read marker. */
export const setChanged = StateEffect.define<{ ranges: ChangedRange[]; author: string }>();

export const changedField = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(value, tr) {
    value = value.map(tr.changes);
    for (const effect of tr.effects) {
      if (!effect.is(setChanged)) continue;
      const doc = tr.state.doc;
      const seen = new Set<number>();
      const lines = [];
      const line = Decoration.line({
        class: `cm-changed cm-changed-${effect.value.author}`,
      });
      for (const range of effect.value.ranges) {
        const first = doc.lineAt(Math.min(range.from, doc.length)).number;
        const last = doc.lineAt(Math.min(Math.max(range.from, range.to), doc.length)).number;
        for (let n = first; n <= last; n++) {
          const from = doc.line(n).from;
          if (!seen.has(from)) {
            seen.add(from);
            lines.push(line.range(from));
          }
        }
      }
      value = Decoration.set(lines, true);
    }
    return value;
  },
  provide: (field) => EditorView.decorations.from(field),
});

// ── Modes ───────────────────────────────────────────────────────────────────

const modeCompartment = new Compartment();

/** Whether Edit and Raw take vim keys (spec 009). */
const vimFacet = Facet.define<boolean, boolean>({
  combine: (values) => values[0] ?? false,
});

/**
 * Vim goes with the mode because Read has none: there is nothing to type
 * into, and vim would draw its cursor there and take over how a selection
 * is drawn. Going between Edit and Raw keeps vim as it is, in insert mode
 * if it was; coming from Read starts it in normal mode.
 *
 * Whether code wraps (spec 011) is here as the other setting that can
 * change under an open document.
 */
function modeExtension(mode: Mode, vim: boolean, wrapCode: boolean): Extension {
  return [
    modeFacet.of(mode),
    vimFacet.of(vim),
    codeWrap.of(wrapCode),
    EditorView.editorAttributes.of({ class: `md-mode-${mode}` }),
    mode === "read" ? [EditorState.readOnly.of(true), EditorView.editable.of(false)] : [],
    mode === "source" ? lineNumbers() : [],
    // A table is typed into where it is drawn (spec 013).
    mode === "live" ? tableEditor(vim) : [],
    // Vim's cursor is drawn where the text is, and is told when code moves.
    vim && mode !== "read" ? [vimKeys, strayKeys, codeScrolled.of(redrawCursor)] : [],
  ];
}

/** The mode, with the settings that go with it, as `view` has them. */
function modeOf(view: EditorView, change: { mode?: Mode; vim?: boolean; wrapCode?: boolean }) {
  const { state } = view;
  return modeCompartment.reconfigure(
    modeExtension(
      change.mode ?? state.facet(modeFacet),
      change.vim ?? state.facet(vimFacet),
      change.wrapCode ?? state.facet(codeWrap),
    ),
  );
}

/**
 * Keys pressed while the document has the keyboard but not focus (see
 * `hasKeyboard`): after a click on the sidebar, say. WebKit sends the key
 * to the page and what it types to the caret, so vim, which listens in the
 * document, never saw `x` and an x was typed. The key is given to vim here,
 * and the document takes focus as it would have on being typed in.
 */
const strayKeys = ViewPlugin.define((view) => {
  const onKey = (event: KeyboardEvent) => {
    if (event.defaultPrevented || event.metaKey || view.hasFocus || !hasKeyboard(view)) return;
    // A cell of a table has focus, and the key is typed there.
    if (view.contentDOM.contains(document.activeElement)) return;
    takeKeyboard(view);
    if (!pressKey(view, event)) return;
    event.preventDefault();
    event.stopPropagation();
  };
  window.addEventListener("keydown", onKey, true);
  return { destroy: () => window.removeEventListener("keydown", onKey, true) };
});

/** Turn vim keys on or off. Nothing else about the editor changes. */
export function setVim(view: EditorView, vim: boolean) {
  if (view.state.facet(vimFacet) === vim) return;
  view.dispatch({ effects: modeOf(view, { vim }) });
}

/** Some text and how far down the window it is, in pixels. */
export interface Place {
  pos: number;
  offset: number;
}

/** How far down the window `pos` is, or null if it isn't drawn. */
function offsetOf(view: EditorView, pos: number): number | null {
  if (pos < view.viewport.from || pos > view.viewport.to) return null;
  // In a rendered table, where its row is, not where the table starts.
  const box = coordsAtPos(view, pos);
  return box && box.top - view.scrollDOM.getBoundingClientRect().top;
}

/**
 * What to keep in place across a switch: the cursor, if it is in view;
 * otherwise the text at the middle of the window, so what moves least is
 * what you were most likely reading.
 */
export function placeOf(view: EditorView): Place | null {
  const frame = view.scrollDOM.getBoundingClientRect();
  const content = view.contentDOM.getBoundingClientRect();
  const middle = view.posAtCoords({ x: content.left + content.width / 2, y: frame.top + frame.height / 2 }, false);
  for (const pos of [view.state.selection.main.head, middle]) {
    const offset = offsetOf(view, pos);
    if (offset !== null && offset >= 0 && offset <= frame.height) return { pos, offset };
  }
  return null;
}

interface Kept {
  place: Place;
  doc: Text;
  selection: SelectionRange;
  scrollTop: number;
}

const kept = new WeakMap<EditorView, Kept>();

/** Remember where a switch put the document. */
function keepPlace(view: EditorView, place: Place) {
  kept.set(view, {
    place,
    doc: view.state.doc,
    selection: view.state.selection.main,
    scrollTop: view.scrollDOM.scrollTop,
  });
}

/**
 * Where the last switch put the document, if nothing has moved since. Each
 * switch lands within a pixel of the place it aims for; measured afresh
 * every time, those fractions add up, and going back and forth crept down
 * the page.
 */
function keptPlace(view: EditorView): Place | null {
  const last = kept.get(view);
  if (!last) return null;
  const still =
    last.doc === view.state.doc &&
    last.selection.eq(view.state.selection.main) &&
    Math.abs(last.scrollTop - view.scrollDOM.scrollTop) < 1;
  return still ? last.place : null;
}

/** What scrolls `place` to where it was in the window. */
export const scrollTo = ({ pos, offset }: Place) => EditorView.scrollIntoView(pos, { y: "start", yMargin: offset });

const nextFrame = () => new Promise<void>((done) => requestAnimationFrame(() => setTimeout(done)));

/**
 * Put `place` back where it was, until it stays there. Every line changes
 * height when the mode does, and CodeMirror scrolls to text it hasn't drawn
 * by estimating the height of everything above it; drawn, the text lands
 * somewhere else. Once it is drawn, the window moves by exactly as far as
 * it is off, rather than by CodeMirror's estimates again.
 */
export async function settle(view: EditorView, place: Place) {
  for (let frames = 0, still = 0; frames < 12 && still < 2; frames++) {
    await nextFrame();
    if (!view.dom.isConnected) return;
    const offset = offsetOf(view, place.pos);
    if (offset !== null && Math.abs(offset - place.offset) < 1) {
      still++;
    } else {
      still = 0;
      if (offset !== null) view.scrollDOM.scrollTop += offset - place.offset;
      else view.dispatch({ effects: scrollTo(place) });
    }
  }
}

/**
 * Wrap long lines of code, or scroll their blocks sideways (spec 011).
 * Every block changes height, the ones above the window too, and the text
 * you were looking at stays where it was. In Raw nothing is seen to change.
 */
export function setCodeWrap(view: EditorView, wrapCode: boolean) {
  if (view.state.facet(codeWrap) === wrapCode) return;
  const place = view.state.facet(modeFacet) === "source" ? null : placeOf(view);
  view.dispatch({ effects: [place ? scrollTo(place) : view.scrollSnapshot(), modeOf(view, { wrapCode })] });
  if (place) void settle(view, place);
}

/** Bumped by each switch, so only the latest one tidies up after itself. */
let switches = 0;

/**
 * Switch view mode. The document, selection and undo history are untouched,
 * and the text you were looking at stays where it was in the window.
 * `focus` gives the editor the keyboard, to show the cursor where it was.
 * Resolves once the new mode is in place.
 *
 * The new mode takes a few frames to settle into place, and those frames
 * aren't seen: a still copy of the old mode lies over the document until
 * the new one is in place, then fades. Nor is the caret (`md-switching`,
 * in editor.css); it comes back once, where it ends up.
 */
export async function setMode(view: EditorView, mode: Mode, options: { focus?: boolean } = {}) {
  if (view.state.facet(modeFacet) === mode) return;
  const place = keptPlace(view) ?? placeOf(view);
  const mine = ++switches;
  const root = document.documentElement;
  const scroller = view.scrollDOM;
  // Keeping your place scrolls the document a few times, and macOS shows
  // its overlay scrollbar each time; there is none until the document is
  // next used (`hideScrollbarTillUsed`). Not one that takes room, though:
  // hiding that would move the text.
  const quiet = scroller.offsetWidth === scroller.clientWidth;
  const still = holdStill(view, quiet);
  if (quiet) hideScrollbarTillUsed(scroller);
  root.classList.add("md-switching");

  view.dispatch({
    effects: [
      place ? scrollTo(place) : view.scrollSnapshot(),
      modeOf(view, { mode }),
    ],
  });
  if (options.focus && mode !== "read" && !view.hasFocus) focusInPlace(view);

  // However long it takes, the window isn't left showing the old mode.
  if (place) await Promise.race([settle(view, place), new Promise((done) => setTimeout(done, 400))]);
  // A switch made meanwhile has taken over the copy.
  if (mine !== switches) return;
  if (place) keepPlace(view, place);
  // WebKit can go on drawing the caret where the text was before the switch
  // until the selection is set again.
  if (view.hasFocus) selectInPage(view, true);
  root.classList.remove("md-switching");
  await still.release();
}

const USE = ["wheel", "pointerdown", "keydown", "touchstart"] as const;
const hidden = new WeakSet<HTMLElement>();

/**
 * Hide an overlay scrollbar until the document is next scrolled, clicked or
 * typed in. macOS only shows one while scrolling, so nothing looks missing,
 * and bringing it back any sooner can flash it.
 */
function hideScrollbarTillUsed(scroller: HTMLElement) {
  if (hidden.has(scroller)) return;
  hidden.add(scroller);
  scroller.style.setProperty("scrollbar-width", "none");
  const show = () => {
    hidden.delete(scroller);
    scroller.style.removeProperty("scrollbar-width");
    for (const type of USE) scroller.removeEventListener(type, show, true);
  };
  for (const type of USE) scroller.addEventListener(type, show, { capture: true, passive: true });
}

interface Still {
  /** Fade the copy out and remove it. */
  release(): Promise<void>;
  fading: boolean;
}

const stills = new WeakMap<EditorView, Still>();

/**
 * Lay a copy of the document, as drawn now, over it. Only the document
 * changes under it: a view transition would do the same but redraws the
 * whole window, and macOS then flashes every scrollbar in it, the
 * sidebar's included. A copy still showing from a switch that hasn't
 * finished is kept, since it is what's on screen.
 */
function holdStill(view: EditorView, quiet: boolean): Still {
  const current = stills.get(view);
  if (current && !current.fading) return current;

  const original = view.dom;
  const copy = original.cloneNode(true) as HTMLElement;
  copy.classList.add("md-still");
  copy.setAttribute("aria-hidden", "true");
  copy.inert = true;
  const box = original.getBoundingClientRect();
  // CodeMirror's own position for the editor is `!important`.
  copy.style.setProperty("position", "absolute", "important");
  copy.style.left = "0px";
  copy.style.top = "0px";
  copy.style.width = `${box.width}px`;
  copy.style.height = `${box.height}px`;
  copy.style.zIndex = "1";
  copy.style.pointerEvents = "none";
  copy.style.background = backgroundBehind(original);
  original.after(copy);
  const at = copy.getBoundingClientRect();
  copy.style.left = `${box.left - at.left}px`;
  copy.style.top = `${box.top - at.top}px`;
  const scroller = copy.querySelector<HTMLElement>(".cm-scroller");
  if (scroller) {
    if (quiet) scroller.style.setProperty("scrollbar-width", "none");
    scroller.scrollTop = view.scrollDOM.scrollTop;
    scroller.scrollLeft = view.scrollDOM.scrollLeft;
  }
  copyCodeScroll(original, copy);

  const still: Still = {
    fading: false,
    async release() {
      if (still.fading) return;
      still.fading = true;
      if (!window.matchMedia?.("(prefers-reduced-motion: reduce)").matches && copy.animate) {
        const fade = copy.animate([{ opacity: 1 }, { opacity: 0 }], {
          duration: 140,
          easing: "cubic-bezier(0.22, 1, 0.36, 1)",
          fill: "forwards",
        });
        await fade.finished.catch(() => {});
      }
      copy.remove();
      if (stills.get(view) === still) stills.delete(view);
    },
  };
  current?.release();
  stills.set(view, still);
  return still;
}

/** The first colour that isn't see-through, from `element` up. */
function backgroundBehind(element: HTMLElement): string {
  for (let at: HTMLElement | null = element; at; at = at.parentElement) {
    const colour = getComputedStyle(at).backgroundColor;
    if (colour && colour !== "transparent" && !/^rgba\(.*,\s*0\)$/.test(colour)) return colour;
  }
  return "Canvas";
}

/**
 * Set the page's selection to the editor's. `afresh` clears it first, so
 * that WebKit works out where to draw the caret again even when the
 * selection is where it was.
 */
function selectInPage(view: EditorView, afresh = false) {
  const selection = document.getSelection();
  if (!selection) return;
  const { main } = view.state.selection;
  const anchor = view.domAtPos(main.anchor);
  const head = view.domAtPos(main.head);
  if (afresh) selection.removeAllRanges();
  selection.setBaseAndExtent(anchor.node, anchor.offset, head.node, head.offset);
}

/** Give the editor the keyboard without anything moving on screen. */
function focusInPlace(view: EditorView) {
  // Put the page's selection at the cursor first: given focus without one
  // there, WebKit shows its own caret for a moment before CodeMirror's.
  selectInPage(view);
  view.focus();
  // CodeMirror notices focus on a timer; Edit then shows the markdown around
  // the cursor and the lines move. An update now notices it at once.
  view.dispatch({});
}

/**
 * Whether what is typed goes into the document. Having focus is the usual
 * way. WebKit has another: a click on something that can't be selected, as
 * nothing in the sidebar can, takes focus from the document but leaves its
 * caret there, and typing goes to a caret.
 */
export function hasKeyboard(view: EditorView): boolean {
  if (view.hasFocus) return true;
  const active = document.activeElement;
  // In a cell of a table, which is typed into in a field of its own.
  if (active && view.contentDOM.contains(active)) return true;
  if (active && active !== document.body) return false;
  const anchor = document.getSelection()?.anchorNode;
  return view.state.facet(EditorView.editable) && !!anchor && view.contentDOM.contains(anchor);
}

/**
 * Put the keyboard in the document, at the editor's cursor. For a document
 * just put in place of another (`setState`) while the keyboard was in that
 * one: the page's caret is wherever the old document left it, and the new
 * one doesn't know it has focus.
 */
export function takeKeyboard(view: EditorView) {
  focusInPlace(view);
  noteFocus(view);
}

export interface EditorOptions {
  text: string;
  mode: Mode;
  /** Vim keys in Edit and Raw. */
  vim?: boolean;
  /** Long lines of code wrap, as they do unless this is false. */
  wrapCode?: boolean;
  /** Where the cursor is: the start of the document unless given. Kept
   * inside the text, which may be shorter than when this was noted. */
  selection?: { anchor: number; head: number };
  /** The user (not the disk) changed the document. */
  onEdit?: (update: ViewUpdate) => void;
  onBlur?: () => void;
  /** Save now: vim's `:w`. */
  onSave?: () => void;
  onLink?: (href: string) => void;
  /** Resolve an image source to a loadable URL; see `imageResolver`. */
  resolveImage?: (src: string) => string | null;
  /** Anything else the host wants in the editor. */
  extra?: Extension;
}

/**
 * Everything that makes a buffer look like a Margin document: markdown
 * parsing, highlighting, live preview and the mode. Shared by the editor and
 * by the read-only views that show a document in review.
 */
export function documentExtensions(mode: Mode, fill = true, vim = false, wrapCode = true): Extension {
  return [
    withFrontmatter(
      markdown({ base: markdownLanguage, codeLanguages: languages, extensions: [Footnotes] }),
    ),
    syntaxHighlighting(highlight),
    EditorView.lineWrapping,
    EditorState.tabSize.of(4),
    baseTheme,
    fill ? fillTheme : [],
    livePreview(),
    codeScroll,
    modeCompartment.of(modeExtension(mode, vim, wrapCode)),
  ];
}

export function createState(options: EditorOptions): EditorState {
  const state = EditorState.create({
    doc: options.text,
    extensions: [
      history(),
      keymap.of([...codeLineKeys, ...defaultKeymap, ...historyKeymap, ...searchKeymap, indentWithTab]),
      search({ top: true }),
      documentExtensions(options.mode, true, options.vim, options.wrapCode),
      EditorView.contentAttributes.of({
        spellcheck: "true",
        autocapitalize: "sentences",
        "aria-label": "Document",
      }),
      changedField,
      options.extra ?? [],
      linkHandler.of((href) => options.onLink?.(href)),
      saveHandler.of(() => options.onSave?.()),
      imageResolver.of((src) => options.resolveImage?.(src) ?? null),
      EditorView.updateListener.of((update) => {
        if (update.focusChanged && !update.view.hasFocus) options.onBlur?.();
        if (!update.docChanged) return;
        const fromDisk = update.transactions.every((tr) => !tr.docChanged || tr.annotation(external));
        if (!fromDisk) options.onEdit?.(update);
      }),
    ],
  });
  if (!options.selection) return state;
  const within = (pos: number) => Math.max(0, Math.min(pos, state.doc.length));
  const { anchor, head } = options.selection;
  return state.update({ selection: { anchor: within(anchor), head: within(head) } }).state;
}

/** Open find-in-document. */
export function openFind(view: EditorView) {
  openSearchPanel(view);
}
