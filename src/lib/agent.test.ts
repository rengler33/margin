import { describe, expect, it } from "vitest";
import {
  chipReview,
  externalSessionLine,
  finished,
  progressLine,
  runFor,
  sessionLine,
  unsent,
} from "./agent";
import type { AgentState, RunInfo, ThreadInfo, Timeline } from "./types";

const NOW = new Date(2026, 11, 4, 18, 0).getTime();
const at = (hour: number, minute: number, daysAgo = 0) =>
  new Date(2026, 11, 4 - daysAgo, hour, minute).getTime();

const run = (id: number, threadIds: number[], status: RunInfo["status"], extra: Partial<RunInfo> = {}): RunInfo => ({
  id,
  agent: "claude-code",
  threadIds,
  status,
  progress: null,
  error: null,
  queuedAt: 0,
  startedAt: null,
  endedAt: null,
  ...extra,
});

const state = (runs: RunInfo[], patch: Partial<AgentState["session"]> = {}, installed = true): AgentState => {
  const agent = { id: "claude-code", name: "Claude", installed, installHint: "Install it.", canFork: true };
  return {
    agent,
    agents: [agent],
    defaultAgent: "claude-code",
    session: { started: false, conversations: 0, updatedAt: null, startsFromCopy: false, ...patch },
    runs,
  };
};

const thread = (id: number, kind: ThreadInfo["kind"], status: ThreadInfo["status"] = "open"): ThreadInfo => ({
  id,
  fileId: 1,
  kind,
  status,
  quote: "q",
  prefix: "",
  suffix: "",
  offsetHint: 0,
  createdRev: 1,
  createdAt: 0,
  comments: [],
});

const timeline = (readRev: number | null, currentRev: number): Timeline => ({
  entries: [],
  readRev,
  currentRev,
  revisionCount: currentRev,
  baselineCommit: null,
});

describe("runs and threads", () => {
  it("a thread shows its latest run", () => {
    const s = state([run(1, [7], "failed"), run(2, [7, 8], "running"), run(3, [9], "queued")]);
    expect(runFor(s, 7)?.id).toBe(2);
    expect(runFor(s, 9)?.status).toBe("queued");
    expect(runFor(s, 10)).toBeNull();
    expect(runFor(null, 7)).toBeNull();
  });

  it("send all takes open questions and change requests nobody has yet", () => {
    const threads = [
      thread(1, "question"),
      thread(2, "changeRequest"),
      thread(3, "note"),
      thread(4, "question", "resolved"),
      thread(5, "question"),
      thread(6, "question"),
    ];
    const s = state([run(1, [2], "running"), run(2, [5], "done"), run(3, [6], "queued")]);
    expect(unsent(s, threads)).toEqual([1, 5]);
    expect(unsent(null, threads)).toEqual([1, 2, 5, 6]);
  });

  it("a working run says what it is doing", () => {
    expect(progressLine(run(1, [1], "running", { progress: "Reading spec.md" }))).toBe("Reading spec.md…");
    expect(progressLine(run(1, [1], "running"))).toBe("Starting…");
  });

  it("knows which runs have just ended", () => {
    const before = state([run(1, [1], "running"), run(2, [2], "queued"), run(3, [3], "done")]);
    const after = state([run(1, [1], "done"), run(2, [2], "running"), run(3, [3], "done")]);
    expect(finished(before, after)).toEqual([1]);
    expect(finished(before, before)).toEqual([]);
    expect(finished(null, after)).toEqual([]);
    // The project was closed under them.
    expect(finished(before, null)).toEqual([1, 2]);
  });
});

describe("the session row", () => {
  it("says how far the session has got", () => {
    expect(sessionLine(state([]), NOW)).toBe("No session yet");
    expect(
      sessionLine(state([], { started: true, conversations: 3, updatedAt: at(17, 58) }), NOW),
    ).toMatch(/^3 conversations · 5:58\sPM$/);
    expect(
      sessionLine(state([], { started: true, conversations: 1, updatedAt: at(16, 40, 1) }), NOW),
    ).toMatch(/^1 conversation · Yesterday, 4:40\sPM$/);
    expect(sessionLine(state([], { startsFromCopy: true }), NOW)).toBe("Starts from a copy");
  });

  it("says when the agent can't be reached", () => {
    expect(sessionLine(state([], { started: true }, false), NOW)).toBe("Not installed");
  });

  it("dates the agent's own sessions as the sheet shows them", () => {
    const session = { id: "a", title: "Draft", lastUsedAt: at(14, 14), messages: 48, folder: null };
    expect(externalSessionLine(session, NOW)).toMatch(/^Today, 2:14\sPM · 48 messages$/);
    expect(externalSessionLine({ ...session, lastUsedAt: at(16, 40, 1), messages: 1 }, NOW)).toMatch(
      /^Yesterday, 4:40\sPM · 1 message$/,
    );
    expect(externalSessionLine({ ...session, lastUsedAt: at(9, 0, 3) }, NOW)).toBe("Tuesday · 48 messages");
  });

  it("names the folder of a session from somewhere else", () => {
    const session = { id: "a", title: "Draft", lastUsedAt: at(9, 0, 3), messages: 2, folder: "~/code/billing" };
    expect(externalSessionLine(session, NOW)).toBe("billing · Tuesday · 2 messages");
    expect(externalSessionLine({ ...session, folder: "~" }, NOW)).toBe("~ · Tuesday · 2 messages");
    expect(externalSessionLine({ ...session, folder: "/" }, NOW)).toBe("/ · Tuesday · 2 messages");
  });
});

describe("a reply's Review chip", () => {
  it("is the usual review when the agent's edits are what is unread", () => {
    expect(chipReview({ count: 1, fromRev: 4, toRev: 6 }, timeline(4, 6))).toEqual({
      from: { type: "lastRead" },
      to: { type: "now" },
    });
  });

  it("is the run's own changes when something else is unread too", () => {
    expect(chipReview({ count: 1, fromRev: 4, toRev: 6 }, timeline(2, 6))).toEqual({
      from: { type: "revision", id: 4 },
      to: { type: "now" },
    });
  });

  it("stops at the run's last edit once the file has moved on", () => {
    expect(chipReview({ count: 2, fromRev: 4, toRev: 6 }, timeline(4, 9))).toEqual({
      from: { type: "revision", id: 4 },
      to: { type: "revision", id: 6 },
    });
    expect(chipReview({ count: 2, fromRev: 4, toRev: 6 }, null)).toEqual({
      from: { type: "revision", id: 4 },
      to: { type: "revision", id: 6 },
    });
  });
});
