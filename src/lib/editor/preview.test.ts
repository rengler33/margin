// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { EditorView } from "@codemirror/view";
import { EditorSelection } from "@codemirror/state";
import { forceParsing } from "@codemirror/language";

import type { Mode } from "../types";
import { createState, hasKeyboard, setMode, takeKeyboard } from "./setup";

const DOC = [
  "# Title",
  "",
  "> Draft · Q1",
  "",
  "Some **bold**, *em*, `code` and a [link](https://example.com).",
  "",
  "- one",
  "- [x] done",
  "  continued",
  "1. first",
  "",
  "```js",
  "let a = 1;",
  "```",
  "",
  "| a | b |",
  "|---|--:|",
  "| 1 | **2** |",
  "",
  "---",
  "",
].join("\n");

let view: EditorView | undefined;

function open(mode: Mode, text = DOC): EditorView {
  view = new EditorView({ state: createState({ text, mode }), parent: document.body });
  // Parse everything now; in the app this finishes in the background.
  forceParsing(view, view.state.doc.length, 5000);
  return view;
}

// jsdom lays nothing out, and has no boxes for text; switching mode measures
// where the cursor is on screen.
Range.prototype.getClientRects ??= () => [] as unknown as DOMRectList;
Range.prototype.getBoundingClientRect ??= () => new DOMRect();

/** What a reader sees: the rendered text of every line. */
const shown = (v: EditorView) =>
  [...v.contentDOM.querySelectorAll(".cm-line")].map((line) => line.textContent ?? "");

/** Put the cursor at `needle`, as a click there would. */
async function focusAt(v: EditorView, needle: string) {
  // jsdom never reports the document as focused; CodeMirror asks.
  document.hasFocus = () => true;
  v.contentDOM.focus();
  v.dispatch({ selection: EditorSelection.cursor(v.state.doc.toString().indexOf(needle)) });
  // CodeMirror notices focus changes on a short timer.
  await new Promise((resolve) => setTimeout(resolve, 30));
}

afterEach(() => {
  view?.destroy();
  view = undefined;
  document.body.innerHTML = "";
});

describe("live preview", () => {
  it("never changes the document, in any mode or on switching between them", () => {
    for (const mode of ["read", "live", "source"] as const) {
      const v = open(mode);
      expect(v.state.doc.toString()).toBe(DOC);
      for (const next of ["source", "read", "live"] as const) {
        setMode(v, next);
        expect(v.state.doc.toString()).toBe(DOC);
      }
      v.destroy();
    }
  });

  it("shows raw markdown in Source mode", () => {
    expect(shown(open("source")).join("\n")).toBe(DOC);
  });

  it("hides syntax in Read mode", () => {
    const v = open("read");
    const lines = shown(v);
    expect(lines[0]).toBe("Title");
    expect(lines[2]).toBe("Draft · Q1");
    expect(lines[4]).toBe("Some bold, em, code and a link.");
    expect(lines[6]).toBe("•one");
    expect(lines[8]).toBe("continued");
    expect(lines[9]).toBe("1.first");
    expect(v.contentDOM.querySelector("input[type=checkbox]")).not.toBeNull();
    expect(v.contentDOM.querySelector(".cm-md-table table")).not.toBeNull();
    expect(v.contentDOM.querySelector(".cm-md-hr")).not.toBeNull();
    expect(v.contentDOM.querySelector('[data-href="https://example.com"]')).not.toBeNull();
    expect(v.contentDOM.textContent).not.toContain("```");
    expect(v.state.readOnly).toBe(true);
  });

  it("reveals source only where the cursor is, in Live mode", async () => {
    const v = open("live");
    // Unfocused, Live reads like Read.
    expect(shown(v)[0]).toBe("Title");

    await focusAt(v, "Title");
    expect(shown(v)[0]).toBe("# Title");
    expect(shown(v)[4]).toBe("Some bold, em, code and a link.");

    await focusAt(v, "bold");
    const line = shown(v)[4];
    expect(shown(v)[0]).toBe("Title");
    expect(line).toContain("**bold**");
    expect(line).toContain("em,");
    expect(line).not.toContain("*em*");
    expect(line).not.toContain("https://");
  });

  it("marks the lines showing their source, and only those", async () => {
    // WebKit needs to be told when such a line stops: see `.cm-md-shown`.
    const v = open("live");
    const marked = () =>
      [...v.contentDOM.querySelectorAll(".cm-line.cm-md-shown")].map((line) => line.textContent ?? "");
    expect(marked()).toEqual([]);

    // Inside a code block, the whole block shows its fences.
    await focusAt(v, "let a");
    expect(marked()).toEqual(["```js", "let a = 1;", "```"]);

    // A selection across a rule shows it; moving off hides it again.
    const text = v.state.doc.toString();
    v.dispatch({ selection: EditorSelection.range(text.lastIndexOf("---"), text.length) });
    expect(marked()).toContain("---");
    await focusAt(v, "Title");
    expect(marked()).toEqual(["# Title"]);

    setMode(v, "read");
    expect(marked()).toEqual([]);
  });

  it("tells the stylesheet a table's columns, and keeps it a table to a screen reader", () => {
    // The stylesheet lays a table out as a grid of this many columns, and a
    // table displayed as anything else has no roles of its own in WebKit.
    const table = open("read").contentDOM.querySelector<HTMLElement>(".cm-md-table table")!;
    expect(table.style.getPropertyValue("--md-columns")).toBe("2");
    expect(table.getAttribute("role")).toBe("table");
    const roles = (selector: string) => [...table.querySelectorAll(selector)].map((el) => el.getAttribute("role"));
    expect(roles("thead, tbody")).toEqual(["rowgroup", "rowgroup"]);
    expect(roles("tr")).toEqual(["row", "row"]);
    expect(roles("th")).toEqual(["columnheader", "columnheader"]);
    expect(roles("td")).toEqual(["cell", "cell"]);
  });

  it("shows a table's source while the cursor is inside it", async () => {
    const v = open("live");
    expect(v.contentDOM.querySelector(".cm-md-table")).not.toBeNull();
    await focusAt(v, "| 1 |");
    expect(v.contentDOM.querySelector(".cm-md-table")).toBeNull();
    expect(shown(v)).toContain("| 1 | **2** |");
  });

  it("toggles a task by editing one character", () => {
    const v = open("live", "- [ ] todo\n- [x] done\n");
    const boxes = v.contentDOM.querySelectorAll<HTMLInputElement>("input[type=checkbox]");
    expect([...boxes].map((b) => b.checked)).toEqual([false, true]);
    boxes[0].dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true }));
    expect(v.state.doc.toString()).toBe("- [x] todo\n- [x] done\n");
  });

  it("renders footnote references and definitions", () => {
    const text = "Tokens rotate[^1] daily.\n\n[^1]: Unless revoked first.\n";
    const v = open("read", text);
    expect(shown(v)[0]).toBe("Tokens rotate1 daily.");
    expect(shown(v)[2]).toBe("1. Unless revoked first.");
    expect(v.contentDOM.querySelector("sup.cm-md-fn")?.textContent).toBe("1");
    expect(v.state.doc.toString()).toBe(text);
    v.destroy();
    // Brackets that aren't a link or a footnote are left alone.
    expect(shown(open("read", "See [TODO] and items[0]."))[0]).toBe("See [TODO] and items[0].");
    view?.destroy();
    // A bracketed caret that isn't a footnote is left alone.
    expect(shown(open("read", "x [^not a note] y"))[0]).toBe("x [^not a note] y");
  });

  it("shows images the host can resolve and leaves the rest as text", () => {
    const text = "![A diagram](img/flow.png) and ![remote](https://example.com/x.png)";
    const state = createState({
      text,
      mode: "read",
      resolveImage: (src) => (src.startsWith("http") ? null : `asset://project/${src}`),
    });
    view = new EditorView({ state, parent: document.body });
    forceParsing(view, view.state.doc.length, 5000);
    const images = view.contentDOM.querySelectorAll<HTMLImageElement>("img.cm-md-img");
    expect(images).toHaveLength(1);
    expect(images[0].getAttribute("src")).toBe("asset://project/img/flow.png");
    expect(images[0].alt).toBe("A diagram");
    expect(view.contentDOM.textContent).toContain("https://example.com/x.png");
  });

  it("does not let tasks be toggled in Read mode", () => {
    const v = open("read", "- [ ] todo\n");
    const box = v.contentDOM.querySelector<HTMLInputElement>("input[type=checkbox]")!;
    expect(box.disabled).toBe(true);
    box.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true }));
    expect(v.state.doc.toString()).toBe("- [ ] todo\n");
  });
});

describe("one document put in place of another", () => {
  const OTHER = "# Other\n\nSecond paragraph.\n";

  /** What opening another file does to the editor. */
  function swap(v: EditorView, text: string, selection?: { anchor: number; head: number }) {
    v.setState(createState({ text, mode: "live", selection }));
    forceParsing(v, v.state.doc.length, 5000);
  }

  it("opens with the cursor where it was left, kept inside the text", () => {
    const at = OTHER.indexOf("Second");
    const state = createState({ text: OTHER, mode: "live", selection: { anchor: at, head: at + 6 } });
    expect(state.selection.main.anchor).toBe(at);
    expect(state.selection.main.head).toBe(at + 6);
    // The file was cut short while it was closed.
    const short = createState({ text: "# Other", mode: "live", selection: { anchor: at, head: at + 6 } });
    expect(short.selection.main.head).toBe("# Other".length);
  });

  it("shows the source at the cursor when the keyboard never left", async () => {
    const v = open("live");
    await focusAt(v, "Title");
    swap(v, OTHER);
    takeKeyboard(v);
    expect(v.hasFocus).toBe(true);
    expect(shown(v)[0]).toBe("# Other");
  });

  // WebKit: a click on something that can't be selected (the sidebar) takes
  // focus from the document and leaves its caret behind.
  it("keeps the keyboard when only its caret was left in the document", async () => {
    const v = open("live");
    await focusAt(v, "Title");
    v.contentDOM.blur();
    document.getSelection()!.collapse(v.contentDOM, 2);
    expect(document.activeElement).toBe(document.body);
    expect(hasKeyboard(v)).toBe(true);

    const at = OTHER.indexOf("Second");
    swap(v, OTHER, { anchor: at, head: at });
    takeKeyboard(v);
    expect(v.hasFocus).toBe(true);
    // The page's caret is the editor's cursor, not wherever it was left.
    const caret = document.getSelection()!;
    expect(v.posAtDOM(caret.anchorNode!, caret.anchorOffset)).toBe(at);
    expect(shown(v)[0]).toBe("Other");
  });

  it("does not think the keyboard is in a document that can't be typed in", () => {
    const v = open("read");
    document.getSelection()!.collapse(v.contentDOM, 2);
    expect(hasKeyboard(v)).toBe(false);
  });

  it("does not think the keyboard is in the document while a field has it", async () => {
    const v = open("live");
    await focusAt(v, "Title");
    const field = document.body.appendChild(document.createElement("input"));
    field.focus();
    document.getSelection()!.collapse(v.contentDOM, 2);
    expect(hasKeyboard(v)).toBe(false);
  });
});
