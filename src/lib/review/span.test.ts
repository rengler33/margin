import { describe, expect, it } from "vitest";
import { ends, marks, stretch, within, type Row, type Stop } from "./span";

// Newest first, as the panel lists them: three changes to a file first seen
// at revision 10.
const early: Stop = { id: 2, parentRev: 10, lastRev: 13 };
const middle: Stop = { id: 3, parentRev: 13, lastRev: 14 };
const latest: Stop = { id: 4, parentRev: 14, lastRev: 17 };
const stops = [latest, middle, early];
const turn = (stop: Stop): Row => ({ type: "turn", ...stop });
const turns = stops.map(turn);
const revision = (id: number) => ({ type: "revision" as const, id });

describe("choosing a stretch of history", () => {
  it("takes one click as that one change", () => {
    const span = stretch(turns, turn(middle), turn(middle))!;
    expect(span).toEqual({ from: revision(13), to: revision(14) });
    expect(marks(turns, span, 17)).toEqual({ newAbove: "turn3", oldAt: "turn3", oldSide: "below" });
  });

  it("takes two clicks as everything from one to the other, both included", () => {
    const span = stretch(turns, turn(latest), turn(early))!;
    // Back to the file as it was first seen.
    expect(span).toEqual({ from: revision(10), to: revision(17) });
    expect(marks(turns, span, 17)).toEqual({ newAbove: "turn4", oldAt: "turn2", oldSide: "below" });
  });

  it("does not care which end was clicked first", () => {
    expect(stretch(turns, turn(early), turn(latest))).toEqual(stretch(turns, turn(latest), turn(early)));
  });

  it("has nothing to compare a file's very first version against", () => {
    const created = turn({ id: 1, parentRev: null, lastRev: 1 });
    expect(stretch([created], created, created)).toBeNull();
  });

  it("has no ends to draw when nothing changed in between", () => {
    expect(ends(stops, { after: 17, upto: 17 })).toBeNull();
    expect(ends([], { after: 10, upto: 10 })).toBeNull();
    expect(marks(turns, { from: revision(17), to: { type: "now" } }, 17)).toBeNull();
  });
});

describe("commits in the list", () => {
  const commit = (id: string): Row => ({ type: "commit", id });
  const [a, b, c] = [commit("a"), commit("b"), commit("c")];
  // A file whose only history is its commits, newest first.
  const only = [c, b, a];

  it("takes one click on a commit as what that commit changed", () => {
    const span = stretch(only, b, b)!;
    expect(span).toEqual({ from: { type: "beforeCommit", id: "b" }, to: { type: "commit", id: "b" } });
    expect(marks(only, span, 1)).toEqual({ newAbove: "commitb", oldAt: "commitb", oldSide: "below" });
  });

  it("stretches from one commit to another like any two changes", () => {
    const span = stretch(only, c, a)!;
    expect(span).toEqual({ from: { type: "beforeCommit", id: "a" }, to: { type: "commit", id: "c" } });
    expect(stretch(only, a, c)).toEqual(span);
    const at = marks(only, span, 1);
    expect(at).toEqual({ newAbove: "commitc", oldAt: "commita", oldSide: "below" });
    expect([...within(only, at)]).toEqual(["commitc", "commitb", "commita"]);
  });

  it("stretches between a commit and a turn, whichever is newer", () => {
    // A commit, then two edits, then a commit of them.
    const mixed = [c, turn(latest), turn(middle), a];
    expect(stretch(mixed, turn(middle), c)).toEqual({ from: revision(13), to: { type: "commit", id: "c" } });
    const span = stretch(mixed, a, turn(latest))!;
    expect(span).toEqual({ from: { type: "beforeCommit", id: "a" }, to: revision(17) });
    expect(marks(mixed, span, 17)).toEqual({ newAbove: "turn4", oldAt: "commita", oldSide: "below" });
    const up = marks(mixed, stretch(mixed, turn(middle), c)!, 17);
    expect(up).toEqual({ newAbove: "commitc", oldAt: "turn3", oldSide: "below" });
    expect([...within(mixed, up)]).toEqual(["commitc", "turn4", "turn3"]);
  });

  it("leaves a commit out of a comparison that starts at it", () => {
    // Picked in the toolbar: commit a against the file as it is now.
    const at = marks(only, { from: { type: "commit", id: "a" }, to: { type: "now" } }, 1);
    expect(at).toEqual({ newAbove: "commitc", oldAt: "commita", oldSide: "above" });
    expect([...within(only, at)]).toEqual(["commitc", "commitb"]);
    // The newest commit against now: nothing in between, both in one gap.
    const none = marks(only, { from: { type: "commit", id: "c" }, to: { type: "now" } }, 1);
    expect(none).toEqual({ newAbove: "commitc", oldAt: "commitc", oldSide: "above" });
    expect(within(only, none).size).toBe(0);
  });

  it("ends above the commit it is compared with", () => {
    const span = { from: { type: "commit" as const, id: "a" }, to: { type: "commit" as const, id: "b" } };
    expect(marks(only, span, 1)).toEqual({ newAbove: "commitb", oldAt: "commita", oldSide: "above" });
  });

  it("leaves out an end whose commit is not listed", () => {
    const span = { from: { type: "commit" as const, id: "gone" }, to: { type: "now" as const } };
    expect(marks([b], span, 1)).toEqual({ newAbove: "commitb", oldAt: null, oldSide: "above" });
    expect(stretch(only, commit("gone"), a)).toBeNull();
  });
});
