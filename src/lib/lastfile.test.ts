import { describe, expect, it } from "vitest";

import { fileToResume } from "./lastfile";

const files = [{ relPath: "README.md" }, { relPath: "specs/auth.md" }, { relPath: "specs/billing.md" }];

describe("the file a project opens at", () => {
  it("is the one that was open in it last", () => {
    expect(fileToResume({ kind: "folder", files }, "specs/auth.md")).toBe(files[1]);
  });

  it("is none the first time, whatever the project holds", () => {
    expect(fileToResume({ kind: "folder", files }, null)).toBeNull();
  });

  it("is none when the last file has gone", () => {
    expect(fileToResume({ kind: "folder", files }, "specs/deleted.md")).toBeNull();
  });

  it("is the file itself for a file opened on its own", () => {
    const only = [{ relPath: "notes.md" }];
    expect(fileToResume({ kind: "file", files: only }, null)).toBe(only[0]);
  });

  it("is none in a folder with no markdown", () => {
    expect(fileToResume({ kind: "folder", files: [] }, "README.md")).toBeNull();
  });
});
