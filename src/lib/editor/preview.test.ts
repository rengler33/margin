// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { EditorView } from "@codemirror/view";
import { EditorSelection } from "@codemirror/state";
import { forceParsing } from "@codemirror/language";

import type { Mode } from "../types";
import { setThreadMarks, threadClick, threadMarks } from "../threads/marks";
import { coordsAtPos, pageSelection } from "./preview";
import { createState, hasKeyboard, setMode, takeKeyboard, type EditorOptions } from "./setup";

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

function open(mode: Mode, text = DOC, options: Partial<EditorOptions> = {}): EditorView {
  view = new EditorView({ state: createState({ text, mode, ...options }), parent: document.body });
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

  it("keeps a table drawn with the cursor in it, and shows its source for a selection across it", async () => {
    // What is done with the cursor's cell is in tableedit.test.ts.
    const v = open("live");
    expect(v.contentDOM.querySelector(".cm-md-table")).not.toBeNull();
    await focusAt(v, "| 1 |");
    expect(v.contentDOM.querySelector(".cm-md-table")).not.toBeNull();
    const text = v.state.doc.toString();
    v.dispatch({ selection: EditorSelection.range(text.indexOf("| a |"), text.indexOf("**2**")) });
    // The keyboard comes back to the document from the cell it was in.
    await new Promise((resolve) => setTimeout(resolve, 30));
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

describe("a rendered table's text", () => {
  const TEXT = [
    "Before the table.",
    "",
    "| Risk | Chance | What to do |",
    "|------|:------:|------------|",
    "| Storms after a deploy | Medium | Jittered expiry, **per-client** backoff |",
    "| Clock skew | Low | 60s leeway on `exp`, see [the note](notes.md) |",
    "| Empty |  | a \\| b |",
    "",
    "After it.",
    "",
  ].join("\n");
  const at = (needle: string) => TEXT.indexOf(needle);

  /** The piece of a table's text that says `text`. */
  function piece(v: EditorView, text: string): Text {
    const walker = document.createTreeWalker(v.contentDOM.querySelector(".cm-md-table")!, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      if (node.nodeValue === text) return node as Text;
    }
    throw new Error(`no text "${text}" in the table`);
  }
  const cells = (v: EditorView) =>
    [...v.contentDOM.querySelectorAll(".cm-md-table tr")].map((tr) => [...tr.children].map((c) => c.textContent));
  /** Select in the page, as a drag does, and say what of the document that is. */
  function select(v: EditorView, from: [Node, number], to: [Node, number]) {
    getSelection()!.setBaseAndExtent(from[0], from[1], to[0], to[1]);
    const selected = pageSelection(v);
    return selected && v.state.sliceDoc(selected.from, selected.to);
  }

  it("is selected a letter at a time in Read, and that is a stretch of the source", () => {
    const v = open("read", TEXT);
    const cell = piece(v, "Clock skew");
    expect(select(v, [cell, 6], [cell, 10])).toBe("skew");
    // From one cell into another: the source between them comes too.
    expect(select(v, [cell, 6], [piece(v, "60s leeway on "), 3])).toBe("skew | Low | 60s");
    // Backwards is the same stretch.
    expect(select(v, [piece(v, "Low"), 3], [cell, 0])).toBe("Clock skew | Low");
    // Text that is drawn without its marks is where it is in the source.
    expect(select(v, [piece(v, "per-client"), 4], [piece(v, " backoff"), 8])).toBe("client** backoff");
    expect(select(v, [piece(v, "exp"), 0], [piece(v, "the note"), 3])).toBe("exp`, see [the");
    expect(select(v, [piece(v, "|"), 0], [piece(v, " b"), 2])).toBe("| b");
    expect(pageSelection(v)!.inTable).toBe(true);
  });

  it("ends a selection at the text before a place between cells, and starts one at the text after", () => {
    const v = open("read", TEXT);
    const row = piece(v, "Clock skew").parentElement!.parentElement!;
    // A triple click selects a cell up to the start of the next.
    expect(select(v, [row.children[0], 0], [row.children[1], 0])).toBe("Clock skew");
    expect(select(v, [row, 1], [row, 2])).toBe("Low");
    // Nothing of the document: the room between two cells.
    expect(select(v, [row.children[0], 1], [row.children[1], 0])).toBeNull();
  });

  it("is selected from outside the table to inside it", () => {
    const v = open("read", TEXT);
    const before = [...v.contentDOM.querySelectorAll(".cm-line")].find((l) => l.textContent === "Before the table.")!;
    expect(select(v, [before.firstChild!, 7], [piece(v, "Risk"), 4])).toBe(
      TEXT.slice(at("the table."), at("Risk") + 4),
    );
    const selected = pageSelection(v)!;
    expect(selected.inTable).toBe(true);
    // Outside any table it is CodeMirror's to say.
    expect(select(v, [before.firstChild!, 0], [before.firstChild!, 6])).toBe("Before");
    expect(pageSelection(v)!.inTable).toBe(false);
  });

  it("is found again when the table has moved down the document", () => {
    const v = open("read", TEXT);
    const cell = piece(v, "Clock skew");
    v.dispatch({ changes: { from: 0, insert: "A line put in above.\n\n" } });
    // The table was not drawn again; its text is where it now is.
    expect(piece(v, "Clock skew")).toBe(cell);
    expect(select(v, [cell, 6], [cell, 10])).toBe("skew");
  });

  it("knows its place in a table that is in a quote or a list", () => {
    const nested = "> | A | B |\n> |---|---|\n> | one | two |\n\n- | C | D |\n  |---|---|\n  | three | four |\n";
    const v = open("read", nested);
    const tables = [...v.contentDOM.querySelectorAll(".cm-md-table")];
    const text = (table: Element, value: string) => {
      const walker = document.createTreeWalker(table, NodeFilter.SHOW_TEXT);
      for (let node = walker.nextNode(); node; node = walker.nextNode()) if (node.nodeValue === value) return node;
      throw new Error(value);
    };
    expect(select(v, [text(tables[0], "one"), 0], [text(tables[0], "two"), 3])).toBe("one | two");
    expect(select(v, [text(tables[1], "three"), 1], [text(tables[1], "four"), 2])).toBe("hree | fo");
  });

  it("keeps an empty cell in its column", () => {
    const v = open("read", TEXT);
    expect(cells(v)[3]).toEqual(["Empty", "", "a | b"]);
    expect(cells(open("read", "| a | b | c |\n|---|---|---|\n|  | 2 |\n| 1 |  |  |\n")).slice(1)).toEqual([
      ["", "2", ""],
      ["1", "", ""],
    ]);
  });

  it("copies the markdown a selection in it covers", () => {
    const v = open("read", TEXT);
    const cell = piece(v, "per-client");
    getSelection()!.setBaseAndExtent(piece(v, "Medium"), 0, cell, 10);
    const copy = (target: Node) => {
      const copied: Record<string, string> = {};
      const event = new Event("copy", { bubbles: true, cancelable: true });
      Object.defineProperty(event, "clipboardData", {
        value: { setData: (type: string, value: string) => (copied[type] = value) },
      });
      target.dispatchEvent(event);
      return { copied, handled: event.defaultPrevented };
    };
    expect(copy(cell.parentElement!)).toEqual({
      copied: { "text/plain": "Medium | Jittered expiry, **per-client" },
      handled: true,
    });
  });

  it("is left to the browser to select in Read, and is typed into in Edit", () => {
    const followed: string[] = [];
    const v = open("read", TEXT, { onLink: (href) => followed.push(href) });
    const wrap = () => v.contentDOM.querySelector<HTMLElement>(".cm-md-table")!;
    // Focus is what keeps CodeMirror from putting the page's selection back.
    expect(wrap().tabIndex).toBe(-1);
    const press = (target: Element) => {
      const event = new MouseEvent("mousedown", { bubbles: true, cancelable: true, button: 0 });
      target.dispatchEvent(event);
      return event.defaultPrevented;
    };
    // CodeMirror takes a press it handles from the browser; this one it leaves.
    expect(press(piece(v, "Clock skew").parentElement!)).toBe(false);
    // The cursor goes into the table all the same: Edit opens with it there.
    const { head } = v.state.selection.main;
    expect(head).toBeGreaterThanOrEqual(at("| Risk"));
    expect(head).toBeLessThan(at("After it."));
    // A link is followed, as it is anywhere in Read.
    expect(press(piece(v, "the note").parentElement!)).toBe(true);
    expect(followed).toEqual(["notes.md"]);

    const table = wrap();
    setMode(v, "live");
    // The same table, and a press on a cell is now the start of typing in
    // it (tableedit.test.ts), which takes the press from the browser.
    expect(wrap()).toBe(table);
    expect(table.hasAttribute("tabindex")).toBe(false);
    expect(press(piece(v, "Clock skew").parentElement!)).toBe(true);
    expect(v.state.selection.main.head).toBe(at("Clock skew") + "Clock skew".length);
  });

  it("shows a thread's highlight, which a line would", () => {
    const chosen: number[] = [];
    const v = open("read", TEXT, { extra: [threadMarks, threadClick.of((id) => chosen.push(id))] });
    const marks = () =>
      [...v.contentDOM.querySelectorAll<HTMLElement>(".cm-md-table .cm-thread")].map(
        (el) => `${el.dataset.thread} ${el.className.replace("cm-thread ", "")}: ${el.textContent}`,
      );
    expect(marks()).toEqual([]);

    // One thread on part of a cell, one from a cell into the next, across
    // marks that aren't drawn.
    const threads = [
      { id: 7, from: at("skew"), to: at("skew") + 4, kind: "question" as const },
      { id: 8, from: at("expiry"), to: at("backoff") + 4, kind: "note" as const },
    ];
    v.dispatch({ effects: setThreadMarks.of({ marks: threads, active: 8 }) });
    expect(marks()).toEqual([
      "8 cm-thread-note cm-thread-active: expiry, ",
      "8 cm-thread-note cm-thread-active: per-client",
      "8 cm-thread-note cm-thread-active:  back",
      "7 cm-thread-question: skew",
    ]);
    // The text around a highlight is still where it is in the source.
    expect(select(v, [piece(v, "Clock "), 0], [piece(v, "skew"), 4])).toBe("Clock skew");
    expect(select(v, [piece(v, "off"), 0], [piece(v, "off"), 3])).toBe("off");

    // A click on one chooses its thread; the end of a drag does not.
    v.contentDOM.querySelector<HTMLElement>('.cm-md-table [data-thread="7"]')!.click();
    expect(chosen).toEqual([]);
    getSelection()!.removeAllRanges();
    v.contentDOM.querySelector<HTMLElement>('.cm-md-table [data-thread="7"]')!.click();
    expect(chosen).toEqual([7]);

    // The highlights follow the text as it is edited above the table.
    v.dispatch({ effects: setThreadMarks.of({ marks: threads.slice(0, 1), active: null }) });
    expect(marks()).toEqual(["7 cm-thread-question: skew"]);
    setMode(v, "live");
    expect(marks()).toEqual(["7 cm-thread-question: skew"]);
  });

  it("says where a row is, where CodeMirror says where the table is", () => {
    const v = open("read", TEXT);
    const asked: Element[] = [];
    const box = Element.prototype.getBoundingClientRect;
    Element.prototype.getBoundingClientRect = function () {
      asked.push(this);
      return box.call(this);
    };
    try {
      coordsAtPos(v, at("skew"));
      expect(asked.at(-1)).toBe(piece(v, "Clock skew").parentElement);
      // The cell, whatever the text in it is drawn as.
      coordsAtPos(v, at("per-client"));
      expect(asked.at(-1)).toBe(piece(v, "per-client").parentElement!.closest("td"));
    } finally {
      Element.prototype.getBoundingClientRect = box;
    }
  });
});
