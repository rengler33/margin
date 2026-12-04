import { describe, expect, it } from "vitest";
import { between, ends, type Stop } from "./span";

// Newest first, as the panel lists them: three changes to a file first seen
// at revision 10.
const early: Stop = { id: 2, parentRev: 10, lastRev: 13 };
const middle: Stop = { id: 3, parentRev: 13, lastRev: 14 };
const latest: Stop = { id: 4, parentRev: 14, lastRev: 17 };
const stops = [latest, middle, early];

describe("choosing a stretch of history", () => {
  it("takes one click as that one change", () => {
    const bounds = between(middle, middle)!;
    expect(bounds).toEqual({ after: 13, upto: 14 });
    expect(ends(stops, bounds)).toEqual({ newest: 3, oldest: 3 });
  });

  it("takes two clicks as everything from one to the other, both included", () => {
    const bounds = between(latest, early)!;
    // Back to the file as it was first seen.
    expect(bounds).toEqual({ after: 10, upto: 17 });
    expect(ends(stops, bounds)).toEqual({ newest: 4, oldest: 2 });
  });

  it("does not care which end was clicked first", () => {
    expect(between(early, latest)).toEqual(between(latest, early));
  });

  it("has nothing to compare a file's very first version against", () => {
    const created: Stop = { id: 1, parentRev: null, lastRev: 1 };
    expect(between(created, created)).toBeNull();
  });

  it("has no ends to draw when nothing changed in between", () => {
    expect(ends(stops, { after: 17, upto: 17 })).toBeNull();
    expect(ends([], { after: 10, upto: 10 })).toBeNull();
  });
});
