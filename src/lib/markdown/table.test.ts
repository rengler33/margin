import { describe, expect, it } from "vitest";
import {
  alignments,
  cellText,
  columnWidth,
  deleteColumn,
  deleteRow,
  insertColumn,
  insertRow,
  parseRow,
  setAlign,
  setCell,
  type Change,
  type TableSource,
} from "./table";

/** A table from its text: the header on the first line. */
function table(text: string): TableSource {
  let at = 0;
  const rows = text.split("\n").map((line) => {
    const prefix = /^(\s*>\s?|\s*)/.exec(line)![0];
    const row = { from: at + prefix.length, text: line.slice(prefix.length), prefix };
    at += line.length + 1;
    return row;
  });
  return { header: rows[0], delimiter: rows[1], rows: rows.slice(2) };
}

function apply(text: string, changes: Change[]): string {
  for (const { from, to, insert } of [...changes].sort((a, b) => b.from - a.from)) {
    text = text.slice(0, from) + insert + text.slice(to);
  }
  return text;
}

const texts = (row: string) => parseRow(row).cells.map((c) => row.slice(c.textFrom, c.textTo));

describe("a row's cells", () => {
  it("are what is between its pipes", () => {
    expect(texts("| a | b |")).toEqual(["a", "b"]);
    expect(texts("a | b")).toEqual(["a", "b"]);
    expect(texts("| a | b")).toEqual(["a", "b"]);
    expect(texts("|a|b|")).toEqual(["a", "b"]);
  });
  it("keep an empty cell", () => {
    expect(texts("| a |  | c |")).toEqual(["a", "", "c"]);
    expect(texts("| a || c |")).toEqual(["a", "", "c"]);
    expect(texts("|  |  |")).toEqual(["", ""]);
  });
  it("take an escaped pipe as text", () => {
    expect(texts("| a \\| b | `c \\| d` |")).toEqual(["a \\| b", "`c \\| d`"]);
    expect(texts("| a \\\\| b |")).toEqual(["a \\\\", "b"]);
  });
  it("say whether the row opens and closes with a pipe", () => {
    expect(parseRow("| a | b |")).toMatchObject({ leading: true, trailing: true });
    expect(parseRow("a | b")).toMatchObject({ leading: false, trailing: false });
  });
  it("put an empty cell's text after its first space", () => {
    const [cell] = parseRow("|   |").cells;
    expect([cell.from, cell.to, cell.textFrom, cell.textTo]).toEqual([1, 4, 2, 2]);
  });
});

describe("alignments", () => {
  it("are read from the colons", () => {
    expect(alignments("|---|:--|:-:|--:|")).toEqual([null, "left", "center", "right"]);
  });
});

describe("what is typed into a cell", () => {
  it("has its pipes escaped and its line breaks taken out", () => {
    expect(cellText("a | b")).toBe("a \\| b");
    expect(cellText("a \\| b")).toBe("a \\| b");
    expect(cellText("one\ntwo")).toBe("one two");
  });
});

describe("setting a cell", () => {
  const plain = "| a | b |\n|---|---|\n| one | two |";
  const set = (text: string, row: number, column: number, value: string, width: number | null = null) => {
    const result = setCell(table(text), row, column, value, width)!;
    const out = apply(text, result.changes);
    return { out, at: out.slice(result.at, result.at + value.length) };
  };

  it("changes that cell's text and nothing else", () => {
    expect(set(plain, 1, 1, "three")).toEqual({ out: "| a | b |\n|---|---|\n| one | three |", at: "three" });
    expect(set(plain, 0, 0, "A")).toEqual({ out: "| A | b |\n|---|---|\n| one | two |", at: "A" });
  });
  it("changes only the letters that differ", () => {
    const { changes } = setCell(table(plain), 1, 0, "once")!;
    expect(changes).toEqual([{ from: 24, to: 24, insert: "c" }]);
  });
  it("keeps the spaces a cell had round its text", () => {
    expect(set("|a|b|\n|-|-|\n|one|two|", 1, 0, "1").out).toBe("|a|b|\n|-|-|\n|1|two|");
    expect(set("|  a  | b |\n|---|---|", 0, 0, "A").out).toBe("|  A  | b |\n|---|---|");
  });
  it("empties a cell and fills an empty one", () => {
    expect(set(plain, 1, 0, "").out).toBe("| a | b |\n|---|---|\n|  | two |");
    expect(set("| a | b |\n|---|---|\n|  | two |", 1, 0, "x")).toEqual({
      out: "| a | b |\n|---|---|\n| x | two |",
      at: "x",
    });
    expect(set("| a | b |\n|---|---|\n|| two |", 1, 0, "x").out).toBe("| a | b |\n|---|---|\n| x | two |");
  });
  it("adds the cells a short row leaves out", () => {
    const short = "| a | b | c |\n|---|---|---|\n| one |";
    expect(set(short, 1, 2, "x")).toEqual({ out: "| a | b | c |\n|---|---|---|\n| one |  | x |", at: "x" });
    expect(set("| a | b |\n|---|---|\n| one", 1, 1, "x").out).toBe("| a | b |\n|---|---|\n| one | x |");
    expect(setCell(table(short), 1, 2, "")!.changes).toEqual([]);
  });
  it("keeps a backslash from escaping the pipe after it", () => {
    expect(set("|a|b|\n|-|-|", 0, 0, "a\\").out).toBe("|a\\ |b|\n|-|-|");
  });

  const lined = "| Name  | Qty |\n|-------|----:|\n| Apple |  12 |\n| Fig   |   3 |";
  it("keeps the pipes lined up where they were and the text fits", () => {
    expect(columnWidth(table(lined), 0)).toBe(7);
    expect(set(lined, 2, 0, "Kiwi", 7).out.split("\n")[3]).toBe("| Kiwi  |   3 |");
    expect(set(lined, 2, 0, "", 7).out.split("\n")[3]).toBe("|       |   3 |");
    expect(set(lined, 1, 0, "Pear", 7)).toMatchObject({ at: "Pear" });
  });
  it("keeps text set to the right on the right", () => {
    expect(set(lined, 2, 1, "40", 5).out.split("\n")[3]).toBe("| Fig   |  40 |");
  });
  it("lets the row grow when the text doesn't fit", () => {
    expect(set(lined, 2, 0, "Clementine", 7).out.split("\n")[3]).toBe("| Clementine |   3 |");
  });
  it("finds no width where the pipes don't line up", () => {
    expect(columnWidth(table(plain), 0)).toBeNull();
  });
});

describe("rows", () => {
  const text = "| a | b |\n|---|---|\n| one | two |\n| three | four |";
  it("are added as wide as the dashes", () => {
    expect(apply(text, insertRow(table(text), 0))).toBe("| a | b |\n|---|---|\n|   |   |\n| one | two |\n| three | four |");
    expect(apply(text, insertRow(table(text), 2))).toBe("| a | b |\n|---|---|\n| one | two |\n| three | four |\n|   |   |");
    expect(apply(text, insertRow(table(text), 1)).split("\n")[3]).toBe("|   |   |");
  });
  it("have room to type in whatever the dashes are", () => {
    const tight = "|a|b|\n|-|:-:|";
    expect(apply(tight, insertRow(table(tight), 0))).toBe("|a|b|\n|-|:-:|\n|  |   |");
    const bare = "a | b\n--- | ---";
    expect(apply(bare, insertRow(table(bare), 0))).toBe("a | b\n--- | ---\n|    |    |");
  });
  it("are added inside a quote or a list as the rows there are", () => {
    const quoted = "> | a |\n> |---|\n> | one |";
    expect(apply(quoted, insertRow(table(quoted), 1))).toBe("> | a |\n> |---|\n> | one |\n> |   |");
  });
  it("are taken out whole", () => {
    expect(apply(text, deleteRow(table(text), 0))).toBe("| a | b |\n|---|---|\n| three | four |");
    expect(apply(text, deleteRow(table(text), 1))).toBe("| a | b |\n|---|---|\n| one | two |");
    expect(deleteRow(table(text), 2)).toEqual([]);
  });
});

describe("columns", () => {
  const text = "| a | b |\n|---|---|\n| one | two |";
  it("are added before a column or after the last", () => {
    expect(apply(text, insertColumn(table(text), 0))).toBe("|   | a | b |\n|---|---|---|\n|   | one | two |");
    expect(apply(text, insertColumn(table(text), 1))).toBe("| a |   | b |\n|---|---|---|\n| one |   | two |");
    expect(apply(text, insertColumn(table(text), 2))).toBe("| a | b |   |\n|---|---|---|\n| one | two |   |");
  });
  it("are written as the dashes beside them are", () => {
    const spaced = "| a | b |\n| --- | --- |\n| one | two |";
    expect(apply(spaced, insertColumn(table(spaced), 2))).toBe("| a | b |     |\n| --- | --- | --- |\n| one | two |     |");
  });
  it("are added to rows with no outer pipes", () => {
    const bare = "a | b\n--- | ---\none | two";
    expect(apply(bare, insertColumn(table(bare), 0))).toBe("|   |a | b\n|---|--- | ---\n|   |one | two");
    expect(apply(bare, insertColumn(table(bare), 2))).toBe("a | b |     |\n--- | --- | --- |\none | two |     |");
  });
  it("leave a short row short", () => {
    const short = "| a | b | c |\n|---|---|---|\n| one |";
    expect(apply(short, insertColumn(table(short), 3)).split("\n")[2]).toBe("| one |");
  });
  it("are taken out of every row", () => {
    expect(apply(text, deleteColumn(table(text), 0))).toBe("| b |\n|---|\n| two |");
    expect(apply(text, deleteColumn(table(text), 1))).toBe("| a |\n|---|\n| one |");
    const bare = "a | b\n--- | ---\none | two";
    expect(apply(bare, deleteColumn(table(bare), 1))).toBe("a\n---\none");
  });
  it("are never all taken out", () => {
    const one = "| a |\n|---|";
    expect(deleteColumn(table(one), 0)).toEqual([]);
  });
  it("are aligned by the colons in their dashes, as wide as they were", () => {
    const wide = "| a | b |\n|-----|-----|";
    const align = (how: "left" | "center" | "right" | null, from = wide) => apply(from, setAlign(table(from), 0, how));
    expect(align("left")).toBe("| a | b |\n|:----|-----|");
    expect(align("center")).toBe("| a | b |\n|:---:|-----|");
    expect(align("right")).toBe("| a | b |\n|----:|-----|");
    expect(align(null, "| a | b |\n|:---:|-----|")).toBe(wide);
    expect(align("center", "|a|b|\n|-|-|")).toBe("|a|b|\n|:-:|-|");
    expect(setAlign(table(wide), 0, null)).toEqual([]);
  });
});
