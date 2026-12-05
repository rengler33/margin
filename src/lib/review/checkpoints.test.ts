import { describe, expect, it } from "vitest";
import type { TimelineEntry, TurnInfo } from "../types";
import { checkpointOf, checkpoints } from "./checkpoints";

const turn = (id: number, lastRev: number, gitCommit: string | null = null): TimelineEntry =>
  ({ type: "turn", id, lastRev, gitCommit }) as { type: "turn" } & TurnInfo;
const commit = (id: string): TimelineEntry => ({
  type: "commit",
  id,
  author: "Sam",
  at: 0,
  summary: "",
  aiAssisted: false,
});

describe("the History tab's versions", () => {
  it("lists commits among the turns, back past where Margin first saw the file", () => {
    const entries = [turn(2, 5), commit("b"), turn(1, 1), commit("a")];
    expect(checkpoints(entries).map(checkpointOf)).toEqual([
      { type: "revision", id: 5 },
      { type: "commit", id: "b" },
      { type: "revision", id: 1 },
      { type: "commit", id: "a" },
    ]);
  });

  it("lists a commit that arrived as a change on disk once, as that change", () => {
    const entries = [turn(3, 9, "b"), commit("b"), turn(1, 1), commit("a")];
    expect(checkpoints(entries).map(checkpointOf)).toEqual([
      { type: "revision", id: 9 },
      { type: "revision", id: 1 },
      { type: "commit", id: "a" },
    ]);
  });
});
