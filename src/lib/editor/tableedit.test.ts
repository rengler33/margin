// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { EditorView } from "@codemirror/view";
import { EditorSelection } from "@codemirror/state";
import { forceParsing } from "@codemirror/language";
import { undo } from "@codemirror/commands";

import type { Mode } from "../types";
import { setThreadMarks, threadClick, threadMarks } from "../threads/marks";
import { createState, hasKeyboard, setMode, setVim, type EditorOptions } from "./setup";
import { addColumn, addRow, alignColumn, cursorPlace, removeColumn, removeRow, tableMenu, type TableMenu } from "./tableedit";
import { vimMode } from "./vim";

const TEXT = [
  "Before it.",
  "",
  "| Risk | Likelihood | Mitigation |",
  "|------|:----------:|------------|",
  "| Refresh storms | Medium | Jittered expiry, **per-client** backoff |",
  "| Clock skew | Low | 60s leeway on `exp` |",
  "",
  "After it.",
  "",
].join("\n");

let view: EditorView | undefined;

function open(mode: Mode, text = TEXT, options: Partial<EditorOptions> = {}): EditorView {
  view = new EditorView({ state: createState({ text, mode, ...options }), parent: document.body });
  forceParsing(view, view.state.doc.length, 5000);
  return view;
}

// jsdom lays nothing out, and has no boxes for text.
Range.prototype.getClientRects ??= () => [] as unknown as DOMRectList;
Range.prototype.getBoundingClientRect ??= () => new DOMRect();
// Nor does it ever report the document as focused; CodeMirror asks.
document.hasFocus = () => true;

/** CodeMirror notices focus changes on a short timer. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 30));

const at = (v: EditorView, needle: string) => v.state.doc.toString().indexOf(needle);
const lines = (v: EditorView) => v.state.doc.toString().split("\n");

/** Give the document the keyboard with the cursor at `needle`. */
async function cursorAt(v: EditorView, needle: string, offset = 0) {
  v.contentDOM.focus();
  v.dispatch({ selection: EditorSelection.cursor(at(v, needle) + offset) });
  await settle();
}

/** The cell being typed into. */
const cell = (v: EditorView) => v.contentDOM.querySelector<HTMLElement>(".cm-md-cell-edit");
const marked = (v: EditorView) => v.contentDOM.querySelector<HTMLElement>(".cm-md-cell-active");

/** Type as the browser would: the cell's text changes, and it says so. */
function type(v: EditorView, text: string, caret = text.length) {
  const element = cell(v)!;
  element.textContent = text;
  const node = element.firstChild ?? element;
  getSelection()!.setBaseAndExtent(node, Math.min(caret, text.length), node, Math.min(caret, text.length));
  element.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText" }));
}

function press(target: Element, key: string, init: KeyboardEventInit = {}) {
  const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...init });
  target.dispatchEvent(event);
  return event.defaultPrevented;
}

/** Where the cursor is: the text of its line with a mark at it. */
function cursor(v: EditorView) {
  const { main } = v.state.selection;
  const line = v.state.doc.lineAt(main.head);
  const mark = (pos: number, text: string) => text.slice(0, pos - line.from) + "‸" + text.slice(pos - line.from);
  return main.empty ? mark(main.head, line.text) : `${v.state.sliceDoc(main.from, main.to)}`;
}

afterEach(() => {
  view?.destroy();
  view = undefined;
  document.body.innerHTML = "";
  getSelection()?.removeAllRanges();
});

describe("a table in Edit", () => {
  it("stays drawn with the cursor in it, and the cursor's cell shows its source to type into", async () => {
    const v = open("live");
    await cursorAt(v, "per-client");
    expect(v.contentDOM.querySelector(".cm-md-table")).not.toBeNull();
    expect(cell(v)?.textContent).toBe("Jittered expiry, **per-client** backoff");
    expect(document.activeElement).toBe(cell(v));
    expect(marked(v)).toBe(cell(v)!.parentElement);
    // The keyboard is still the document's, as far as the app can tell.
    expect(hasKeyboard(v)).toBe(true);
    // The other cells are drawn.
    expect(v.contentDOM.querySelector(".cm-md-table strong")).toBeNull();
    expect(v.contentDOM.querySelector(".cm-md-table code")?.textContent).toBe("exp");
  });

  it("is left alone until the document has the keyboard", () => {
    const v = open("live", TEXT, { selection: { anchor: TEXT.indexOf("Medium"), head: TEXT.indexOf("Medium") } });
    expect(cell(v)).toBeNull();
    expect(marked(v)).toBeNull();
  });

  it("writes what is typed to the cell's source, and nothing else", async () => {
    const v = open("live");
    await cursorAt(v, "Medium");
    type(v, "Medium to high");
    expect(lines(v)[4]).toBe("| Refresh storms | Medium to high | Jittered expiry, **per-client** backoff |");
    expect(cursor(v)).toBe("| Refresh storms | Medium to high‸ | Jittered expiry, **per-client** backoff |");
    // The cell is the one that was typed in, not a new one.
    expect(cell(v)?.textContent).toBe("Medium to high");
    expect(document.activeElement).toBe(cell(v));
    expect(lines(v).filter((_, i) => i !== 4)).toEqual(TEXT.split("\n").filter((_, i) => i !== 4));
  });

  it("keeps a space typed at the end until the next letter", async () => {
    const v = open("live");
    await cursorAt(v, "Low");
    type(v, "Low ");
    expect(lines(v)[5]).toBe("| Clock skew | Low | 60s leeway on `exp` |");
    expect(cell(v)?.textContent).toBe("Low ");
    type(v, "Low r");
    expect(lines(v)[5]).toBe("| Clock skew | Low r | 60s leeway on `exp` |");
  });

  it("escapes a pipe, which would end the cell", async () => {
    const v = open("live");
    await cursorAt(v, "Low");
    type(v, "a|b", 2);
    expect(lines(v)[5]).toBe("| Clock skew | a\\|b | 60s leeway on `exp` |");
    expect(cell(v)?.textContent).toBe("a\\|b");
    expect(cursor(v)).toBe("| Clock skew | a\\|‸b | 60s leeway on `exp` |");
  });

  it("empties a cell and fills it again", async () => {
    const v = open("live");
    await cursorAt(v, "Low");
    type(v, "");
    expect(lines(v)[5]).toBe("| Clock skew |  | 60s leeway on `exp` |");
    expect(cell(v)).not.toBeNull();
    type(v, "x");
    expect(lines(v)[5]).toBe("| Clock skew | x | 60s leeway on `exp` |");
  });

  it("keeps the pipes lined up where they were, while what is typed fits", async () => {
    const lined = ["| Name  | Qty |", "|-------|----:|", "| Apple |  12 |", "| Fig   |   3 |", ""].join("\n");
    const v = open("live", lined);
    await cursorAt(v, "Fig");
    type(v, "Kiwi");
    expect(lines(v)[3]).toBe("| Kiwi  |   3 |");
    type(v, "Clementine");
    expect(lines(v)[3]).toBe("| Clementine |   3 |");
    // Shorter again, and as wide as the column was when the cell was opened.
    type(v, "Lime");
    expect(lines(v)[3]).toBe("| Lime  |   3 |");
  });

  it("undoes what was typed through the document's history", async () => {
    const v = open("live");
    await cursorAt(v, "Low");
    type(v, "Lowest");
    press(cell(v)!, "z", { metaKey: true });
    expect(lines(v)[5]).toBe("| Clock skew | Low | 60s leeway on `exp` |");
    expect(cell(v)?.textContent).toBe("Low");
    expect(document.activeElement).toBe(cell(v));
  });

  it("shows what the source says when it changes under the open cell", async () => {
    const v = open("live");
    await cursorAt(v, "Low");
    v.dispatch({ changes: { from: at(v, "Low"), to: at(v, "Low") + 3, insert: "High" } });
    expect(cell(v)?.textContent).toBe("High");
    // And another cell's change is drawn.
    v.dispatch({ changes: { from: at(v, "Medium"), to: at(v, "Medium") + 6, insert: "*Rare*" } });
    expect(v.contentDOM.querySelector(".cm-md-table em")?.textContent).toBe("Rare");
    expect(cell(v)?.textContent).toBe("High");
  });

  it("goes from cell to cell with Tab, and adds a row after the last", async () => {
    const v = open("live");
    await cursorAt(v, "Low");
    expect(press(cell(v)!, "Tab")).toBe(true);
    expect(cursor(v)).toBe("60s leeway on `exp`");
    expect(cell(v)?.textContent).toBe("60s leeway on `exp`");
    press(cell(v)!, "Tab", { shiftKey: true });
    expect(cursor(v)).toBe("Low");
    press(cell(v)!, "Tab");
    press(cell(v)!, "Tab");
    expect(lines(v)[6]).toBe("|      |            |            |");
    expect(cursor(v)).toBe("| ‸     |            |            |");
    expect(cell(v)?.textContent).toBe("");
    type(v, "New");
    expect(lines(v)[6]).toBe("| New |            |            |");
  });

  it("goes down with Return, and adds a row under the last", async () => {
    const v = open("live");
    await cursorAt(v, "Medium");
    press(cell(v)!, "Enter");
    expect(cursor(v)).toBe("Low");
    press(cell(v)!, "Enter");
    expect(lines(v)[6]).toBe("|      |            |            |");
    expect(cursor(v)).toBe("|      | ‸           |            |");
  });

  it("goes between rows and out of the table with the arrow keys", async () => {
    const v = open("live");
    await cursorAt(v, "Medium");
    press(cell(v)!, "ArrowUp");
    expect(cell(v)?.textContent).toBe("Likelihood");
    press(cell(v)!, "ArrowUp");
    expect(cell(v)).toBeNull();
    expect(cursor(v)).toBe("‸");
    expect(v.state.doc.lineAt(v.state.selection.main.head).number).toBe(2);
    expect(v.hasFocus).toBe(true);

    await cursorAt(v, "Low");
    press(cell(v)!, "ArrowDown");
    expect(cell(v)).toBeNull();
    expect(v.state.doc.lineAt(v.state.selection.main.head).number).toBe(7);
    expect(v.hasFocus).toBe(true);
  });

  it("goes to the next cell past the end of a cell's text", async () => {
    const v = open("live");
    await cursorAt(v, "Low", 3);
    press(cell(v)!, "ArrowRight");
    expect(cursor(v)).toBe("| Clock skew | Low | ‸60s leeway on `exp` |");
    press(cell(v)!, "ArrowLeft");
    expect(cursor(v)).toBe("| Clock skew | Low‸ | 60s leeway on `exp` |");
    // Inside the text the arrows are the browser's.
    v.dispatch({ selection: EditorSelection.cursor(at(v, "Low") + 1) });
    expect(press(cell(v)!, "ArrowRight")).toBe(false);
  });

  it("is gone into from the line beside it", async () => {
    const v = open("live");
    await cursorAt(v, "Before it.", 10);
    // Not from a line that isn't beside it.
    press(v.contentDOM, "ArrowRight");
    expect(cell(v)).toBeNull();
    v.dispatch({ selection: EditorSelection.cursor(at(v, "| Risk") - 1) });
    expect(press(v.contentDOM, "ArrowRight")).toBe(true);
    expect(cell(v)?.textContent).toBe("Risk");
    await cursorAt(v, "After it.");
    v.dispatch({ selection: EditorSelection.cursor(at(v, "After it.") - 1) });
    expect(press(v.contentDOM, "ArrowLeft")).toBe(true);
    expect(cursor(v)).toBe("| Clock skew | Low | 60s leeway on `exp`‸ |");
  });

  it("puts the cursor in the cell that is pressed, and chooses a thread pressed on", async () => {
    const chosen: number[] = [];
    const v = open("live", TEXT, { extra: [threadMarks, threadClick.of((id) => chosen.push(id))] });
    v.dispatch({
      effects: setThreadMarks.of({
        marks: [{ id: 7, kind: "question", from: at(v, "Clock"), to: at(v, "Clock") + 5 }],
        active: null,
      }),
    });
    const mark = v.contentDOM.querySelector<HTMLElement>(".cm-md-table [data-thread]")!;
    expect(mark.textContent).toBe("Clock");
    mark.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true, button: 0 }));
    expect(cell(v)?.textContent).toBe("Clock skew");
    expect(document.activeElement).toBe(cell(v));
    expect(chosen).toEqual([7]);
  });

  it("closes the cell when the keyboard goes somewhere else", async () => {
    const v = open("live");
    const field = document.body.appendChild(document.createElement("input"));
    await cursorAt(v, "Low");
    field.focus();
    await settle();
    expect(cell(v)).toBeNull();
    expect(marked(v)).toBeNull();
    expect(document.activeElement).toBe(field);
    expect(v.contentDOM.querySelector(".cm-md-table code")?.textContent).toBe("exp");
  });

  it("shows its source for a selection that takes in more than one cell", async () => {
    const v = open("live");
    await cursorAt(v, "Low");
    v.dispatch({ selection: EditorSelection.range(at(v, "Before"), at(v, "Low")) });
    await settle();
    expect(v.contentDOM.querySelector(".cm-md-table")).toBeNull();
    expect(v.hasFocus).toBe(true);
  });

  it("keeps its source on show while it is being written by hand", async () => {
    const v = open("live", "Intro.\n\n| a | b |\n");
    await cursorAt(v, "| a | b |", 10);
    // A letter at a time, as it is typed. It is a table before the row of
    // dashes is finished.
    for (const letter of "|---|---|\n| 1 | 2 |") {
      const { head } = v.state.selection.main;
      v.dispatch({ changes: { from: head, insert: letter }, selection: { anchor: head + 1 }, userEvent: "input.type" });
    }
    expect(v.state.doc.toString()).toBe("Intro.\n\n| a | b |\n|---|---|\n| 1 | 2 |");
    expect(v.contentDOM.querySelector(".cm-md-table")).toBeNull();
    expect(cell(v)).toBeNull();
    expect(v.hasFocus).toBe(true);
    // Left, it is drawn, and typed into as any other from then on.
    v.dispatch({ selection: EditorSelection.cursor(0) });
    expect(v.contentDOM.querySelector(".cm-md-table")).not.toBeNull();
    v.dispatch({ selection: EditorSelection.cursor(at(v, "| 1 |") + 2) });
    expect(v.contentDOM.querySelector(".cm-md-table")).not.toBeNull();
    expect(cell(v)?.textContent).toBe("1");
  });

  it("is drawn and not typed into in Read, and opens its cell again in Edit", async () => {
    const v = open("live");
    await cursorAt(v, "Low");
    await setMode(v, "read");
    expect(cell(v)).toBeNull();
    expect(marked(v)).toBeNull();
    await setMode(v, "live", { focus: true });
    await settle();
    expect(cell(v)?.textContent).toBe("Low");
  });
});

describe("a table's rows and columns", () => {
  it("are added beside the cursor's, which goes to the new one", async () => {
    const v = open("live");
    await cursorAt(v, "Low");
    addRow(v, "above");
    expect(lines(v).slice(4, 7)).toEqual([
      "| Refresh storms | Medium | Jittered expiry, **per-client** backoff |",
      "|      |            |            |",
      "| Clock skew | Low | 60s leeway on `exp` |",
    ]);
    expect(cursorPlace(v.state)).toMatchObject({ row: 2, column: 1 });
    expect(cell(v)?.textContent).toBe("");
    addColumn(v, "after");
    expect(lines(v).slice(2, 5)).toEqual([
      "| Risk | Likelihood |   | Mitigation |",
      "|------|:----------:|---|------------|",
      "| Refresh storms | Medium |   | Jittered expiry, **per-client** backoff |",
    ]);
    expect(cursorPlace(v.state)).toMatchObject({ row: 2, column: 2 });
  });

  it("are taken out, and one undo brings one back", async () => {
    const v = open("live");
    await cursorAt(v, "Low");
    removeRow(v);
    expect(lines(v)[5]).toBe("");
    expect(cursorPlace(v.state)).toMatchObject({ row: 1, column: 1 });
    undo(v);
    expect(v.state.doc.toString()).toBe(TEXT);
    await cursorAt(v, "Low");
    removeColumn(v);
    expect(lines(v).slice(2, 6)).toEqual([
      "| Risk | Mitigation |",
      "|------|------------|",
      "| Refresh storms | Jittered expiry, **per-client** backoff |",
      "| Clock skew | 60s leeway on `exp` |",
    ]);
    undo(v);
    expect(v.state.doc.toString()).toBe(TEXT);
  });

  it("leave the header where it is", async () => {
    const v = open("live");
    await cursorAt(v, "Likelihood");
    expect(addRow(v, "above")).toBe(false);
    expect(removeRow(v)).toBe(false);
    expect(v.state.doc.toString()).toBe(TEXT);
    addRow(v, "below");
    expect(lines(v)[4]).toBe("|      |            |            |");
  });

  it("are aligned from the column's menu", async () => {
    let shown: TableMenu | null = null;
    const v = open("live", TEXT, { extra: [tableMenu.of((menu) => (shown = menu))] });
    await cursorAt(v, "Low");
    v.scrollDOM.querySelector<HTMLElement>(".cm-md-table-handle-column")!.click();
    const menu = shown as TableMenu | null;
    expect(menu?.items.map((item) => `${item.checked ? "✓ " : ""}${item.label}`)).toEqual([
      "Add Column Before",
      "Add Column After",
      "Align Left",
      "✓ Align Center",
      "Align Right",
      "Delete Column",
    ]);
    menu!.items.find((item) => item.label === "Align Right")!.run();
    expect(lines(v)[3]).toBe("|------|-----------:|------------|");
    alignColumn(v, null);
    expect(lines(v)[3]).toBe("|------|------------|------------|");
    // The cell is still being typed into.
    expect(cell(v)?.textContent).toBe("Low");
  });

  it("have a menu for the row, with nothing to do to the header but add under it", async () => {
    let shown: TableMenu | null = null;
    const v = open("live", TEXT, { extra: [tableMenu.of((menu) => (shown = menu))] });
    await cursorAt(v, "Likelihood");
    v.scrollDOM.querySelector<HTMLElement>(".cm-md-table-handle-row")!.click();
    const menu = shown as TableMenu | null;
    expect(menu?.items.map((item) => `${item.label}${item.disabled ? " (off)" : ""}`)).toEqual([
      "Add Row Above (off)",
      "Add Row Below",
      "Delete Row (off)",
    ]);
  });
});

describe("a table in Edit with vim keys", () => {
  const vim = async (text = TEXT) => {
    const v = open("live", text, { vim: true });
    return v;
  };

  it("marks the cursor's cell in normal mode, and types into it in insert mode", async () => {
    const v = await vim();
    await cursorAt(v, "Low");
    expect(vimMode(v)).toBe("normal");
    expect(cell(v)).toBeNull();
    expect(marked(v)?.textContent).toBe("Low");
    expect(v.hasFocus).toBe(true);
    expect(press(v.contentDOM, "i")).toBe(true);
    expect(vimMode(v)).toBe("insert");
    expect(cell(v)?.textContent).toBe("Low");
    expect(document.activeElement).toBe(cell(v));
    type(v, "Lower");
    expect(lines(v)[5]).toBe("| Clock skew | Lower | 60s leeway on `exp` |");
    press(cell(v)!, "Escape");
    expect(vimMode(v)).toBe("normal");
    expect(cell(v)).toBeNull();
    expect(marked(v)?.textContent).toBe("Lower");
    expect(v.hasFocus).toBe(true);
  });

  it("goes between cells with h, j, k and l, and out of the table past its ends", async () => {
    const v = await vim();
    await cursorAt(v, "Low");
    const go = (key: string) => {
      press(v.contentDOM, key);
      return marked(v)?.textContent ?? null;
    };
    expect(go("l")).toBe("60s leeway on exp");
    expect(go("l")).toBe("60s leeway on exp");
    expect(go("h")).toBe("Low");
    expect(go("k")).toBe("Medium");
    expect(go("k")).toBe("Likelihood");
    expect(go("k")).toBeNull();
    expect(v.state.doc.lineAt(v.state.selection.main.head).number).toBe(2);
    await cursorAt(v, "Low");
    expect(go("j")).toBeNull();
    expect(v.state.doc.lineAt(v.state.selection.main.head).number).toBe(7);
  });

  it("starts typing at either end of the cell, or in a new row", async () => {
    const v = await vim();
    await cursorAt(v, "Low");
    press(v.contentDOM, "A");
    expect(cursor(v)).toBe("| Clock skew | Low‸ | 60s leeway on `exp` |");
    expect(cell(v)?.textContent).toBe("Low");
    press(cell(v)!, "Escape");
    press(v.contentDOM, "o");
    expect(lines(v)[6]).toBe("|      |            |            |");
    expect(vimMode(v)).toBe("insert");
    expect(cell(v)?.textContent).toBe("");
    expect(cursorPlace(v.state)).toMatchObject({ row: 3, column: 1 });
  });

  it("leaves a count or an operator to vim", async () => {
    const v = await vim();
    await cursorAt(v, "Low");
    press(v.contentDOM, "d");
    press(v.contentDOM, "d");
    expect(lines(v)[5]).toBe("");
    expect(lines(v)[4]).toBe("| Refresh storms | Medium | Jittered expiry, **per-client** backoff |");
  });

  it("is typed into at once when vim keys are turned off", async () => {
    const v = await vim();
    await cursorAt(v, "Low");
    expect(cell(v)).toBeNull();
    setVim(v, false);
    expect(cell(v)?.textContent).toBe("Low");
  });
});
