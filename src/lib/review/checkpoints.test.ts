import { describe, expect, it } from "vitest";
import type { TimelineEntry, TurnInfo } from "../types";
import { checkpoints } from "./checkpoints";

const turn = (id: number, lastRev: number, gitCommit: string | null = null, baseline = false): TimelineEntry =>
  ({ type: "turn", id, lastRev, gitCommit, baseline }) as { type: "turn" } & TurnInfo;
const commit = (id: string): TimelineEntry => ({
  type: "commit",
  id,
  author: "Sam",
  at: 0,
  summary: "",
  aiAssisted: false,
});
const list = (entries: TimelineEntry[], baselineCommit: string | null = null) =>
  checkpoints({ entries, baselineCommit }).map(({ point, rev }) => ({ ...point, rev }));

describe("the History tab's versions", () => {
  it("lists commits among the turns, back past where Margin first saw the file", () => {
    const entries = [turn(2, 5), commit("b"), turn(1, 1, null, true), commit("a")];
    expect(list(entries)).toEqual([
      { type: "revision", id: 5, rev: 5 },
      { type: "commit", id: "b", rev: null },
      { type: "revision", id: 1, rev: 1 },
      { type: "commit", id: "a", rev: null },
    ]);
  });

  it("lists a commit that arrived as a change on disk once, as that change", () => {
    const entries = [turn(3, 9, "b"), commit("b"), turn(1, 1, null, true), commit("a")];
    expect(list(entries)).toEqual([
      { type: "revision", id: 9, rev: 9 },
      { type: "revision", id: 1, rev: 1 },
      { type: "commit", id: "a", rev: null },
    ]);
  });

  it("lists the file as first seen as the commit it matched, which stands for it", () => {
    const entries = [turn(2, 5), turn(1, 1, null, true), commit("a"), commit("z")];
    expect(list(entries, "a")).toEqual([
      { type: "revision", id: 5, rev: 5 },
      { type: "commit", id: "a", rev: 1 },
      { type: "commit", id: "z", rev: null },
    ]);
  });
});
