// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { EditorView } from "@codemirror/view";
import { forceParsing, syntaxTree } from "@codemirror/language";

import type { Mode } from "../types";
import { createState } from "../editor/setup";
import { frontmatterLines } from "./frontmatter";

describe("frontmatterLines", () => {
  const cases: Array<[string, string, number]> = [
    ["a closed block", "---\nname: x\n---\n# T\n", 3],
    ["an empty block", "---\n---\n# T\n", 2],
    ["a block ending the file", "---\na: 1\n---", 3],
    ["Windows line endings", "---\r\na: 1\r\n---\r\n# T\r\n", 3],
    ["blank lines inside", "---\na: 1\n\nb: 2\n---\n", 5],
    ["no frontmatter", "# T\n\ntext\n", 0],
    ["an unclosed block", "---\nname: x\n\n# T\n", 0],
    ["a rule, then prose, then a rule", "---\n\n# T\n\ntext\n\n---\n", 0],
    ["a blank line first", "\n---\na: 1\n---\n", 0],
    ["a longer run of dashes", "----\na: 1\n----\n", 0],
    ["dashes with something after", "--- \na: 1\n---\n", 0],
    ["a lone rule", "---", 0],
  ];
  for (const [name, text, lines] of cases) {
    it(`${lines ? "finds" : "ignores"} ${name}`, () => expect(frontmatterLines(text)).toBe(lines));
  }

  it("gives up on a block too long to be frontmatter", () => {
    expect(frontmatterLines(`---\n${"a: 1\n".repeat(20_000)}---\n`)).toBe(0);
  });
});

let view: EditorView | undefined;
afterEach(() => {
  view?.destroy();
  view = undefined;
});

function open(mode: Mode, text: string): EditorView {
  view = new EditorView({ state: createState({ text, mode }), parent: document.body });
  // The editor finishes parsing in the background; don't read it half done.
  forceParsing(view, view.state.doc.length, 5000);
  return view;
}

const DOC = "---\nname: full-send\ndescription: Ship it # really\n---\n\n# Title\n\nBody *text*.\n";

const lines = (v: EditorView) =>
  [...v.contentDOM.querySelectorAll(".cm-line")].map((line) => ({
    text: line.textContent ?? "",
    frontmatter: line.classList.contains("cm-md-frontmatter"),
    heading: line.classList.contains("cm-md-h"),
  }));

describe("frontmatter in the editor", () => {
  it("is shown as a block of YAML, not as a rule and a heading", () => {
    const got = lines(open("read", DOC));
    expect(got.slice(0, 4)).toEqual([
      { text: "frontmatter", frontmatter: true, heading: false },
      { text: "name: full-send", frontmatter: true, heading: false },
      { text: "description: Ship it # really", frontmatter: true, heading: false },
      { text: "", frontmatter: true, heading: false },
    ]);
    // The document proper is still markdown.
    expect(got.find((l) => l.text === "Title")).toEqual({ text: "Title", frontmatter: false, heading: true });
    expect(got.find((l) => l.text === "Body text.")).toBeTruthy();
  });

  it("highlights it as YAML", () => {
    const v = open("read", DOC);
    const names: string[] = [];
    syntaxTree(v.state).iterate({ enter: (n) => void names.push(n.name) });
    expect(names).toContain("Frontmatter");
    expect(names).toContain("Pair");
    expect(names).toContain("ATXHeading1");
  });

  it("leaves the text alone in Source mode", () => {
    const got = lines(open("source", DOC));
    expect(got.slice(0, 4).map((l) => l.text)).toEqual(["---", "name: full-send", "description: Ship it # really", "---"]);
    expect(got.some((l) => l.frontmatter)).toBe(false);
  });

  it("starts and stops being frontmatter as the closing fence comes and goes", () => {
    const v = open("live", "---\nname: x\n\n# Title\n");
    const names = () => {
      forceParsing(v, v.state.doc.length, 5000);
      const out: string[] = [];
      syntaxTree(v.state).iterate({ enter: (n) => void out.push(n.name) });
      return out;
    };
    expect(names()).not.toContain("Frontmatter");
    expect(names()).toContain("HorizontalRule");

    v.dispatch({ changes: { from: 12, insert: "---\n" } });
    expect(v.state.doc.toString()).toBe("---\nname: x\n---\n\n# Title\n");
    expect(names()).toContain("Frontmatter");
    expect(names()).not.toContain("HorizontalRule");
    expect(names()).toContain("ATXHeading1");

    v.dispatch({ changes: { from: 12, to: 16 } });
    expect(names()).not.toContain("Frontmatter");
    expect(names()).toContain("ATXHeading1");
  });

  it("does not treat a document that opens with a rule as frontmatter", () => {
    const got = lines(open("read", "---\n\n# Title\n\ntext\n\n---\n\nmore\n"));
    expect(got.some((l) => l.frontmatter)).toBe(false);
    expect(got.find((l) => l.text === "Title")?.heading).toBe(true);
  });
});
