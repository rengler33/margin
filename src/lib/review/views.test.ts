// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { EditorView } from "@codemirror/view";
import { forceParsing } from "@codemirror/language";

import type { FileDiff, Hunk } from "../types";
import { redlineState, showHunk, splitView, type HunkActions } from "./views";

// Drawing needs text measured, which jsdom can't do. The drawing made here
// says what it was drawn from, which is what these tests are about.
vi.mock("mermaid", () => ({
  default: {
    initialize: () => {},
    render: async (id: string, source: string) => ({
      svg: `<svg id="${id}"><desc>${source.replace(/&/g, "&amp;").replace(/</g, "&lt;")}</desc></svg>`,
    }),
  },
}));

const hunk = (oldStart: number, oldLines: number, newStart: number, newLines: number): Hunk => ({
  oldStart,
  oldLines,
  newStart,
  newLines,
  wordsAdded: 0,
  wordsRemoved: 0,
  author: null,
  section: null,
});

let view: EditorView | undefined;
afterEach(() => {
  view?.destroy();
  view = undefined;
});

function redline(oldText: string, newText: string, hunks: Hunk[]) {
  const actions: HunkActions = {
    canKeep: true,
    canRevert: true,
    onKeep: vi.fn(),
    onRevert: vi.fn(),
    onFocus: vi.fn(),
  };
  const built = redlineState({ hunks } as FileDiff, oldText, newText, actions, () => {});
  view = new EditorView({ state: built.state, parent: document.body });
  // The editor finishes parsing in the background; don't read it half done.
  forceParsing(view, view.state.doc.length, 5000);
  return { view, actions, redline: built.redline };
}

const rows = (v: EditorView) =>
  [...v.dom.querySelectorAll(".cm-md-table tr")].map((tr) => ({
    classes: tr.className,
    text: tr.textContent ?? "",
    marks: [...new Set([...tr.querySelectorAll("span.rv-ins, span.rv-del")].map((s) => s.className))].join(" "),
  }));

describe("a table in the redline", () => {
  it("is marked as part of the change that added it", () => {
    const before = "# T\n\nText.\n";
    const after = "# T\n\nText.\n\n| a | b |\n|---|---|\n| 1 | 2 |\n";
    const { view } = redline(before, after, [hunk(3, 0, 3, 4)]);

    const got = rows(view);
    expect(got.map((r) => r.text)).toEqual(["ab", "12"]);
    // Every row carries the change's bar, and the last one ends it.
    expect(got[0].classes).toBe("rv-hunk rv-author-none");
    expect(got[1].classes).toBe("rv-hunk rv-author-none rv-hunk-last");
    expect(got.map((r) => r.marks)).toEqual(["rv-ins", "rv-ins"]);
    // The change began above the table, so its heading is drawn there, once.
    expect(view.dom.querySelectorAll(".rv-hunk-head").length).toBe(1);
    expect(view.dom.querySelector(".cm-md-table .rv-hunk-head")).toBeNull();
  });

  it("marks only the rows that changed, each change with its own controls", () => {
    const before = "# T\n\n| a | b |\n|---|---|\n| 1 | 2 |\n| 3 | 4 |\n";
    const after = "# T\n\n| a | b |\n|---|---|\n| 1 | 9 |\n| 3 | 4 |\n| 5 | 6 |\n";
    const { view, actions } = redline(before, after, [hunk(4, 1, 4, 1), hunk(6, 0, 6, 1)]);

    expect(rows(view)).toEqual([
      { classes: "", text: "ab", marks: "" },
      { classes: "cm-md-table-aside", text: "RevertKeep", marks: "" },
      { classes: "rv-hunk rv-author-none rv-hunk-first", text: "12", marks: "rv-del" },
      { classes: "rv-hunk rv-author-none rv-hunk-last", text: "19", marks: "rv-ins" },
      { classes: "", text: "34", marks: "" },
      { classes: "cm-md-table-aside", text: "RevertKeep", marks: "" },
      { classes: "rv-hunk rv-author-none rv-hunk-first rv-hunk-last", text: "56", marks: "rv-ins" },
    ]);

    const keeps = view.dom.querySelectorAll<HTMLButtonElement>(".cm-md-table .rv-keep");
    keeps[1].click();
    expect(actions.onKeep).toHaveBeenCalledWith(1);
  });

  it("restyles in place when a change is focused, keeping its controls alive", () => {
    const before = "| a | b |\n|---|---|\n| 1 | 2 |\n";
    const after = "| a | b |\n|---|---|\n| 1 | 9 |\n";
    const { view, redline: built } = redline(before, after, [hunk(2, 1, 2, 1)]);

    const button = view.dom.querySelector(".cm-md-table .rv-revert")!;
    showHunk(view, built, 0);
    expect(button.isConnected).toBe(true);
    expect(rows(view)[2].classes).toContain("rv-hunk-focus");
  });
});

describe("a diagram in a comparison", () => {
  const diagram = (...lines: string[]) => ["```mermaid", ...lines, "```"].join("\n");
  const figures = (root: Element) =>
    [...root.querySelectorAll(".cm-md-mermaid")].map((figure) =>
      figure.classList.contains("cm-md-mermaid-under") ? "under" : "in place",
    );
  /** What each diagram under `root` was drawn from, once all are drawn. */
  const drawn = async (root: Element) => {
    await vi.waitFor(() => {
      const all = root.querySelectorAll(".cm-md-mermaid");
      expect(all.length).toBeGreaterThan(0);
      expect(root.querySelectorAll(".cm-md-mermaid-picture svg").length).toBe(all.length);
    });
    return [...root.querySelectorAll(".cm-md-mermaid-picture svg desc")].map((desc) => desc.textContent);
  };
  const lines = (root: Element) => [...root.querySelectorAll(".cm-line")].map((line) => line.textContent ?? "");

  describe("in the redline", () => {
    it("stays drawn when the change is somewhere else", async () => {
      const before = `# T\n\nText.\n${diagram("graph TD", "  A --> B")}\n\nEnd.\n`;
      const after = before.replace("Text.", "Words.");
      // The changed line is the one right above the diagram.
      const { view } = redline(before, after, [hunk(2, 1, 2, 1)]);
      expect(figures(view.dom)).toEqual(["in place"]);
      expect(await drawn(view.dom)).toEqual(["graph TD\n  A --> B"]);
      expect(lines(view.dom)).not.toContain("graph TD");
    });

    it("shows its source where it changed, and under it the diagram as it is now", async () => {
      const before = `# T\n\n${diagram("graph TD", "  A --> B", "  B --> C")}\n\nEnd.\n`;
      const after = `# T\n\n${diagram("graph TD", "  A --> B", "  B --> D", "  D --> E")}\n\nEnd.\n`;
      const { view } = redline(before, after, [hunk(5, 1, 5, 2)]);

      expect(figures(view.dom)).toEqual(["under"]);
      // The source says what changed, as any text would.
      expect(lines(view.dom)).toContain("  B --> CD");
      expect([...view.dom.querySelectorAll("span.rv-del")].map((s) => s.textContent).join("")).toBe("C");
      expect(view.dom.querySelectorAll(".rv-hunk-head").length).toBe(1);
      // What is struck out is not part of what is drawn.
      expect(await drawn(view.dom)).toEqual(["graph TD\n  A --> B\n  B --> D\n  D --> E"]);
    });

    it("draws a new diagram under its source, and doesn't draw one that has gone", async () => {
      const text = "# T\n\nText.\n";
      const withDiagram = `# T\n\nText.\n\n${diagram("pie", '  "a" : 1')}\n`;

      const added = redline(text, withDiagram, [hunk(3, 0, 3, 4)]);
      expect(figures(added.view.dom)).toEqual(["under"]);
      expect(await drawn(added.view.dom)).toEqual(['pie\n  "a" : 1']);
      added.view.destroy();

      const removed = redline(withDiagram, text, [hunk(3, 4, 3, 0)]);
      expect(figures(removed.view.dom)).toEqual([]);
      expect(lines(removed.view.dom)).toContain("pie");
    });

    it("shows the source for a change that is only a blank line", () => {
      const before = `${diagram("graph TD", "  A --> B", "  B --> C")}\n`;
      const after = `${diagram("graph TD", "  A --> B", "", "  B --> C")}\n`;
      const { view } = redline(before, after, [hunk(3, 0, 3, 1)]);
      // Drawn in place, its controls would have no line to sit on.
      expect(figures(view.dom)).toEqual(["under"]);
      expect(view.dom.querySelectorAll(".rv-hunk-head").length).toBe(1);
    });
  });

  describe("side by side", () => {
    let merge: ReturnType<typeof splitView> | undefined;
    afterEach(() => {
      merge?.destroy();
      merge = undefined;
      document.body.innerHTML = "";
    });
    const split = (oldText: string, newText: string) => {
      const actions: HunkActions = { canKeep: false, canRevert: false, onKeep: vi.fn(), onRevert: vi.fn(), onFocus: vi.fn() };
      merge = splitView(document.body, oldText, newText, [], actions);
      for (const editor of [merge.a, merge.b]) forceParsing(editor, editor.state.doc.length, 5000);
      return merge;
    };

    it("draws each side's own under its source when the diagram changed", async () => {
      const before = `# T\n\n${diagram("graph TD", "  A --> B")}\n\nEnd.\n`;
      const after = `# T\n\n${diagram("graph TD", "  A --> C")}\n\nEnd.\n`;
      const { a, b } = split(before, after);
      expect(figures(a.dom)).toEqual(["under"]);
      expect(figures(b.dom)).toEqual(["under"]);
      expect(await drawn(a.dom)).toEqual(["graph TD\n  A --> B"]);
      expect(await drawn(b.dom)).toEqual(["graph TD\n  A --> C"]);
      expect(lines(a.dom)).toContain("  A --> B");
      expect(lines(b.dom)).toContain("  A --> C");
    });

    it("leaves a diagram drawn when what changed is next to it", async () => {
      const before = `Text.\n${diagram("graph TD", "  A --> B")}\nEnd.\n`;
      const after = `Words.\n${diagram("graph TD", "  A --> B")}\nEnding.\n`;
      const { a, b } = split(before, after);
      expect(figures(a.dom)).toEqual(["in place"]);
      expect(figures(b.dom)).toEqual(["in place"]);
    });

    it("leaves it drawn when lines were put in above or below it", () => {
      const before = `${diagram("graph TD", "  A --> B")}\n`;
      const after = `New.\n\n${diagram("graph TD", "  A --> B")}\n\nNewer.\n`;
      const { a, b } = split(before, after);
      expect(figures(a.dom)).toEqual(["in place"]);
      expect(figures(b.dom)).toEqual(["in place"]);
    });

    it("shows a new diagram's source on the side that has it", async () => {
      const before = "# T\n\nText.\n";
      const after = `# T\n\nText.\n\n${diagram("pie", '  "a" : 1')}\n`;
      const { a, b } = split(before, after);
      expect(figures(a.dom)).toEqual([]);
      expect(figures(b.dom)).toEqual(["under"]);
      expect(await drawn(b.dom)).toEqual(['pie\n  "a" : 1']);
    });
  });
});
