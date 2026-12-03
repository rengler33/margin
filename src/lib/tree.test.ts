import { describe, expect, it } from "vitest";
import { buildTree, filterFiles } from "./tree";
import type { FileEntry } from "./types";

const file = (relPath: string, id = 0): FileEntry => ({
  id,
  relPath,
  unread: false,
  openThreads: 0,
  gitStatus: null,
  lastAuthorKind: "external",
  lastAuthorName: null,
  lastChangedAt: 0,
});

describe("buildTree", () => {
  it("nests folders, sorts naturally and counts descendants", () => {
    const tree = buildTree(
      ["README.md", "specs/v10.md", "specs/v2.md", "specs/drafts/a.md", "docs/x.md", "CLAUDE.md"].map(
        (p) => file(p),
      ),
    );
    expect(tree.files.map((f) => f.relPath)).toEqual(["CLAUDE.md", "README.md"]);
    expect(tree.folders.map((f) => f.name)).toEqual(["docs", "specs"]);
    const specs = tree.folders[1];
    expect(specs.files.map((f) => f.relPath)).toEqual(["specs/v2.md", "specs/v10.md"]);
    expect(specs.folders[0].path).toBe("specs/drafts");
    expect(specs.count).toBe(3);
    expect(tree.count).toBe(6);
  });

  it("creates intermediate folders that hold no files themselves", () => {
    const tree = buildTree([file("a/b/c/deep.md")]);
    expect(tree.folders[0].folders[0].folders[0].files[0].relPath).toBe("a/b/c/deep.md");
    expect(tree.folders[0].count).toBe(1);
  });
});

describe("filterFiles", () => {
  const files = ["specs/auth-redesign.md", "plans/auth/rollout.md", "README.md"].map((p) => file(p));

  it("requires every term and ranks file-name matches first", () => {
    expect(filterFiles(files, "auth").map((f) => f.relPath)).toEqual([
      "specs/auth-redesign.md",
      "plans/auth/rollout.md",
    ]);
    expect(filterFiles(files, "auth roll").map((f) => f.relPath)).toEqual(["plans/auth/rollout.md"]);
    expect(filterFiles(files, "READ")).toHaveLength(1);
    expect(filterFiles(files, "  ")).toHaveLength(3);
    expect(filterFiles(files, "nope")).toHaveLength(0);
  });
});
