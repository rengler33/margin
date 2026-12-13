import { describe, expect, it } from "vitest";

import { parseFolds } from "./folds";

describe("the collapsed sections stored for a file", () => {
  it("are read back as they were written", () => {
    expect(parseFolds('[["## Goals",0],["## Notes",1]]')).toEqual([
      ["## Goals", 0],
      ["## Notes", 1],
    ]);
  });

  it("are none when nothing was stored, or something else was", () => {
    expect(parseFolds(null)).toEqual([]);
    expect(parseFolds("not json")).toEqual([]);
    expect(parseFolds('{"a":1}')).toEqual([]);
    expect(parseFolds('[["## Goals",0],["no number"],[3,1],"x"]')).toEqual([["## Goals", 0]]);
  });
});
