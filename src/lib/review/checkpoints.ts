/**
 * The History tab's list: every version of a file there is to go back to.
 *
 * Each turn left the file at a version, and so did each commit that touched
 * it, including those from before Margin first saw the file.
 */
import type { Point, TimelineEntry } from "../types";

/** A version the tab can show in place of the live document. */
export type Checkpoint = Extract<Point, { type: "revision" | "commit" }>;

/** The version an entry of the timeline left the file at. */
export const checkpointOf = (entry: TimelineEntry): Checkpoint =>
  entry.type === "turn" ? { type: "revision", id: entry.lastRev } : { type: "commit", id: entry.id };

/**
 * The entries to list, newest first as they arrive. A commit that Margin
 * also recorded arriving on disk (a pull, a checkout) is one version, not
 * two: the turn stands for it.
 */
export function checkpoints(entries: readonly TimelineEntry[]): TimelineEntry[] {
  const arrived = new Set(entries.flatMap((e) => (e.type === "turn" && e.gitCommit ? [e.gitCommit] : [])));
  return entries.filter((e) => e.type === "turn" || !arrived.has(e.id));
}
