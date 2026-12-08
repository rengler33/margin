import { describe, expect, it } from "vitest";
import { buildTree, canMove, extraFolders, filterFiles, folderOf, foldersIn, highlighted, movedPath, withParents } from "./tree";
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

describe("files that aren't markdown", () => {
  const tree = buildTree(
    [file("README.md", 1), file("docs/plan.md", 2)],
    [],
    ["package.json", "Makefile", "docs/budget.xlsx", "docs/Plan.pdf", "src/api/main.rs"],
  );

  it("are listed among the markdown, by name", () => {
    expect(tree.files.map((f) => f.relPath)).toEqual(["Makefile", "package.json", "README.md"]);
    expect(tree.folders[0].files.map((f) => f.relPath)).toEqual([
      "docs/budget.xlsx",
      "docs/plan.md",
      "docs/Plan.pdf",
    ]);
  });

  it("are told apart from it", () => {
    expect(tree.files.map((f) => f.markdown?.id ?? null)).toEqual([null, null, 1]);
  });

  it("bring their folders, and count for nothing", () => {
    expect(foldersIn(tree).map((f) => [f.path, f.count])).toEqual([
      ["docs", 1],
      ["src", 0],
      ["src/api", 0],
    ]);
    expect(tree.count).toBe(2);
  });
});

describe("folders without markdown", () => {
  it("are listed when asked for, with nothing counted in them", () => {
    const tree = buildTree([file("docs/a.md")], ["docs", "src", "src/api", "docs/img"]);
    expect(tree.folders.map((f) => [f.path, f.count])).toEqual([
      ["docs", 1],
      ["src", 0],
    ]);
    expect(tree.folders[0].folders.map((f) => f.path)).toEqual(["docs/img"]);
    expect(tree.folders[1].folders.map((f) => f.path)).toEqual(["src/api"]);
    expect(tree.count).toBe(1);
  });

  it("are all shown, or only the ones just made", () => {
    const folders = ["docs", "src", "src/api"];
    expect(extraFolders(folders, true, new Set())).toEqual(folders);
    expect(extraFolders(folders, false, new Set())).toEqual([]);
    // One made here and since removed on disk is not kept.
    expect(extraFolders(folders, false, new Set(["src/api", "gone"]))).toEqual(["src/api"]);
  });

  it("know where they are", () => {
    expect(folderOf("README.md")).toBe("");
    expect(folderOf("docs/specs/auth.md")).toBe("docs/specs");
    expect(withParents("")).toEqual([]);
    expect(withParents("docs/specs/v1")).toEqual(["docs", "docs/specs", "docs/specs/v1"]);
  });
});

describe("foldersIn", () => {
  it("lists every folder beneath, outermost first, and not the root", () => {
    const tree = buildTree([file("a/b/one.md", 1), file("c/two.md", 2), file("top.md", 3)], ["a/empty"]);
    expect(foldersIn(tree).map((f) => f.path)).toEqual(["a", "a/b", "a/empty", "c"]);
  });
});

describe("moving", () => {
  it("takes what is inside a folder along with it", () => {
    expect(movedPath("specs", "specs", "docs/specs")).toBe("docs/specs");
    expect(movedPath("specs/old/a.md", "specs", "docs/specs")).toBe("docs/specs/old/a.md");
    expect(movedPath("specs-2/a.md", "specs", "docs/specs")).toBeNull();
    expect(movedPath("docs/specs", "specs", "x")).toBeNull();
  });

  it("goes somewhere new, and never into itself", () => {
    const file = { type: "file", id: 1, path: "docs/a.md" } as const;
    expect(canMove(file, "")).toBe(true);
    expect(canMove(file, "specs")).toBe(true);
    expect(canMove(file, "docs")).toBe(false);

    const folder = { type: "folder", path: "docs/specs" } as const;
    expect(canMove(folder, "")).toBe(true);
    expect(canMove(folder, "plans")).toBe(true);
    expect(canMove(folder, "docs/specs-old")).toBe(true);
    expect(canMove(folder, "docs")).toBe(false);
    expect(canMove(folder, "docs/specs")).toBe(false);
    expect(canMove(folder, "docs/specs/old")).toBe(false);
  });
});

describe("filterFiles", () => {
  const files = ["specs/auth-redesign.md", "plans/auth/rollout.md", "README.md"].map((p) => file(p));
  const paths = (query: string) => filterFiles(files, query).map((m) => m.file.relPath);

  it("requires every word and ranks file-name matches first", () => {
    expect(paths("auth")).toEqual(["specs/auth-redesign.md", "plans/auth/rollout.md"]);
    expect(paths("auth roll")).toEqual(["plans/auth/rollout.md"]);
    expect(paths("READ")).toHaveLength(1);
    expect(paths("  ")).toHaveLength(3);
    expect(paths("nope")).toHaveLength(0);
  });

  it("finds letters in order without their being side by side", () => {
    expect(paths("athrds")).toEqual(["specs/auth-redesign.md"]);
    expect(paths("rlt")).toEqual(["plans/auth/rollout.md"]);
    // Across folders too.
    expect(paths("plnsroll")).toEqual(["plans/auth/rollout.md"]);
    // But in order.
    expect(paths("tlr")).toEqual([]);
  });

  it("takes the words in any order", () => {
    expect(paths("rollout auth")).toEqual(paths("auth rollout"));
    expect(paths("rollout auth")).toEqual(["plans/auth/rollout.md"]);
  });

  it("ranks letters that run together and start words above scattered ones", () => {
    const more = ["notes/random-design-log.md", "specs/redesign.md", "drafts/r-e-d-e-s-i-g-n.md"].map((p) => file(p));
    expect(filterFiles(more, "redesign").map((m) => m.file.relPath)[0]).toBe("specs/redesign.md");
    // The starts of words over letters picked mid-word: "ar" is Auth-Redesign.
    const words = ["specs/carthorse.md", "specs/auth-redesign.md"].map((p) => file(p));
    expect(filterFiles(words, "ar").map((m) => m.file.relPath)[0]).toBe("specs/auth-redesign.md");
  });

  it("says where in the path each letter was found", () => {
    const [match] = filterFiles(files, "athrd");
    expect(match.positions.map((p) => match.file.relPath[p]).join("")).toBe("athrd");
    expect(match.positions).toEqual([6, 8, 9, 11, 13]);
    expect(highlighted("auth-redesign", [0, 1, 5])).toEqual([
      { text: "au", hit: true },
      { text: "th-", hit: false },
      { text: "r", hit: true },
      { text: "edesign", hit: false },
    ]);
  });
});
