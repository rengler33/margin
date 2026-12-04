// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { EditorView } from "@codemirror/view";
import { forceParsing } from "@codemirror/language";

import type { FileDiff, Hunk } from "../types";
import { redlineState, showHunk, type HunkActions } from "./views";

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
