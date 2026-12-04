import { describe, expect, it } from "vitest";
import { between, ends, type Stop } from "./span";

// Newest first, as the panel lists them: three changes after the first sight.
const first: Stop = { id: 1, parentRev: null, lastRev: 10, baseline: true };
const early: Stop = { id: 2, parentRev: 10, lastRev: 13, baseline: false };
const middle: Stop = { id: 3, parentRev: 13, lastRev: 14, baseline: false };
const latest: Stop = { id: 4, parentRev: 14, lastRev: 17, baseline: false };
const stops = [latest, middle, early, first];
const CURRENT = 17;

describe("choosing a stretch of history", () => {
  it("takes one click as that one change", () => {
    const bounds = between(middle, middle, CURRENT)!;
    expect(bounds).toEqual({ after: 13, upto: 14 });
    expect(ends(stops, bounds)).toEqual({ newest: 3, oldest: 3 });
  });

  it("takes two clicks as everything from one to the other, both included", () => {
    const bounds = between(latest, early, CURRENT)!;
    expect(bounds).toEqual({ after: 10, upto: 17 });
    expect(ends(stops, bounds)).toEqual({ newest: 4, oldest: 2 });
  });

  it("does not care which end was clicked first", () => {
    expect(between(early, latest, CURRENT)).toEqual(between(latest, early, CURRENT));
  });

  it("starts from the first sight of the file without counting it as a change", () => {
    // On its own: everything since.
    const all = between(first, first, CURRENT)!;
    expect(all).toEqual({ after: 10, upto: 17 });
    expect(ends(stops, all)).toEqual({ newest: 4, oldest: 2 });
    // As the far end of a stretch: back to the start, up to the other click.
    const some = between(middle, first, CURRENT)!;
    expect(some).toEqual({ after: 10, upto: 14 });
    expect(ends(stops, some)).toEqual({ newest: 3, oldest: 2 });
  });

  it("has no ends to draw when nothing changed in between", () => {
    expect(ends(stops, { after: 17, upto: 17 })).toBeNull();
    expect(ends([first], { after: 10, upto: 10 })).toBeNull();
  });
});
