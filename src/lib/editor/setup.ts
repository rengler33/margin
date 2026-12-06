/** Assembling the CodeMirror editor: one buffer, three modes. */

import {
  Annotation,
  Compartment,
  EditorState,
  StateEffect,
  StateField,
  type Extension,
} from "@codemirror/state";
import {
  Decoration,
  EditorView,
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
import { imageResolver, linkHandler, livePreview, modeFacet } from "./preview";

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

function modeExtension(mode: Mode): Extension {
  return [
    modeFacet.of(mode),
    EditorView.editorAttributes.of({ class: `md-mode-${mode}` }),
    mode === "read" ? [EditorState.readOnly.of(true), EditorView.editable.of(false)] : [],
    mode === "source" ? lineNumbers() : [],
  ];
}

/**
 * Where the document is on screen, as an effect that puts it back after the
 * lines change height. The cursor's line stays at the same height if it is in
 * view; otherwise the line at the top of the window stays at the top.
 */
function keepPlace(view: EditorView): StateEffect<unknown> {
  const head = view.state.selection.main.head;
  const frame = view.scrollDOM.getBoundingClientRect();
  const caret = view.coordsAtPos(head);
  if (caret && caret.top >= frame.top && caret.bottom <= frame.bottom) {
    return EditorView.scrollIntoView(head, { y: "start", yMargin: caret.top - frame.top });
  }
  return view.scrollSnapshot();
}

/**
 * Switch view mode. The document, selection and undo history are untouched,
 * and the text that was in view stays where it was. Returns whether the mode
 * changed.
 */
export function setMode(view: EditorView, mode: Mode): boolean {
  if (view.state.facet(modeFacet) === mode) return false;
  view.dispatch({ effects: [keepPlace(view), modeCompartment.reconfigure(modeExtension(mode))] });
  return true;
}

export interface EditorOptions {
  text: string;
  mode: Mode;
  /** The user (not the disk) changed the document. */
  onEdit?: (update: ViewUpdate) => void;
  onBlur?: () => void;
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
export function documentExtensions(mode: Mode, fill = true): Extension {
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
    modeCompartment.of(modeExtension(mode)),
  ];
}

export function createState(options: EditorOptions): EditorState {
  return EditorState.create({
    doc: options.text,
    extensions: [
      history(),
      keymap.of([...defaultKeymap, ...historyKeymap, ...searchKeymap, indentWithTab]),
      search({ top: true }),
      documentExtensions(options.mode),
      EditorView.contentAttributes.of({
        spellcheck: "true",
        autocapitalize: "sentences",
        "aria-label": "Document",
      }),
      changedField,
      options.extra ?? [],
      linkHandler.of((href) => options.onLink?.(href)),
      imageResolver.of((src) => options.resolveImage?.(src) ?? null),
      EditorView.updateListener.of((update) => {
        if (update.focusChanged && !update.view.hasFocus) options.onBlur?.();
        if (!update.docChanged) return;
        const fromDisk = update.transactions.every((tr) => !tr.docChanged || tr.annotation(external));
        if (!fromDisk) options.onEdit?.(update);
      }),
    ],
  });
}

/** Open find-in-document. */
export function openFind(view: EditorView) {
  openSearchPanel(view);
}
