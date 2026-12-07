import { describe, expect, it } from "vitest";
import { goToFile, shown, visited } from "./gotofile";
import type { FileEntry } from "./types";

const file = (relPath: string, id: number): FileEntry => ({
  id,
  relPath,
  unread: false,
  openThreads: 0,
  gitStatus: null,
  lastAuthorKind: "external",
  lastAuthorName: null,
  lastChangedAt: 0,
});

const files = [
  file("specs/auth-redesign.md", 1),
  file("plans/auth/rollout.md", 2),
  file("README.md", 3),
  file("notes/README.md", 4),
  file("CHANGELOG.md", 5),
];
const paths = (query: string, recent: number[] = [], current: number | null = null) =>
  goToFile(files, query, recent, current).matches.map((m) => m.file.relPath);

describe("visited", () => {
  it("puts the file gone to first, then the one left", () => {
    expect(visited([], 3, 1)).toEqual([1, 3]);
    expect(visited([1, 3], 1, 2)).toEqual([2, 1, 3]);
  });

  it("lists a file once, where it was last visited", () => {
    expect(visited([2, 1, 3], 2, 3)).toEqual([3, 2, 1]);
    expect(visited([2, 1], 2, 2)).toEqual([2, 1]);
    expect(visited([], null, 4)).toEqual([4]);
  });

  it("forgets the oldest of a long session", () => {
    let recent: number[] = [];
    for (let id = 1; id <= 80; id++) recent = visited(recent, id - 1 || null, id);
    expect(recent).toHaveLength(50);
    expect(recent[0]).toBe(80);
  });
});

describe("goToFile", () => {
  it("with nothing typed, lists the files visited first, then the rest by path", () => {
    expect(paths("")).toEqual([
      "CHANGELOG.md",
      "notes/README.md",
      "plans/auth/rollout.md",
      "README.md",
      "specs/auth-redesign.md",
    ]);
    expect(paths("", [2, 5])).toEqual([
      "plans/auth/rollout.md",
      "CHANGELOG.md",
      "notes/README.md",
      "README.md",
      "specs/auth-redesign.md",
    ]);
  });

  it("puts the file before the open one first, and the open one among the rest", () => {
    // 1 is open; 3 was open before it.
    expect(paths("", [1, 3, 2], 1).slice(0, 3)).toEqual([
      "README.md",
      "plans/auth/rollout.md",
      "CHANGELOG.md",
    ]);
    expect(paths("", [1, 3, 2], 1)).toContain("specs/auth-redesign.md");
  });

  it("passes over a visited file that has since gone", () => {
    expect(paths("", [99, 2])[0]).toBe("plans/auth/rollout.md");
    expect(paths("", [99, 2])).toHaveLength(5);
  });

  it("with something typed, finds files by letters of their paths, the words in any order", () => {
    expect(paths("athrds")).toEqual(["specs/auth-redesign.md"]);
    expect(paths("rollout auth")).toEqual(["plans/auth/rollout.md"]);
    expect(paths("nope")).toEqual([]);
  });

  it("of two that match equally well, lists the one visited later first", () => {
    expect(paths("readme")).toEqual(["notes/README.md", "README.md"]);
    expect(paths("readme", [3])).toEqual(["README.md", "notes/README.md"]);
    expect(paths("readme", [4, 3])).toEqual(["notes/README.md", "README.md"]);
    // A better match still comes before a later visit.
    expect(paths("auth", [2])).toEqual(["specs/auth-redesign.md", "plans/auth/rollout.md"]);
  });

  it("lists so many, and says how many more there are", () => {
    const found = goToFile(files, "", [], null, 2);
    expect(found.matches).toHaveLength(2);
    expect(found.more).toBe(3);
    expect(goToFile(files, "readme", [], null, 2).more).toBe(0);
  });
});

describe("shown", () => {
  const row = (query: string) => {
    const { name, folder } = shown(goToFile(files, query, [], null).matches[0]);
    const text = (parts: typeof name) => parts.map((p) => (p.hit ? `[${p.text}]` : p.text)).join("");
    return [text(name), text(folder)];
  };

  it("marks what was typed in the name and in the folder", () => {
    expect(row("athrd")).toEqual(["[a]u[th]-[r]e[d]esign.md", "specs"]);
    expect(row("plnsroll")).toEqual(["[roll]out.md", "[pl]a[ns]/auth"]);
  });

  it("has no folder for a file at the top of the project", () => {
    expect(row("change")).toEqual(["[CHANGE]LOG.md", ""]);
    expect(shown({ file: files[2], positions: [] })).toEqual({
      name: [{ text: "README.md", hit: false }],
      folder: [],
    });
  });
});
