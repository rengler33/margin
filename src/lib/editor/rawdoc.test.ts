import { describe, expect, it } from "vitest";
import { ChangeSet, EditorState, Text } from "@codemirror/state";
import { applyToRaw, changedLines, changesBetween, fromRaw, rawOffset, rebase, serialize } from "./rawdoc";

/** A small deterministic PRNG so failures are reproducible. */
function rng(seed: number) {
  return () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 0x100000000;
  };
}

const SAMPLES: Record<string, string> = {
  empty: "",
  lf: "# Title\n\nBody text.\n\n- one\n- two\n",
  noTrailingNewline: "# Title\n\nBody",
  crlf: "# Title\r\n\r\nBody text.\r\n\r\n- one\r\n- two\r\n",
  mixed: "# Title\r\n\nBody\rtext.\r\n- one\n- two\r",
  bom: "﻿# Title\r\nBody\r\n",
  trailingSpaces: "line with two spaces  \nhard\\\nbreaks\t\n\n\n\n",
  unicode: "naïve — “quotes” 🙂\r\n日本語\n",
  onlyBreaks: "\r\n\r\r\n\n\r",
  table: "| a | b |\r\n|---|--:|\r\n| 1 | 2 |\r\n",
};

describe("fromRaw", () => {
  it("matches CodeMirror's own line splitting", () => {
    for (const raw of Object.values(SAMPLES)) {
      const doc = fromRaw(raw, "h");
      expect(doc.text).toBe(EditorState.create({ doc: raw }).doc.toString());
      expect(doc.text).not.toContain("\r");
    }
  });

  it("detects the prevailing line ending", () => {
    expect(fromRaw(SAMPLES.lf, "h").eol).toBe("\n");
    expect(fromRaw(SAMPLES.crlf, "h").eol).toBe("\r\n");
    expect(fromRaw("a\rb\rc\n", "h").eol).toBe("\r");
    expect(fromRaw("no breaks", "h").eol).toBe("\n");
    expect(fromRaw("a\r\nb\nc\n", "h").eol).toBe("\n");
  });

  it("maps offsets across CRLF breaks", () => {
    const doc = fromRaw("ab\r\ncd\r\nef", "h");
    expect(doc.text).toBe("ab\ncd\nef");
    expect([0, 2, 3, 5, 6, 8].map((o) => rawOffset(doc, o))).toEqual([0, 2, 4, 6, 8, 10]);
  });
});

describe("serialize", () => {
  it("round-trips an unedited document byte for byte", () => {
    for (const [name, raw] of Object.entries(SAMPLES)) {
      const doc = fromRaw(raw, "h");
      const state = EditorState.create({ doc: doc.text });
      expect(serialize(doc, state.doc), name).toBe(raw);
    }
  });

  it("round-trips through an edit and its undo", () => {
    const doc = fromRaw(SAMPLES.mixed, "h");
    const edited = doc.text.slice(0, 5) + "XYZ" + doc.text.slice(5);
    expect(serialize(doc, edited)).not.toBe(SAMPLES.mixed);
    expect(serialize(doc, doc.text)).toBe(SAMPLES.mixed);
  });

  it("only touches the edited range", () => {
    const raw = "one\r\ntwo\rthree\nfour\r\n";
    const doc = fromRaw(raw, "h");
    const at = doc.text.indexOf("three");
    const edited = doc.text.slice(0, at) + "THREE" + doc.text.slice(at + 5);
    expect(serialize(doc, edited)).toBe("one\r\ntwo\rTHREE\nfour\r\n");
  });

  it("gives inserted line breaks the file's own ending", () => {
    const crlf = fromRaw("a\r\nb\r\n", "h");
    expect(serialize(crlf, "a\nnew\nb\n")).toBe("a\r\nnew\r\nb\r\n");
    const lf = fromRaw("a\nb\n", "h");
    expect(serialize(lf, "a\nnew\nb\n")).toBe("a\nnew\nb\n");
  });

  it("can delete a CRLF line break", () => {
    const doc = fromRaw("a\r\nb\r\nc", "h");
    expect(serialize(doc, "ab\nc")).toBe("ab\r\nc");
  });

  it("leaves untouched lines identical under random edits", () => {
    const eols = ["\n", "\r\n", "\r"];
    for (let seed = 1; seed <= 300; seed++) {
      const rand = rng(seed);
      const pick = (n: number) => Math.floor(rand() * n);
      const lineCount = 1 + pick(12);
      const lines = Array.from({ length: lineCount }, (_, i) => ({
        body: `line ${i} ` + "x".repeat(pick(6)),
        eol: i === lineCount - 1 && rand() < 0.5 ? "" : eols[rand() < 0.7 ? pick(2) : 2],
      }));
      const raw = lines.map((l) => l.body + l.eol).join("");
      const doc = fromRaw(raw, "h");

      // Edit inside one line's body, never touching a line break.
      const target = pick(lineCount);
      const bodies = lines.map((l) => l.body);
      const cut = pick(bodies[target].length + 1);
      bodies[target] = bodies[target].slice(0, cut) + "✎" + bodies[target].slice(cut + pick(3));
      const edited = bodies
        .map((b, i) => b + (lines[i].eol ? "\n" : ""))
        .join("");

      const out = serialize(doc, edited);
      const expected = lines.map((l, i) => bodies[i] + l.eol).join("");
      expect(out, `seed ${seed}: ${JSON.stringify(raw)}`).toBe(expected);
      // And what we wrote reads back as what the editor shows.
      expect(fromRaw(out, "h").text).toBe(edited);
    }
  });

  it("always reads back as the buffer, whatever the edit", () => {
    for (let seed = 1; seed <= 5000; seed++) {
      const rand = rng(seed * 7919);
      const pick = (n: number) => Math.floor(rand() * n);
      const alphabet = ["a", "b", " ", "\n", "\r\n", "\r", "#", "*"];
      const gen = (n: number, plain = false) =>
        Array.from({ length: n }, () => alphabet[pick(plain ? 5 : alphabet.length)]).join("");
      const raw = gen(pick(40));
      const doc = fromRaw(raw, "h");
      const from = pick(doc.text.length + 1);
      const to = from + pick(doc.text.length - from + 1);
      // The buffer itself only ever holds "\n".
      const inserted = gen(pick(6), true).replace(/\r\n?/g, "\n");
      const edited = doc.text.slice(0, from) + inserted + doc.text.slice(to);

      const out = serialize(doc, edited);
      expect(fromRaw(out, "h").text, `seed ${seed}`).toBe(edited);
    }
  });
});

/** A long document, and the same with a word changed on every `every`th
 * line and a line added after it. */
function longDocument(lines: number, every: number) {
  const rand = rng(lines);
  const words = ["token", "session", "gateway", "request", "refresh", "the", "a", "of", "and", "is"];
  const line = (n: number) =>
    Array.from({ length: n }, () => words[Math.floor(rand() * words.length)]).join(" ");
  const before = Array.from({ length: lines }, (_, i) => (i % 3 ? `${i} ${line(60)}` : ""));
  const after = before.flatMap((text, i) =>
    text && i % every === 1 ? [text.replace(" the ", " THE ").replace(" a ", " "), `added ${line(40)}`] : [text],
  );
  return { before: before.join("\n") + "\n", after: after.join("\n") + "\n" };
}

describe("changedLines", () => {
  const lines = (from: string, to: string) =>
    changedLines(from, to).map((c) => [from.slice(c.fromA, c.toA), to.slice(c.fromB, c.toB)]);

  it("is the lines that differ, whole, each with its break", () => {
    expect(lines("one\ntwo\nthree\n", "one\n2\nthree\nfour\n")).toEqual([
      ["two\n", "2\n"],
      ["", "four\n"],
    ]);
    expect(lines("a\nb\nc\n", "a\nc\n")).toEqual([["b\n", ""]]);
    expect(lines("same\n", "same\n")).toEqual([]);
  });

  it("takes a last line that gained or lost its break as changed", () => {
    expect(lines("a\nb", "a\nb\n")).toEqual([["b", "b\n"]]);
  });

  it("tells every line apart in a document of many thousands", () => {
    // More different lines than there are characters to stand for them
    // falls back to one stretch; short of that, none may be confused.
    for (const count of [20_000, 70_000]) {
      const before = Array.from({ length: count }, (_, i) => `line ${i}`);
      const after = [...before];
      after[count - 7] = "changed";
      const found = changedLines(before.join("\n"), after.join("\n"));
      const text = (c: (typeof found)[number]) => after.join("\n").slice(c.fromB, c.toB);
      expect(found.map(text).join("")).toContain("changed");
      expect(changesBetween(before.join("\n"), after.join("\n")).apply(Text.of(before)).toString()).toBe(
        after.join("\n"),
      );
    }
  });
});

describe("changesBetween", () => {
  const apply = (text: string, changes: ChangeSet) => changes.apply(Text.of(text.split("\n"))).toString();

  it("turns one text into the other, whatever the edits", () => {
    for (let seed = 1; seed <= 2000; seed++) {
      const rand = rng(seed * 104729);
      const pick = (n: number) => Math.floor(rand() * n);
      const alphabet = ["a", "b", "c", " ", "\n", "\n", "#", "🙂"];
      const gen = (n: number) => Array.from({ length: n }, () => alphabet[pick(alphabet.length)]);
      const before = gen(pick(60));
      // A few edits here and there, as an agent's would be.
      const after = [...before];
      for (let edits = pick(5); edits > 0; edits--) after.splice(pick(after.length + 1), pick(4), ...gen(pick(5)));
      const from = before.join("");
      const to = after.join("");
      for (const limit of [undefined, { scanLimit: 4 }]) {
        expect(apply(from, changesBetween(from, to, limit)), `seed ${seed}`).toBe(to);
      }
    }
  });

  it("never reaches into a line that didn't change", () => {
    const { before, after } = longDocument(300, 7);
    const untouched = new Set(before.split("\n").filter((line) => after.split("\n").includes(line)));
    changesBetween(before, after).iterChanges((fromA, toA) => {
      // What is added between two lines takes nothing from either.
      if (toA === fromA) return;
      const first = before.lastIndexOf("\n", fromA - 1) + 1;
      const last = before.indexOf("\n", toA - 1);
      for (const line of before.slice(first, last).split("\n")) {
        expect(line === "" || !untouched.has(line), JSON.stringify(line)).toBe(true);
      }
    });
    expect(apply(before, changesBetween(before, after))).toBe(after);
  });

  it("stays quick when a long document changed in many places", () => {
    // Character by character over the whole of both, this took seconds: the
    // window stopped for that long whenever such a file was opened.
    const { before, after } = longDocument(1500, 7);
    const started = performance.now();
    const changes = changesBetween(before, after);
    const marked = changedLines(before, after);
    expect(performance.now() - started).toBeLessThan(500);
    expect(apply(before, changes)).toBe(after);
    expect(marked.length).toBeGreaterThan(100);
  });
});

describe("applyToRaw", () => {
  it("returns the original string for an empty change set", () => {
    const doc = fromRaw(SAMPLES.mixed, "h");
    expect(applyToRaw(doc, ChangeSet.empty(doc.text.length))).toBe(SAMPLES.mixed);
  });
});

describe("rebase", () => {
  const apply = (text: string, changes: ChangeSet) =>
    changes.apply(Text.of(text.split("\n"))).toString();

  it("is just their changes when the buffer is clean", () => {
    const base = "one\ntwo\nthree\n";
    const theirs = "one\n2\nthree\nfour\n";
    expect(apply(base, rebase(base, base, theirs))).toBe(theirs);
  });

  it("keeps both sides' edits when they don't overlap", () => {
    const base = "# Title\n\nfirst paragraph\n\nsecond paragraph\n";
    const mine = "# Title\n\nfirst paragraph, edited by me\n\nsecond paragraph\n";
    const theirs = "# Title\n\nfirst paragraph\n\nsecond paragraph, edited by them\n\nthird\n";
    expect(apply(mine, rebase(base, mine, theirs))).toBe(
      "# Title\n\nfirst paragraph, edited by me\n\nsecond paragraph, edited by them\n\nthird\n",
    );
  });

  it("converges with applying the edits in the other order", () => {
    const base = "alpha beta gamma delta\n";
    const mine = "alpha BETA gamma delta\n";
    const theirs = "alpha beta gamma DELTA epsilon\n";
    const viaMine = apply(mine, rebase(base, mine, theirs));
    const viaTheirs = apply(
      theirs,
      changesBetween(base, mine).map(changesBetween(base, theirs), true),
    );
    expect(viaMine).toBe(viaTheirs);
    expect(viaMine).toBe("alpha BETA gamma DELTA epsilon\n");
  });

  it("drops neither side when both insert at the same place", () => {
    const base = "list:\n";
    const merged = apply("list:\n- mine\n", rebase(base, "list:\n- mine\n", "list:\n- theirs\n"));
    expect(merged).toContain("- mine");
    expect(merged).toContain("- theirs");
  });
});
