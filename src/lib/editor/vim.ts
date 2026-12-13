/**
 * Vim keys for Edit and Raw (spec 009).
 *
 * The keys themselves are `@replit/codemirror-vim`, CodeMirror 5's vim mode
 * carried over to CodeMirror 6. This file is only what fits it to Margin.
 * Its edits are ordinary transactions, so saving, undo and the rest of the
 * editor see them as they see typing.
 */

import { EditorState, Facet, Prec, type Extension } from "@codemirror/state";
import { Decoration, EditorView, ViewPlugin } from "@codemirror/view";
import { CodeMirror, Vim, getCM, vim } from "@replit/codemirror-vim";

/** Called for `:w`. The document saves itself anyway; this saves it now. */
export const saveHandler = Facet.define<() => void>();

/** What one of vim's keys for folds asks for. */
export type FoldKey = "close" | "open" | "toggle" | "closeAll" | "openAll";

/** Called for `zc`, `zo`, `za`, `zM` and `zR`. An editor with nothing that
 * collapses has no handler, and the keys do nothing. */
export const foldHandler = Facet.define<(view: EditorView, how: FoldKey) => void>();

// The package keeps one set of mappings and commands for every editor on the
// page, so these are set once, here.

// Paragraphs are single long lines, wrapped. Vim's `j` and `k` go by lines
// of the file, which in prose is a paragraph at a time; they go by lines as
// drawn here, as `gj` and `gk` do, and so do the arrow keys. After an
// operator they are still whole lines of the file: `dj` deletes two of them.
for (const context of ["normal", "visual"]) {
  for (const down of ["j", "<Down>"]) Vim.map(down, "gj", context);
  for (const up of ["k", "<Up>"]) Vim.map(up, "gk", context);
}

CodeMirror.commands.save = (cm: CodeMirror) => {
  for (const save of cm.cm6.state.facet(saveHandler)) save();
};

// Vim's keys for folds, which the package leaves out. What they collapse is
// a section under a heading (spec 012).
const FOLDS: Record<string, FoldKey> = { zc: "close", zo: "open", za: "toggle", zM: "closeAll", zR: "openAll" };
Vim.defineAction("fold", (cm, args) => {
  const { how } = args as { how?: FoldKey };
  if (how) for (const fold of cm.cm6.state.facet(foldHandler)) fold(cm.cm6, how);
});
for (const [keys, how] of Object.entries(FOLDS)) Vim.mapCommand(keys, "action", "fold", { how }, { context: "normal" });

/** Called when vim goes from one mode to another, which is no change to
 * the document and makes no update of its own. */
export const modeHandler = Facet.define<(view: EditorView) => void>();

const tellMode = ViewPlugin.define((view) => {
  const cm = getCM(view);
  const tell = () => {
    for (const handler of view.state.facet(modeHandler)) handler(view);
  };
  cm?.on("vim-mode-change", tell);
  return { destroy: () => cm?.off("vim-mode-change", tell) };
});

const otherRange = Decoration.mark({ class: "cm-vim-range" });

/**
 * A block selection (⌃V) is several ranges, and the page's own selection,
 * which is what shows the others, can only be one of them. The rest are
 * marked instead.
 */
const otherRanges = EditorView.decorations.compute(["selection"], (state) => {
  const { ranges, mainIndex } = state.selection;
  if (ranges.length < 2) return Decoration.none;
  return Decoration.set(
    ranges.filter((range, index) => index !== mainIndex && !range.empty).map((r) => otherRange.range(r.from, r.to)),
  );
});

/**
 * Vim keys, for an editor that can be typed in. Ahead of the other keymaps,
 * which get the keys vim has no use for: every ⌘ shortcut, and everything
 * typed in insert mode.
 */
export const vimKeys: Extension = [
  Prec.high(vim()),
  // For block selections. Not for clicks: a second cursor from a ⌘-click
  // wouldn't be seen.
  EditorState.allowMultipleSelections.of(true),
  EditorView.clickAddsSelectionRange.of(() => false),
  otherRanges,
  tellMode,
];

/**
 * Give vim a key that was pressed somewhere else. True if vim took it, in
 * which case nothing else should.
 */
export function pressKey(view: EditorView, event: KeyboardEvent): boolean {
  const cm = getCM(view);
  const key = cm?.state.vim && Vim.vimKeyFromEvent(event, cm.state.vim);
  return !!cm && !!key && !!Vim.multiSelectHandleKey(cm, key, "user");
}

/**
 * Draw vim's cursor again, where the letter under it is now. The package
 * draws it when the cursor or the document's layout changes, and something
 * that moves the text without either has to ask.
 */
export function redrawCursor(view: EditorView) {
  const plugin = getCM(view)?.state.vimPlugin as { blockCursor?: { scheduleRedraw?(): void } } | undefined;
  plugin?.blockCursor?.scheduleRedraw?.();
}

/** The mode vim is in, or null where the editor has no vim keys. */
export function vimMode(view: EditorView): "normal" | "insert" | "visual" | "replace" | null {
  const state = getCM(view)?.state.vim;
  if (!state) return null;
  if (state.insertMode) return getCM(view)!.state.overwrite ? "replace" : "insert";
  return state.visualMode ? "visual" : "normal";
}

/**
 * Vim is in normal mode with nothing half typed: no count, operator or
 * register waiting for the key that finishes it. A key pressed now is a
 * command by itself.
 */
export function vimIdle(view: EditorView): boolean {
  const input = getCM(view)?.state.vim?.inputState;
  return (
    vimMode(view) === "normal" &&
    !!input &&
    !input.operator &&
    !input.registerName &&
    !input.keyBuffer.length &&
    !input.prefixRepeat.length &&
    !input.motionRepeat.length
  );
}

/**
 * Go to insert mode, for when something outside vim has put the cursor where
 * text is about to be typed. A no-op without vim keys.
 */
export function startInsert(view: EditorView) {
  const cm = getCM(view);
  const mode = vimMode(view);
  if (!cm || mode === null || mode === "insert" || mode === "replace") return;
  if (mode === "visual") Vim.handleKey(cm, "<Esc>", "api");
  Vim.handleKey(cm, "i", "api");
}

export { Vim, getCM };
