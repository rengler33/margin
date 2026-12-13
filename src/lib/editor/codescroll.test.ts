// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { EditorView, type KeyBinding } from "@codemirror/view";
import { EditorSelection } from "@codemirror/state";
import { forceParsing } from "@codemirror/language";

import type { Mode } from "../types";
import { codeLineKeys, copyCodeScroll } from "./codescroll";
import { createState, setCodeWrap, setMode } from "./setup";

const LONG = `const answer = ${"compute(everything) + ".repeat(8)}1;`;

const DOC = [
  "---",
  "title: A document",
  "---",
  "",
  "# Title",
  "",
  "A paragraph of prose, which wraps whatever the code does.",
  "",
  "```js",
  LONG,
  "",
  "  short();",
  "```",
  "",
  "    indented code",
  "",
  "- item",
  "  ```sh",
  "  echo in a list",
  "  ```",
  "",
  "> ```",
  "> quoted code",
  "> ```",
  "",
  "```",
  "another block",
  "```",
  "",
].join("\n");

// jsdom lays nothing out. A box here is 400 wide and a letter 8, with the
// blank the stylesheet ends a box with (BLANK in codescroll.ts).
const WIDTH = 400;
const LETTER = 8;
const BLANK = 100_000;
const isBox = (element: Element) => element.classList.contains("cm-md-code-x");
Object.defineProperty(HTMLElement.prototype, "clientWidth", {
  configurable: true,
  get(this: HTMLElement) {
    return isBox(this) ? WIDTH : 0;
  },
});
Object.defineProperty(HTMLElement.prototype, "scrollWidth", {
  configurable: true,
  get(this: HTMLElement) {
    return isBox(this) ? BLANK + LETTER * (this.textContent ?? "").length : 0;
  },
});
Range.prototype.getClientRects ??= () => [] as unknown as DOMRectList;
Range.prototype.getBoundingClientRect ??= () => new DOMRect();

/** As far as the first block goes: to the end of its long line, and room
 * for the caret. */
const MOST = LETTER * LONG.length + 2 - WIDTH;

let view: EditorView | undefined;

function open(mode: Mode, wrapCode: boolean, text = DOC): EditorView {
  view = new EditorView({ state: createState({ text, mode, wrapCode }), parent: document.body });
  forceParsing(view, view.state.doc.length, 5000);
  return view;
}

const boxes = (v: EditorView) => [...v.contentDOM.querySelectorAll<HTMLElement>(".cm-md-code-x")];
const boxed = (v: EditorView) => boxes(v).map((box) => box.textContent);
/** The boxes of the block that has `needle` in it. */
const blockOf = (v: EditorView, needle: string) => {
  const all = boxes(v);
  const at = all.findIndex((box) => box.textContent?.includes(needle));
  // The first block is the only one here with two lines of code.
  return needle === "answer" ? all.slice(at, at + 2) : [all[at]];
};
const scrolled = (v: EditorView) => boxes(v).map((box) => box.scrollLeft);

/** Scroll with two fingers over the line that has `needle` in it. */
function wheel(v: EditorView, needle: string, deltaX: number, more: WheelEventInit = {}) {
  const line = [...v.contentDOM.querySelectorAll(".cm-line")].find((l) => l.textContent?.includes(needle))!;
  line.dispatchEvent(new WheelEvent("wheel", { deltaX, bubbles: true, ...more }));
}

/** Let the editor do what it has put off until it next measures. */
const measure = (v: EditorView) => void v.coordsAtPos(0);

const key = (name: string) => codeLineKeys.find((binding) => (binding.key ?? binding.mac) === name) as KeyBinding;
const cursor = (v: EditorView, needle: string, offset = 0) =>
  v.dispatch({ selection: EditorSelection.cursor(v.state.doc.toString().indexOf(needle) + offset) });

afterEach(() => {
  view?.destroy();
  view = undefined;
  document.body.innerHTML = "";
});

describe("code that wraps", () => {
  it("is drawn as it always was", () => {
    for (const mode of ["read", "live", "source"] as const) {
      const v = open(mode, true);
      expect(boxes(v)).toEqual([]);
      v.destroy();
    }
  });

  it("is not scrolled by a sideways scroll", () => {
    const v = open("read", true);
    wheel(v, "answer", 120);
    expect(v.contentDOM.querySelector(".cm-md-code-bar")).toBeNull();
  });

  it("leaves the keys for the ends of a line to the editor", () => {
    const v = open("live", true);
    cursor(v, "const answer", 6);
    for (const name of ["End", "Home", "Cmd-ArrowRight", "Cmd-ArrowLeft"]) {
      expect(key(name).run!(v)).toBe(false);
      expect(key(name).shift!(v)).toBe(false);
    }
    expect(key("Mod-Backspace").run!(v)).toBe(false);
    expect(v.state.doc.toString()).toBe(DOC);
  });
});

describe("code that scrolls", () => {
  it("puts each line of code in a box, in Read and in Edit", () => {
    const lines = [
      "title: A document",
      LONG,
      "  short();",
      "    indented code",
      "echo in a list",
      "quoted code",
      "another block",
    ];
    for (const mode of ["read", "live"] as const) {
      const v = open(mode, false);
      expect(boxed(v)).toEqual(lines);
      // The line's own box, with everything on the line in it.
      for (const box of boxes(v)) {
        expect(box.parentElement!.classList.contains("cm-md-code")).toBe(true);
        expect(box.parentElement!.textContent).toBe(box.textContent);
      }
      v.destroy();
    }
  });

  it("leaves Raw alone", () => {
    expect(boxes(open("source", false))).toEqual([]);
  });

  it("never changes the document", () => {
    const v = open("live", false);
    setCodeWrap(v, true);
    setCodeWrap(v, false);
    void setMode(v, "source");
    void setMode(v, "read");
    expect(v.state.doc.toString()).toBe(DOC);
  });

  it("can be turned on and off under an open document", () => {
    const v = open("read", true);
    setCodeWrap(v, false);
    expect(boxed(v)).toContain(LONG);
    setCodeWrap(v, true);
    expect(boxes(v)).toEqual([]);
  });

  it("scrolls the lines of a block together, and no other block", () => {
    const v = open("read", false);
    wheel(v, "short", 120);
    expect(blockOf(v, "answer").map((box) => box.scrollLeft)).toEqual([120, 120]);
    expect(scrolled(v).filter(Boolean)).toHaveLength(2);
    wheel(v, "answer", 30.5);
    expect(blockOf(v, "answer").map((box) => box.scrollLeft)).toEqual([150.5, 150.5]);
  });

  it("scrolls from anywhere over the block: an empty line, a fence", () => {
    const v = open("read", false);
    const block = [...v.contentDOM.querySelectorAll<HTMLElement>(".cm-line.cm-md-code")].filter(
      (line) => !line.querySelector(".cm-md-code-x"),
    );
    // The frontmatter's fences come first; then this block's opening fence,
    // its empty line and its closing fence.
    const [fence, empty] = block.slice(2);
    fence.dispatchEvent(new WheelEvent("wheel", { deltaX: 40, bubbles: true }));
    empty.dispatchEvent(new WheelEvent("wheel", { deltaX: 40, bubbles: true }));
    expect(blockOf(v, "answer").map((box) => box.scrollLeft)).toEqual([80, 80]);
  });

  it("stops at the end of the longest line, and at the start", () => {
    const v = open("read", false);
    wheel(v, "answer", 5000);
    expect(blockOf(v, "answer").map((box) => box.scrollLeft)).toEqual([MOST, MOST]);
    wheel(v, "answer", -9000);
    expect(scrolled(v).every((x) => x === 0)).toBe(true);
  });

  it("doesn't scroll a block whose lines all fit", () => {
    const v = open("read", false);
    wheel(v, "another block", 200);
    expect(scrolled(v).every((x) => x === 0)).toBe(true);
    expect(v.scrollDOM.querySelector(".cm-md-code-bar")).toBeNull();
  });

  it("leaves a scroll down the page to the page", () => {
    const v = open("read", false);
    wheel(v, "answer", 30, { deltaY: 80 });
    expect(scrolled(v).every((x) => x === 0)).toBe(true);
  });

  it("takes a wheel turned sideways with shift", () => {
    const v = open("read", false);
    wheel(v, "answer", 0, { deltaY: 90, shiftKey: true });
    expect(blockOf(v, "answer").map((box) => box.scrollLeft)).toEqual([90, 90]);
  });

  it("shows how far the block is scrolled while it scrolls", () => {
    const v = open("read", false);
    wheel(v, "answer", 120);
    const bar = v.scrollDOM.querySelector<HTMLElement>(".cm-md-code-bar")!;
    expect(bar.classList.contains("cm-md-code-bar-on")).toBe(true);
    // As much of the bar as there is of the block in view.
    const all = LETTER * LONG.length + 2;
    expect(parseFloat(bar.style.width)).toBeCloseTo((WIDTH * WIDTH) / all, 3);
  });

  it("keeps a block scrolled when its lines are drawn again", () => {
    const v = open("live", false);
    wheel(v, "answer", 120);
    // Typing makes a line of the block anew, and adds one.
    const at = v.state.doc.toString().indexOf("  short();");
    v.dispatch({ changes: { from: at, insert: "more();\n" } });
    measure(v);
    const block = boxes(v).filter((box) => /answer|more|short/.test(box.textContent ?? ""));
    expect(block.map((box) => box.textContent)).toEqual([LONG, "more();", "  short();"]);
    expect(block.map((box) => box.scrollLeft)).toEqual([120, 120, 120]);
  });

  it("keeps it scrolled when lines are typed above it", () => {
    const v = open("live", false);
    wheel(v, "answer", 120);
    v.dispatch({ changes: { from: v.state.doc.toString().indexOf("A paragraph"), insert: "New.\n\n" } });
    measure(v);
    wheel(v, "answer", 10);
    expect(blockOf(v, "answer").map((box) => box.scrollLeft)).toEqual([130, 130]);
  });

  it("is where it was left on coming back from Raw", () => {
    const v = open("read", false);
    wheel(v, "answer", 120);
    void setMode(v, "source");
    void setMode(v, "read");
    measure(v);
    expect(blockOf(v, "answer").map((box) => box.scrollLeft)).toEqual([120, 120]);
  });

  it("starts from the left again once code has wrapped", () => {
    const v = open("read", false);
    wheel(v, "answer", 120);
    setCodeWrap(v, true);
    setCodeWrap(v, false);
    measure(v);
    expect(scrolled(v).every((x) => x === 0)).toBe(true);
  });

  it("follows a line the browser scrolled itself", () => {
    const v = open("live", false);
    // As it does to keep the caret in view while text is typed.
    const [long, short] = blockOf(v, "answer");
    long.scrollLeft = 64;
    long.dispatchEvent(new Event("scroll"));
    measure(v);
    expect(short.scrollLeft).toBe(64);
    // And back to the start.
    wheel(v, "answer", 20);
    short.scrollLeft = 0;
    short.dispatchEvent(new Event("scroll"));
    measure(v);
    expect(long.scrollLeft).toBe(0);
  });

  it("puts back a line that lost its place without being scrolled", () => {
    const v = open("live", false);
    wheel(v, "answer", 120);
    const [long, short] = blockOf(v, "answer");
    // Taken out of the page and put back, an element is no longer scrolled.
    short.scrollLeft = 0;
    v.dispatch({ selection: EditorSelection.cursor(0) });
    measure(v);
    expect([long.scrollLeft, short.scrollLeft]).toEqual([120, 120]);
  });

  it("scrolls a copy of the document as the document is scrolled", () => {
    const v = open("read", false);
    wheel(v, "answer", 120);
    const copy = v.dom.cloneNode(true) as HTMLElement;
    copyCodeScroll(v.dom, copy);
    expect([...copy.querySelectorAll<HTMLElement>(".cm-md-code-x")].map((box) => box.scrollLeft)).toEqual(scrolled(v));
  });
});

describe("the ends of a line of code that scrolls", () => {
  const head = (v: EditorView) => v.state.selection.main.head;
  const start = (v: EditorView, needle: string) => v.state.doc.toString().indexOf(needle);

  it("are the ends of the line, not of what is in view", () => {
    const v = open("live", false);
    cursor(v, "const answer", 6);
    expect(key("End").run!(v)).toBe(true);
    expect(head(v)).toBe(start(v, LONG) + LONG.length);
    expect(key("Home").run!(v)).toBe(true);
    expect(head(v)).toBe(start(v, LONG));
    expect(key("Cmd-ArrowRight").run!(v)).toBe(true);
    expect(head(v)).toBe(start(v, LONG) + LONG.length);
    expect(key("Cmd-ArrowLeft").run!(v)).toBe(true);
    expect(head(v)).toBe(start(v, LONG));
  });

  it("go to where the code starts first, then to the start of the line", () => {
    const v = open("live", false);
    const line = start(v, "  short();");
    cursor(v, "short();", 3);
    key("Home").run!(v);
    expect(head(v)).toBe(line + 2);
    key("Home").run!(v);
    expect(head(v)).toBe(line);
    key("Home").run!(v);
    expect(head(v)).toBe(line + 2);
  });

  it("are selected to with shift", () => {
    const v = open("live", false);
    cursor(v, "const answer", 6);
    key("End").shift!(v);
    const { anchor, head: to } = v.state.selection.main;
    expect([anchor, to]).toEqual([start(v, LONG) + 6, start(v, LONG) + LONG.length]);
  });

  it("are deleted to", () => {
    const v = open("live", false);
    cursor(v, "const answer", 6);
    expect(key("Mod-Backspace").run!(v)).toBe(true);
    expect(v.state.doc.toString()).toBe(DOC.replace("const answer", "answer"));
    expect(key("Mod-Delete").run!(v)).toBe(true);
    expect(v.state.doc.toString()).toBe(DOC.replace(LONG, ""));
  });

  it("are the editor's own anywhere else: in prose, on a fence", () => {
    const v = open("live", false);
    for (const needle of ["A paragraph", "```js"]) {
      cursor(v, needle, 3);
      for (const name of ["End", "Home", "Cmd-ArrowRight", "Cmd-ArrowLeft", "Mod-Backspace", "Mod-Delete"]) {
        expect(key(name).run!(v)).toBe(false);
      }
    }
    expect(v.state.doc.toString()).toBe(DOC);
  });
});
