// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { EditorView } from "@codemirror/view";
import { EditorSelection } from "@codemirror/state";
import { forceParsing } from "@codemirror/language";
import {
  cursorCharLeft,
  cursorCharRight,
  cursorGroupRight,
  cursorLineBoundaryForward,
  deleteCharForward,
  insertNewlineAndIndent,
  selectAll,
  selectCharRight,
  undo,
} from "@codemirror/commands";

import type { Mode } from "../types";
import {
  collapseAll,
  collapseSection,
  collapsed,
  expandAll,
  expandSection,
  foldKeys,
  folding,
  sectionsOf,
  toggleSection,
  unfoldAt,
  withFolds,
} from "./fold";
import { createState, external, setChanged, setMode } from "./setup";
import { Vim, getCM } from "./vim";

const DOC = [
  "# Title",
  "",
  "Intro.",
  "",
  "## Goals",
  "",
  "First goal.",
  "",
  "### Detail",
  "",
  "Fine print.",
  "",
  "## Plan",
  "",
  "Step one.",
  "",
  "## Empty",
  "",
  "## Last",
  "",
  "The end.",
  "",
].join("\n");

// jsdom lays nothing out. Where a section is on screen is checked in a
// browser; what is hidden and where the cursor may go is checked here.
Range.prototype.getClientRects ??= () => [] as unknown as DOMRectList;
Range.prototype.getBoundingClientRect ??= () => new DOMRect();

let view: EditorView | undefined;

function open(mode: Mode = "live", text = DOC, vim = false): EditorView {
  view = new EditorView({ state: createState({ text, mode, vim, extra: folding }), parent: document.body });
  forceParsing(view, view.state.doc.length, 5000);
  return view;
}

const at = (v: EditorView, needle: string, offset = 0) => v.state.doc.toString().indexOf(needle) + offset;
const cursor = (v: EditorView, needle: string, offset = 0) =>
  v.dispatch({ selection: EditorSelection.cursor(at(v, needle, offset)) });
const head = (v: EditorView) => v.state.selection.main.head;
/** The headings that are collapsed, as written. */
const shut = (v: EditorView) => collapsed(v.state).map((section) => v.state.doc.lineAt(section.at).text);
/** What a reader sees: the text of every line drawn. */
const shown = (v: EditorView) =>
  [...v.contentDOM.querySelectorAll(".cm-line")].map((line) => line.textContent ?? "");
const toggle = (v: EditorView, needle: string) => toggleSection(v, at(v, needle));

function press(v: EditorView, keys: string) {
  const cm = getCM(v)!;
  for (const key of keys.match(/<[^>]+>|./gs) ?? []) Vim.handleKey(cm, key, "user");
}

afterEach(() => {
  view?.destroy();
  view = undefined;
  document.body.innerHTML = "";
});

describe("the sections of a document", () => {
  it("are its headings that have something under them", () => {
    const v = open();
    const lines = sectionsOf(v.state).map((section) => v.state.doc.lineAt(section.at).text);
    expect(lines).toEqual(["# Title", "## Goals", "### Detail", "## Plan", "## Last"]);
  });

  it("run to the next heading of the same level or above", () => {
    const v = open();
    const text = (needle: string) => {
      const section = sectionsOf(v.state).find((s) => s.at === at(v, needle))!;
      return v.state.sliceDoc(section.from, section.to);
    };
    expect(text("## Goals")).toBe("\n\nFirst goal.\n\n### Detail\n\nFine print.");
    expect(text("### Detail")).toBe("\n\nFine print.");
    expect(text("# Title")).toBe(DOC.slice("# Title".length, -1));
  });

  it("leave out what only looks like a heading", () => {
    const text = [
      "---",
      "title: x",
      "# a comment",
      "---",
      "",
      "Underlined",
      "==========",
      "",
      "text",
      "",
      "```",
      "# code",
      "```",
      "",
      "> # quoted",
      "> text",
      "",
      "- # item",
      "  text",
      "",
    ].join("\n");
    const v = open("read", text);
    const sections = sectionsOf(v.state);
    expect(sections.map((s) => v.state.doc.lineAt(s.at).text)).toEqual(["Underlined"]);
    // What an underlined heading hides starts after the underline.
    expect(v.state.sliceDoc(sections[0].from - 3, sections[0].from)).toBe("===");
  });
});

describe("collapsing a section", () => {
  it("hides what is under its heading, in every mode", () => {
    for (const mode of ["read", "live", "source"] as const) {
      const v = open(mode);
      expect(toggle(v, "## Goals")).toBe(true);
      const lines = shown(v);
      expect(lines.some((line) => line.includes("Goals"))).toBe(true);
      expect(lines.join("\n")).not.toMatch(/First goal|Detail|Fine print/);
      expect(lines.join("\n")).toMatch(/Plan/);
      expect(v.contentDOM.querySelectorAll(".cm-md-folded").length).toBe(1);
      v.destroy();
    }
  });

  it("changes nothing in the document", () => {
    const source = "# Title  \r\n\r\ntext\t\r\n\r\n## More\r\n\r\n*  odd   spacing\r\n";
    const v = open("live", source);
    const before = v.state.doc.toString();
    toggle(v, "# Title");
    toggle(v, "# Title");
    collapseAll(v);
    expandAll(v);
    expect(v.state.doc.toString()).toBe(before);
  });

  it("puts an arrow beside each heading that has a section, and no other", () => {
    const v = open("read");
    const beside = [...v.contentDOM.querySelectorAll(".cm-md-fold")].map(
      (arrow) => arrow.closest(".cm-line")!.textContent,
    );
    expect(beside).toEqual(["Title", "Goals", "Detail", "Plan", "Last"]);
  });

  it("is done by a click on the arrow, and undone by one on the mark for what is hidden", () => {
    const v = open("read");
    const line = [...v.contentDOM.querySelectorAll(".cm-line")].find((l) => l.textContent === "Plan")!;
    const arrow = line.querySelector(".cm-md-fold-toggle")!;
    expect(arrow.getAttribute("aria-expanded")).toBe("true");
    arrow.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true }));
    expect(shut(v)).toEqual(["## Plan"]);
    expect(v.contentDOM.querySelector(".cm-md-fold-closed [aria-expanded=false]")).not.toBeNull();
    const mark = v.contentDOM.querySelector(".cm-md-folded")!;
    expect(mark.getAttribute("aria-label")).toBe("Expand section, 2 lines hidden");
    mark.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true }));
    expect(shut(v)).toEqual([]);
  });

  it("stays as it is from one mode to the next", async () => {
    const v = open("read");
    toggle(v, "## Goals");
    for (const mode of ["live", "source", "read"] as const) {
      await setMode(v, mode);
      expect(shut(v)).toEqual(["## Goals"]);
      expect(shown(v).join("\n")).not.toMatch(/First goal/);
    }
  });

  it("keeps a section inside it as that was", () => {
    const v = open();
    toggle(v, "### Detail");
    toggle(v, "## Goals");
    expect(shut(v)).toEqual(["## Goals", "### Detail"]);
    toggle(v, "## Goals");
    expect(shut(v)).toEqual(["### Detail"]);
    expect(shown(v).join("\n")).toMatch(/First goal/);
    expect(shown(v).join("\n")).not.toMatch(/Fine print/);
  });

  it("takes the cursor out of what it hides, to the end of the heading", () => {
    const v = open();
    cursor(v, "Fine print", 4);
    toggle(v, "## Goals");
    expect(head(v)).toBe(at(v, "## Goals") + "## Goals".length);
    expect(shut(v)).toEqual(["## Goals"]);
  });
});

describe("a collapsed section", () => {
  it("hides what is written under its heading later", () => {
    const v = open();
    toggle(v, "## Plan");
    v.dispatch({
      changes: { from: at(v, "Step one.") + "Step one.".length, insert: "\n\nStep two, from an agent." },
      annotations: external.of(true),
    });
    expect(shut(v)).toEqual(["## Plan"]);
    expect(shown(v).join("\n")).not.toMatch(/Step two/);
  });

  it("follows its heading as the document changes above it", () => {
    const v = open();
    toggle(v, "## Plan");
    v.dispatch({ changes: { from: 0, insert: "A line put in first.\n\n" } });
    v.dispatch({ changes: { from: at(v, "## Plan"), insert: "#" } });
    expect(shut(v)).toEqual(["### Plan"]);
  });

  it("is open again when its heading is deleted, or is no longer one", () => {
    const v = open();
    toggle(v, "## Plan");
    v.dispatch({ changes: { from: at(v, "## Plan"), to: at(v, "## Plan") + "## Plan\n".length } });
    expect(shut(v)).toEqual([]);
    expect(shown(v).join("\n")).toMatch(/Step one/);

    toggle(v, "## Goals");
    v.dispatch({ changes: { from: at(v, "## Goals"), to: at(v, "## Goals") + 3 } });
    expect(shut(v)).toEqual([]);
  });

  it("shows the bar for a change since last read beside its heading", () => {
    const v = open("read");
    toggle(v, "## Goals");
    const line = () => [...v.contentDOM.querySelectorAll(".cm-line")].find((l) => l.textContent?.includes("Goals"))!;
    expect(line().classList.contains("cm-changed")).toBe(false);
    const from = at(v, "Fine print");
    v.dispatch({ effects: setChanged.of({ ranges: [{ from, to: from + 4 }], author: "ai" }) });
    expect(line().className).toMatch(/cm-changed cm-changed-ai/);
    toggle(v, "## Goals");
    expect(line().classList.contains("cm-changed")).toBe(false);
  });
});

describe("the cursor beside a collapsed section", () => {
  const end = (v: EditorView, heading: string) => at(v, heading) + heading.length;

  it("steps over it with the arrow keys, both ways", () => {
    const v = open();
    toggle(v, "## Goals");
    cursor(v, "## Goals", "## Goals".length);
    cursorCharRight(v);
    // The blank line after what is hidden.
    expect(head(v)).toBe(at(v, "Fine print.") + "Fine print.".length + 1);
    expect(shut(v)).toEqual(["## Goals"]);
    cursorCharLeft(v);
    expect(head(v)).toBe(end(v, "## Goals"));
    cursorGroupRight(v);
    expect(head(v)).toBe(at(v, "Fine print.") + "Fine print.".length + 1);
    expect(shut(v)).toEqual(["## Goals"]);
  });

  it("is at the end of the heading after End", () => {
    const v = open();
    toggle(v, "## Goals");
    cursor(v, "## Goals", 4);
    cursorLineBoundaryForward(v);
    expect(head(v)).toBe(end(v, "## Goals"));
    expect(shut(v)).toEqual(["## Goals"]);
  });

  it("is never left at the end of what is hidden, where typing would be hidden too", () => {
    const v = open();
    toggle(v, "## Goals");
    v.dispatch({ selection: EditorSelection.cursor(at(v, "Fine print.") + "Fine print.".length) });
    expect(head(v)).toBe(end(v, "## Goals"));
    expect(shut(v)).toEqual(["## Goals"]);
  });

  it("hides a table or a diagram that comes straight under the heading", () => {
    const v = open("read", "## Table\n| a | b |\n|---|---|\n| 1 | 2 |\n\n## Next\n\ntext\n");
    toggle(v, "## Table");
    expect(v.contentDOM.querySelector(".cm-md-table")).toBeNull();
    expect(shown(v).filter((line) => line.trim())).toEqual(["Table", "Next", "text"]);
    toggle(v, "## Table");
    expect(v.contentDOM.querySelector(".cm-md-table")).not.toBeNull();
  });

  it("takes what is hidden into a selection extended across it", () => {
    const v = open();
    toggle(v, "## Goals");
    cursor(v, "## Goals", "## Goals".length);
    selectCharRight(v);
    const { from, to } = v.state.selection.main;
    expect(v.state.sliceDoc(from, to)).toBe("\n\nFirst goal.\n\n### Detail\n\nFine print.\n");
    expect(shut(v)).toEqual(["## Goals"]);
  });

  it("leaves Select All selecting everything", () => {
    const v = open();
    toggle(v, "# Title");
    selectAll(v);
    const { from, to } = v.state.selection.main;
    expect([from, to]).toEqual([0, v.state.doc.length]);
  });

  it("opens it when something goes to a place inside: Find, or undo", () => {
    const v = open();
    toggle(v, "## Goals");
    const from = at(v, "Fine");
    v.dispatch({ selection: EditorSelection.range(from, from + 4), userEvent: "select.search" });
    expect(shut(v)).toEqual([]);

    // A change made without the cursor, as ticking a task's box is: undo
    // doesn't take the cursor to it.
    v.dispatch({ changes: { from: at(v, "Step one."), insert: "Typed. " }, userEvent: "input.toggle" });
    toggle(v, "## Plan");
    expect(shown(v).join("\n")).not.toMatch(/Typed/);
    undo(v);
    expect(v.state.doc.toString()).not.toContain("Typed");
    expect(shut(v)).toEqual([]);
  });

  it("opens it when Return is pressed at the end of its heading", () => {
    const v = open();
    toggle(v, "## Plan");
    cursor(v, "## Plan", "## Plan".length);
    insertNewlineAndIndent(v);
    expect(shut(v)).toEqual([]);
  });

  it("keeps typing at the end of the heading in the heading", () => {
    const v = open();
    toggle(v, "## Plan");
    const pos = end(v, "## Plan");
    v.dispatch({ changes: { from: pos, insert: "s" }, selection: { anchor: pos + 1 }, userEvent: "input.type" });
    expect(shut(v)).toEqual(["## Plans"]);
    expect(head(v)).toBe(end(v, "## Plans"));
  });

  it("opens it when a key deletes into it", () => {
    const v = open();
    toggle(v, "## Plan");
    cursor(v, "## Plan", "## Plan".length);
    deleteCharForward(v);
    expect(v.state.doc.toString()).toContain("## Plan\nStep one.");
    expect(shut(v)).toEqual([]);
  });
});

describe("collapsing from the keyboard", () => {
  // The section is the one the reader is in: the cursor's, when it is in
  // view. jsdom has no view to be in. In Raw nothing is found on screen and
  // the cursor is used; in Edit an arrow is found, at the top.
  it("collapses the section the cursor is in, then the one that is in", () => {
    const v = open("source");
    cursor(v, "Fine print", 2);
    expect(collapseSection(v)).toBe(true);
    expect(shut(v)).toEqual(["### Detail"]);
    expect(head(v)).toBe(at(v, "### Detail") + "### Detail".length);
    collapseSection(v);
    expect(shut(v)).toEqual(["## Goals", "### Detail"]);
    expect(head(v)).toBe(at(v, "## Goals") + "## Goals".length);
  });

  it("expands the collapsed section the cursor's heading has", () => {
    const v = open("source");
    toggle(v, "## Plan");
    cursor(v, "Intro");
    expect(expandSection(v)).toBe(false);
    cursor(v, "## Plan", 3);
    expect(expandSection(v)).toBe(true);
    expect(shut(v)).toEqual([]);
  });

  it("collapses all to an outline, under a title that has the whole document", () => {
    const v = open("source");
    toggle(v, "### Detail");
    cursor(v, "Step one", 3);
    expect(collapseAll(v)).toBe(true);
    expect(shut(v)).toEqual(["## Goals", "### Detail", "## Plan", "## Last"]);
    expect(shown(v).filter((line) => line.trim())).toEqual([
      "# Title",
      "Intro.",
      "## Goals",
      "## Plan",
      "## Empty",
      "## Last",
    ]);
    expect(head(v)).toBe(at(v, "## Plan") + "## Plan".length);
    expect(collapseAll(v)).toBe(false);
  });

  it("collapses the top sections where there are several", () => {
    const v = open("live", "# One\n\ntext\n\n## Inner\n\ntext\n\n# Two\n\ntext\n");
    collapseAll(v);
    expect(shut(v)).toEqual(["# One", "# Two"]);
  });

  it("expands all", () => {
    const v = open();
    collapseAll(v);
    expect(expandAll(v)).toBe(true);
    expect(shut(v)).toEqual([]);
    expect(expandAll(v)).toBe(false);
  });
});

describe("going to a place that is hidden", () => {
  it("opens the sections that hide it, and no others", () => {
    const v = open();
    toggle(v, "### Detail");
    toggle(v, "## Goals");
    toggle(v, "## Plan");
    v.dispatch({ effects: unfoldAt(v.state, at(v, "Fine print")) });
    expect(shut(v)).toEqual(["## Plan"]);
    expect(unfoldAt(v.state, at(v, "Intro"))).toEqual([]);
  });
});

describe("what is collapsed, kept for another day", () => {
  it("is found again by each heading's line", () => {
    const v = open();
    toggle(v, "### Detail");
    toggle(v, "## Plan");
    const keys = foldKeys(v.state);
    expect(keys).toEqual([
      ["### Detail", 0],
      ["## Plan", 0],
    ]);
    // The file as it is the next day: more above, and a heading gone.
    const later = DOC.replace("# Title", "# Title\n\nA new opening.").replace("### Detail\n", "Detail\n");
    const state = withFolds(createState({ text: later, mode: "read", extra: folding }), keys);
    expect(collapsed(state).map((s) => state.doc.lineAt(s.at).text)).toEqual(["## Plan"]);
  });

  it("tells two headings that say the same apart", () => {
    const text = "## Notes\n\none\n\n## Notes\n\ntwo\n";
    const v = open("live", text);
    toggleSection(v, text.lastIndexOf("## Notes"));
    const keys = foldKeys(v.state);
    expect(keys).toEqual([["## Notes", 1]]);
    const state = withFolds(createState({ text, mode: "read", extra: folding }), keys);
    expect(collapsed(state).map((s) => s.at)).toEqual([text.lastIndexOf("## Notes")]);
  });

  it("is nothing when nothing is collapsed", () => {
    const v = open();
    expect(foldKeys(v.state)).toEqual([]);
    expect(withFolds(v.state, [])).toBe(v.state);
  });
});

describe("vim's keys for folds", () => {
  it("collapse and expand the section under the cursor", () => {
    const v = open("source", DOC, true);
    cursor(v, "Step one", 2);
    press(v, "zc");
    expect(shut(v)).toEqual(["## Plan"]);
    press(v, "zo");
    expect(shut(v)).toEqual([]);
    press(v, "za");
    expect(shut(v)).toEqual(["## Plan"]);
    press(v, "za");
    expect(shut(v)).toEqual([]);
  });

  it("collapse and expand everything", () => {
    const v = open("live", DOC, true);
    press(v, "zM");
    expect(shut(v)).toEqual(["## Goals", "## Plan", "## Last"]);
    press(v, "zR");
    expect(shut(v)).toEqual([]);
  });

  it("delete a collapsed heading's line and leave what was under it, in sight", () => {
    const v = open("source", DOC, true);
    cursor(v, "## Plan");
    press(v, "zc");
    press(v, "0dd");
    expect(v.state.doc.toString()).toContain("Step one.");
    expect(v.state.doc.toString()).not.toContain("## Plan");
    expect(shown(v).join("\n")).toMatch(/Step one/);
  });
});
