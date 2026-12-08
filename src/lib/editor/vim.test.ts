// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { EditorView } from "@codemirror/view";

import type { Mode } from "../types";
import { createState, setMode, setVim } from "./setup";
import { Vim, getCM, startInsert, vimMode } from "./vim";

// jsdom lays nothing out, and has no boxes for text. Moving by lines as
// drawn (`j`, `k`) needs them, so that is checked in a browser, not here.
Range.prototype.getClientRects ??= () => [] as unknown as DOMRectList;
Range.prototype.getBoundingClientRect ??= () => new DOMRect();

let view: EditorView | undefined;
let saves = 0;

function open(text: string, mode: Mode = "source", vim = true): EditorView {
  saves = 0;
  view = new EditorView({
    state: createState({ text, mode, vim, onSave: () => saves++ }),
    parent: document.body,
  });
  return view;
}

/** Press keys as vim names them: `dw`, `<Esc>`, `<C-v>`. */
function press(view: EditorView, keys: string) {
  const cm = getCM(view)!;
  for (const key of keys.match(/<[^>]+>|./gs) ?? []) Vim.handleKey(cm, key, "user");
}

/** Type text the way the browser delivers it in insert mode. */
function type(view: EditorView, text: string) {
  const { head } = view.state.selection.main;
  view.dispatch({ changes: { from: head, insert: text }, selection: { anchor: head + text.length } });
}

const text = (view: EditorView) => view.state.doc.toString();

afterEach(() => {
  view?.destroy();
  view = undefined;
});

describe("vim keys", () => {
  it("are off unless asked for", () => {
    const view = open("one two", "source", false);
    expect(vimMode(view)).toBeNull();
    expect(getCM(view)).toBeNull();
  });

  it("start in normal mode, in Edit and in Raw", () => {
    expect(vimMode(open("one two", "source"))).toBe("normal");
    view!.destroy();
    expect(vimMode(open("one two", "live"))).toBe("normal");
  });

  it("are not there in Read", () => {
    expect(vimMode(open("one two", "read"))).toBeNull();
  });

  it("edit the document with operators and motions", () => {
    const view = open("one two three\nfour\n");
    press(view, "wdw");
    expect(text(view)).toBe("one three\nfour\n");
    press(view, "2Gdd");
    expect(text(view)).toBe("one three\n");
    press(view, "u");
    expect(text(view)).toBe("one three\nfour\n");
  });

  it("type in insert mode and leave it on Escape", () => {
    const view = open("world");
    press(view, "i");
    expect(vimMode(view)).toBe("insert");
    type(view, "hello ");
    press(view, "<Esc>");
    expect(vimMode(view)).toBe("normal");
    expect(text(view)).toBe("hello world");
  });

  it("repeat a change with a dot", () => {
    const view = open("a b c d");
    press(view, "dw.");
    expect(text(view)).toBe("c d");
  });

  it("select in visual mode", () => {
    const view = open("one two three");
    press(view, "wve");
    expect(vimMode(view)).toBe("visual");
    const { from, to } = view.state.selection.main;
    expect(view.state.sliceDoc(from, to)).toBe("two");
    press(view, "d");
    expect(text(view)).toBe("one  three");
    expect(vimMode(view)).toBe("normal");
  });

  it("put text at the start of several lines from a block selection", () => {
    const view = open("one\ntwo\nthree");
    press(view, "<C-v>GI");
    // A cursor on each line. In the app what is typed goes to all of them.
    expect(view.state.selection.ranges.map((r) => r.head)).toEqual([0, 4, 8]);
    view.dispatch(view.state.changeByRange((r) => ({ changes: { from: r.head, insert: "> " }, range: r })));
    press(view, "<Esc>");
    expect(text(view)).toBe("> one\n> two\n> three");
    expect(view.state.selection.ranges.length).toBe(1);
  });

  it("change nothing but what was asked for", () => {
    const source = "# Title  \r\n\r\n*  odd   spacing\t\r\n\r\n| a|b |\r\n";
    const view = open(source);
    press(view, "Gx");
    press(view, "u");
    expect(text(view)).toBe(view.state.toText(source).toString());
  });

  it("save on :w", () => {
    const view = open("one");
    Vim.handleEx(getCM(view) as Parameters<typeof Vim.handleEx>[0], "w");
    expect(saves).toBe(1);
  });
});

describe("turning vim keys on and off", () => {
  it("takes effect in an open document, leaving it as it is", () => {
    const view = open("one two", "source", false);
    view.dispatch({ selection: { anchor: 4 } });
    setVim(view, true);
    expect(vimMode(view)).toBe("normal");
    expect(view.state.selection.main.head).toBe(4);
    setVim(view, false);
    expect(vimMode(view)).toBeNull();
    expect(text(view)).toBe("one two");
  });

  it("stays in insert mode between Edit and Raw", async () => {
    const view = open("one two", "live");
    press(view, "i");
    await setMode(view, "source");
    expect(vimMode(view)).toBe("insert");
  });

  it("is gone in Read, and back in normal mode after it", async () => {
    const view = open("one two", "live");
    press(view, "i");
    await setMode(view, "read");
    expect(vimMode(view)).toBeNull();
    await setMode(view, "live");
    expect(vimMode(view)).toBe("normal");
  });
});

describe("a key pressed while the document has the keyboard but not focus", () => {
  // As after a click on the sidebar in WebKit: focus is the page's, and the
  // caret is still in the document.
  function stray(view: EditorView, key: string): KeyboardEvent {
    view.contentDOM.blur();
    document.getSelection()!.collapse(view.contentDOM.querySelector(".cm-line"), 0);
    expect(document.activeElement).toBe(document.body);
    const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true });
    document.body.dispatchEvent(event);
    return event;
  }

  it("goes to vim, not into the text", () => {
    const view = open("one two");
    const event = stray(view, "x");
    expect(text(view)).toBe("ne two");
    expect(event.defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(view.contentDOM);
  });

  it("is left to be typed in insert mode", () => {
    const view = open("one two");
    press(view, "i");
    expect(stray(view, "x").defaultPrevented).toBe(false);
    expect(stray(view, "Escape").defaultPrevented).toBe(true);
    expect(vimMode(view)).toBe("normal");
  });

  it("is left alone without vim keys, and in a field", () => {
    const plain = open("one two", "source", false);
    expect(stray(plain, "x").defaultPrevented).toBe(false);
    expect(text(plain)).toBe("one two");
    plain.destroy();

    const view = open("one two");
    const field = document.body.appendChild(document.createElement("input"));
    field.focus();
    const event = new KeyboardEvent("keydown", { key: "x", bubbles: true, cancelable: true });
    field.dispatchEvent(event);
    field.remove();
    expect(event.defaultPrevented).toBe(false);
    expect(text(view)).toBe("one two");
  });
});

describe("startInsert", () => {
  it("goes to insert mode from normal and from visual", () => {
    const view = open("one two");
    startInsert(view);
    expect(vimMode(view)).toBe("insert");
    press(view, "<Esc>");
    press(view, "ve");
    startInsert(view);
    expect(vimMode(view)).toBe("insert");
  });

  it("does nothing without vim keys", () => {
    const view = open("one two", "source", false);
    startInsert(view);
    expect(text(view)).toBe("one two");
  });
});
