/** What the interface works out from the agent state: no I/O, no DOM. */

import { clockTime, dayLabel, plural } from "./format";
import type {
  AgentState,
  CommentChanges,
  ExternalSession,
  Review,
  RunInfo,
  ThreadInfo,
  Timeline,
} from "./types";

export const isActive = (run: RunInfo) => run.status === "queued" || run.status === "running";

/** The most recent run that included a thread. */
export function runFor(state: AgentState | null, threadId: number): RunInfo | null {
  let latest: RunInfo | null = null;
  for (const run of state?.runs ?? []) {
    if (run.threadIds.includes(threadId) && (!latest || run.id > latest.id)) latest = run;
  }
  return latest;
}

/** Questions and change requests go to an agent; notes are the reader's own. */
export const sendable = (thread: ThreadInfo) => thread.status === "open" && thread.kind !== "note";

/** What "Send All Open Threads" would send: every open question and change
 * request on the file that an agent doesn't already have. */
export function unsent(state: AgentState | null, threads: ThreadInfo[]): number[] {
  return threads
    .filter(sendable)
    .filter((thread) => {
      const run = runFor(state, thread.id);
      return !run || !isActive(run);
    })
    .map((thread) => thread.id);
}

/** The line a working run shows: what it is doing, or that it is starting. */
export const progressLine = (run: RunInfo) => `${run.progress ?? "Starting"}…`;

/** What follows the agent's name on the session row. */
export function sessionLine(state: AgentState, now = Date.now()): string {
  const { agent, session } = state;
  if (!agent.installed) return "Not installed";
  if (session.startsFromCopy) return "Starts from a copy";
  if (!session.started) return "No session yet";
  const when = session.updatedAt === null ? null : sessionWhen(session.updatedAt, now);
  return [plural(session.conversations, "conversation"), when].filter(Boolean).join(" · ");
}

/** "5:58 PM" today; "Yesterday, 4:40 PM"; "Dec 1" before that. */
export function sessionWhen(ms: number, now = Date.now()): string {
  const day = dayLabel(ms, now);
  if (day === "Today") return clockTime(ms);
  if (day === "Yesterday") return `Yesterday, ${clockTime(ms)}`;
  return day;
}

/** The second line of a row in "Start from an Existing Session": the folder
 * it is from when that isn't the project's own, when it was used, how long it is. */
export function externalSessionLine(session: ExternalSession, now = Date.now()): string {
  const day = dayLabel(session.lastUsedAt, now);
  const when =
    day === "Today" || day === "Yesterday" ? `${day}, ${clockTime(session.lastUsedAt)}` : day;
  const from = session.folder === null ? [] : [folderName(session.folder)];
  return [...from, when, plural(session.messages, "message")].join(" · ");
}

/** `~/code/other` → `other`. */
const folderName = (folder: string) => folder.split(/[\\/]/).filter(Boolean).pop() ?? folder;

/** The comparison a reply's "Review" chip opens. When the agent's edits are
 * exactly what is unread, that is the usual review, where Keep and Revert
 * work; otherwise it is the run's own changes, between two revisions. */
export function chipReview(changes: CommentChanges, timeline: Timeline | null): Review {
  const newest = timeline?.currentRev === changes.toRev;
  if (changes.fromRev === null || (newest && timeline?.readRev === changes.fromRev)) {
    return { from: { type: "lastRead" }, to: { type: "now" } };
  }
  return {
    from: { type: "revision", id: changes.fromRev },
    to: newest ? { type: "now" } : { type: "revision", id: changes.toRev },
  };
}

/** Runs that were waiting or working in `before` and no longer are: their
 * replies and edits are in. */
export function finished(before: AgentState | null, after: AgentState | null): number[] {
  const still = new Set((after?.runs ?? []).filter(isActive).map((run) => run.id));
  return (before?.runs ?? [])
    .filter((run) => isActive(run) && !still.has(run.id))
    .map((run) => run.id);
}
