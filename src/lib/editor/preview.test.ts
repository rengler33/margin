// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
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

// Diagrams are drawn by a package that measures text, which jsdom can't.
// What is tested here is which blocks are diagrams and what they are asked
// to draw; `mermaid.test.ts` has what is done with the drawing.
const diagrams = vi.hoisted(() => ({ asked: [] as string[] }));
vi.mock("mermaid", () => ({
  default: {
    initialize: () => {},
    render: async (id: string, source: string) => {
      diagrams.asked.push(source);
      // A drawing is kept and shown again, so what a figure shows is read
      // from the figure: here, the source it was drawn from.
      const text = source.replace(/&/g, "&amp;").replace(/</g, "&lt;");
      return { svg: `<svg id="${id}"><desc>${text}</desc></svg>` };
    },
  },
}));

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

describe("diagrams", () => {
  const FLOW = "graph TD\n  A[Open] --> B[Draw]";
  const fenced = (source: string, info = "mermaid") => `# T\n\nBefore.\n\n\`\`\`${info}\n${source}\n\`\`\`\n\nAfter.\n`;
  const TEXT = fenced(FLOW);

  const figures = (v: EditorView) =>
    [...v.dom.querySelectorAll(".cm-md-mermaid")].map((figure) =>
      figure.classList.contains("cm-md-mermaid-under") ? "under" : "in place",
    );
  /** What the diagram on the page was drawn from, once it is drawn. */
  const asked = async (v: EditorView) => {
    await vi.waitFor(() => expect(v.dom.querySelector(".cm-md-mermaid-picture svg")).not.toBeNull());
    return v.dom.querySelector(".cm-md-mermaid-picture svg desc")?.textContent;
  };

  it("draws a block marked mermaid in place of its source, in Read and Edit", async () => {
    for (const mode of ["read", "live"] as const) {
      const v = open(mode, TEXT);
      expect(figures(v)).toEqual(["in place"]);
      expect(shown(v)).toEqual(["T", "", "Before.", "", "", "After.", ""]);
      expect(await asked(v)).toBe(FLOW);
      v.destroy();
    }
  });

  it("leaves it as text in Raw", () => {
    const v = open("source", TEXT);
    expect(figures(v)).toEqual([]);
    expect(shown(v).join("\n")).toBe(TEXT);
  });

  it("never changes the document", async () => {
    const v = open("read", TEXT);
    for (const next of ["live", "source", "read", "live"] as const) {
      setMode(v, next);
      expect(v.state.doc.toString()).toBe(TEXT);
    }
    await focusAt(v, "A[Open]");
    expect(v.state.doc.toString()).toBe(TEXT);
    expect(v.state.readOnly).toBe(false);
  });

  it("goes back to text in Raw and is drawn again on coming back", () => {
    const v = open("read", TEXT);
    setMode(v, "source");
    expect(figures(v)).toEqual([]);
    setMode(v, "read");
    expect(figures(v)).toEqual(["in place"]);
  });

  it("is any info string that starts with the word, in any case", () => {
    for (const info of ["mermaid", "Mermaid", "mermaid title=flow"]) {
      const v = open("read", fenced(FLOW, info));
      expect(figures(v), info).toEqual(["in place"]);
      v.destroy();
    }
  });

  it("leaves alone what isn't a finished diagram", () => {
    const not: Record<string, string> = {
      "another language": fenced(FLOW, "js"),
      "a longer word": fenced(FLOW, "mermaidjs"),
      "no info": fenced(FLOW, ""),
      "nothing in it": "```mermaid\n```\n",
      "only blank lines in it": "```mermaid\n\n   \n```\n",
      "no closing fence": "Text.\n\n```mermaid\ngraph TD\n  A --> B\n\nMore text.\n",
      "an indented code block": "Text.\n\n    mermaid\n    graph TD\n",
      // Drawn in place of its lines, it would take the list's marker too.
      "a fence that shares its line": "- ```mermaid\n  graph TD\n    A --> B\n  ```\n",
    };
    for (const [what, text] of Object.entries(not)) {
      const v = open("read", text);
      expect(figures(v), what).toEqual([]);
      expect(v.state.doc.toString()).toBe(text);
      v.destroy();
    }
  });

  it("draws what the block says, without what it is nested in", async () => {
    const nested: Record<string, string> = {
      "a list item": "- item\n\n  ```mermaid\n  graph TD\n    A --> B\n  ```\n\nAfter.\n",
      "a quote": "> ```mermaid\n> graph TD\n>   A --> B\n> ```\n\nAfter.\n",
      "a quote in a list": "1. item\n\n   > ```mermaid\n   > graph TD\n   >   A --> B\n   > ```\n",
      "tildes": "~~~mermaid\ngraph TD\n  A --> B\n~~~\n",
      "a longer fence": "`````mermaid\ngraph TD\n  A --> B\n`````\n",
    };
    for (const [what, text] of Object.entries(nested)) {
      const v = open("read", text);
      expect(figures(v), what).toEqual(["in place"]);
      expect(await asked(v), what).toBe("graph TD\n  A --> B");
      v.destroy();
    }
  });

  it("keeps blank lines and trailing spaces, which some diagrams read", async () => {
    const source = "sequenceDiagram\n\n  A->>B: hi  \n\n  B->>A: yo";
    expect(await asked(open("read", fenced(source)))).toBe(source);
  });

  it("draws each of several, and the same one twice", async () => {
    const v = open("read", `${fenced(FLOW)}\n${fenced("pie\n  a: 1")}\n${fenced(FLOW)}`);
    expect(figures(v)).toEqual(["in place", "in place", "in place"]);
    await vi.waitFor(() => expect(v.dom.querySelectorAll(".cm-md-mermaid-picture svg").length).toBe(3));
  });

  it("shows its source where the cursor is, in Edit, with the diagram under it", async () => {
    const v = open("live", TEXT);
    expect(figures(v)).toEqual(["in place"]);

    await focusAt(v, "A[Open]");
    expect(figures(v)).toEqual(["under"]);
    expect(shown(v)).toEqual(["T", "", "Before.", "", "```mermaid", "graph TD", "  A[Open] --> B[Draw]", "```", "", "After.", ""]);
    // Under the closing fence, before the blank line that follows.
    const figure = v.dom.querySelector(".cm-md-mermaid")!;
    expect(figure.previousElementSibling?.textContent).toBe("```");
    expect(await asked(v)).toBe(FLOW);

    // On either fence counts as inside.
    await focusAt(v, "```mermaid");
    expect(figures(v)).toEqual(["under"]);

    await focusAt(v, "After");
    expect(figures(v)).toEqual(["in place"]);
    expect(shown(v)).not.toContain("graph TD");
  });

  it("never shows its source in Read, wherever the selection is", async () => {
    const v = open("read", TEXT);
    await focusAt(v, "A[Open]");
    expect(figures(v)).toEqual(["in place"]);
  });

  it("follows the source as it is typed", async () => {
    const v = open("live", TEXT);
    await focusAt(v, "A[Open]");
    await asked(v);
    const figure = v.dom.querySelector(".cm-md-mermaid")!;

    const at = TEXT.indexOf("B[Draw]") + "B[Draw]".length;
    v.dispatch({ changes: { from: at, insert: "\n  B --> C" }, selection: { anchor: at + 10 } });
    // The same figure, kept on the page while the new one is drawn.
    expect(v.dom.querySelector(".cm-md-mermaid")).toBe(figure);
    await vi.waitFor(() => expect(diagrams.asked.at(-1)).toBe(`${FLOW}\n  B --> C`), { timeout: 2000 });

    // Emptied, there is nothing to draw, and it is a code block again.
    const from = TEXT.indexOf("graph TD");
    v.dispatch({ changes: { from, to: at + 10 }, selection: { anchor: from } });
    expect(figures(v)).toEqual([]);
  });

  it("becomes a diagram when its closing fence is typed", async () => {
    const open_ = "Text.\n\n```mermaid\ngraph TD\n  A --> B\n";
    const v = open("live", open_);
    await focusAt(v, "A -->");
    expect(figures(v)).toEqual([]);
    v.dispatch({ changes: { from: open_.length, insert: "```\n\nMore.\n" }, selection: { anchor: open_.length + 3 } });
    forceParsing(v, v.state.doc.length, 5000);
    expect(figures(v)).toEqual(["under"]);
    await focusAt(v, "More");
    expect(figures(v)).toEqual(["in place"]);
  });
});
