import { describe, expect, it } from "vitest";
import type { Hunk } from "../types";
import { likeness, pairLines, tokens, wordPieces } from "./linediff";
import { buildRedline, splitLines } from "./redline";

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

/** Render a redline as text with {+ins+} and [-del-] markers. */
function show(oldText: string, newText: string, hunks: Hunk[]): string {
  const r = buildRedline(oldText, newText, hunks);
  let out = "";
  let pos = 0;
  for (const m of r.marks) {
    out += r.text.slice(pos, m.from);
    out += m.kind === "ins" ? `{+${r.text.slice(m.from, m.to)}+}` : `[-${r.text.slice(m.from, m.to)}-]`;
    pos = m.to;
  }
  return out + r.text.slice(pos);
}

describe("word diff", () => {
  it("tokenises words, spaces and punctuation", () => {
    expect(tokens("a  b-c, d.")).toEqual(["a", "  ", "b", "-", "c", ",", " ", "d", "."]);
  });

  it("reports changed words, deletions first", () => {
    expect(wordPieces("for current users.", "for existing users.")).toEqual([
      { kind: "same", text: "for " },
      { kind: "del", text: "current" },
      { kind: "ins", text: "existing" },
      { kind: "same", text: " users." },
    ]);
  });

  it("keeps a multi-word replacement as one change", () => {
    const pieces = wordPieces("cookie on the main domain.", "cookie scoped to auth.");
    expect(pieces.filter((p) => p.kind === "del")).toHaveLength(1);
    expect(pieces.filter((p) => p.kind === "ins")).toHaveLength(1);
  });
});

describe("pairLines", () => {
  it("pairs an edited line and leaves new lines unpaired", () => {
    expect(pairLines(["The cookie is on the main domain."], ["The cookie is scoped to auth.", "", "A new paragraph."])).toEqual([0]);
  });
  it("does not pair unrelated lines", () => {
    expect(pairLines(["alpha beta gamma"], ["something else entirely"])).toEqual([-1]);
  });
  it("never crosses pairs", () => {
    const pairs = pairLines(["one two three", "four five six"], ["four five six!", "one two three!"]);
    expect(pairs.filter((p) => p !== -1)).toHaveLength(1);
  });
});

describe("likeness", () => {
  // The score is worked out without building the pieces; they must agree.
  const drawn = (a: string, b: string) => {
    const same = wordPieces(a, b).reduce((n, p) => n + (p.kind === "same" ? p.text.length : 0), 0);
    return a.length + b.length ? (2 * same) / (a.length + b.length) : 1;
  };

  it("is the share of the two lines that the word diff leaves as it was", () => {
    const lines = [
      "",
      "   ",
      "- A file that isn't markdown can't be dragged.",
      "- Only a file the sidebar lists can be opened this way, so nothing outside the project is handed over.",
      "The cookie is on the main domain.",
      "The cookie is scoped to auth, and to auth alone.",
      "a  b-c, d.",
      "naïve — “quotes” 🙂 and 日本語",
      "one two three four five six seven eight nine ten",
      "ten nine eight seven six five four three two one",
      "one two 3 four five 6 seven eight 9 ten",
    ];
    for (const a of lines) for (const b of lines) expect(likeness(a, b), `${a} / ${b}`).toBe(drawn(a, b));
  });
});

describe("pairing a large change", () => {
  const words = "token session gateway request refresh expiry handler client storage cookie header audit".split(" ");
  let seed = 1;
  const next = () => (seed = (seed * 1664525 + 1013904223) >>> 0) / 0x100000000;
  const sentence = (vocabulary: string[], n: number) =>
    Array.from({ length: n }, () => vocabulary[Math.floor(next() * vocabulary.length)]).join(" ");

  it("pairs each rewritten paragraph with its original, quickly", () => {
    // Sixty long paragraphs, each on a subject of its own, each reworded.
    const before = Array.from({ length: 60 }, (_, i) =>
      sentence(Array.from({ length: 40 }, (_, w) => `${words[w % words.length]}${i}x${w}`), 90),
    );
    const after = before.map((line) => line.replace(/ \S+ /, " reworded ").replace(/ \S+$/, " ended."));
    const started = performance.now();
    const pairs = pairLines(before, after);
    // Every line against every other, diffed word by word, took seconds.
    expect(performance.now() - started).toBeLessThan(500);
    expect(pairs).toEqual(before.map((_, i) => i));
  });

  it("gives up on pairing rather than stall when it would take too long", () => {
    // Long lines made of the same few words, so none can be ruled out
    // without diffing it: as many lines again would be seconds of work.
    const line = () => sentence(words, 120);
    const before = Array.from({ length: 50 }, line);
    const after = Array.from({ length: 50 }, line);
    const started = performance.now();
    expect(pairLines(before, after)).toEqual(before.map(() => -1));
    expect(performance.now() - started).toBeLessThan(500);
  });
});

describe("buildRedline", () => {
  it("is the new document when nothing changed", () => {
    const r = buildRedline("a\nb\n", "a\nb\n", []);
    expect(r.text).toBe("a\nb");
    expect(r.marks).toEqual([]);
  });

  it("counts lines the way the engine does", () => {
    expect(splitLines("a\nb\n")).toEqual(["a", "b"]);
    expect(splitLines("a\n\nb")).toEqual(["a", "", "b"]);
    expect(splitLines("")).toEqual([]);
  });

  it("merges an edited line word by word", () => {
    const oldText = "# T\n\n- No change for current users.\n";
    const newText = "# T\n\n- No change for existing users.\n";
    expect(show(oldText, newText, [hunk(2, 1, 2, 1)])).toBe(
      "# T\n\n- No change for [-current-]{+existing+} users.",
    );
  });

  it("shows an edited paragraph inline and an added one whole", () => {
    const oldText = "## Token refresh\n\nTokens are stored in a cookie on the main domain.\n\n## Open\n";
    const newText =
      "## Token refresh\n\nTokens are stored in a cookie scoped to auth.\n\nIf two tabs refresh at once, reuse.\n\n## Open\n";
    const out = show(oldText, newText, [hunk(2, 1, 2, 3)]);
    expect(out).toContain("Tokens are stored in a cookie [-on the main domain-]{+scoped to auth+}.");
    expect(out).toContain("{+If two tabs refresh at once, reuse.+}");
    expect(out.endsWith("## Open")).toBe(true);
  });

  it("shows removed and added lines whole", () => {
    expect(show("a\nold line here\nb\n", "a\nb\nbrand new\n", [hunk(1, 1, 1, 0), hunk(3, 0, 2, 1)])).toBe(
      "a\n[-old line here-]\nb\n{+brand new+}",
    );
  });

  it("does not splice words across a change of block type", () => {
    const out = show("## Goals for the quarter\n", "### Goals for the quarter\n", [hunk(0, 1, 0, 1)]);
    expect(out).toBe("[-## Goals for the quarter-]\n{+### Goals for the quarter+}");
  });

  it("leaves table rows and fences whole", () => {
    const out = show("| a | one |\n", "| a | two |\n", [hunk(0, 1, 0, 1)]);
    expect(out).toBe("[-| a | one |-]\n{+| a | two |+}");
  });

  it("locates each change in the merged text", () => {
    const r = buildRedline("a\nb\nc\n", "a\nB\nc\nd\n", [hunk(1, 1, 1, 1), hunk(3, 0, 3, 1)]);
    expect(r.hunks.map((h) => r.text.slice(h.from, h.to))).toEqual(["b\nB", "d"]);
  });
});
