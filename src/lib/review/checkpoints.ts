/**
 * The History tab's list: every version of a file there is to go back to.
 *
 * Each turn left the file at a version, and so did each commit that touched
 * it, including those from before Margin first saw the file.
 */
import type { Point, Timeline, TimelineEntry } from "../types";

/** A version the tab can show in place of the live document. */
export type Checkpoint = Extract<Point, { type: "revision" | "commit" }>;

/** One row of the list. */
export interface Version {
  entry: TimelineEntry;
  /** What picking the row shows. */
  point: Checkpoint;
  /** The revision in Margin's own history the row is the same as, if any:
   * the row is current when this is the file's current revision. */
  rev: number | null;
}

/** The version an entry of the timeline left the file at. */
export const checkpointOf = (entry: TimelineEntry): Checkpoint =>
  entry.type === "turn" ? { type: "revision", id: entry.lastRev } : { type: "commit", id: entry.id };

/**
 * The versions to list, newest first as they arrive. A version that is both
 * a turn and a commit is listed once:
 * - a commit Margin also recorded arriving on disk (a pull, a checkout), as
 *   that turn;
 * - the file first seen exactly as a commit just before left it, as that
 *   commit, not as "First seen".
 */
export function checkpoints(timeline: Pick<Timeline, "entries" | "baselineCommit">): Version[] {
  const { entries, baselineCommit } = timeline;
  const arrived = new Set(entries.flatMap((e) => (e.type === "turn" && e.gitCommit ? [e.gitCommit] : [])));
  const baseline = baselineCommit ? entries.find((e) => e.type === "turn" && e.baseline) : undefined;
  return entries.flatMap((entry): Version[] => {
    if (entry === baseline) return [];
    if (entry.type === "turn") return [{ entry, point: checkpointOf(entry), rev: entry.lastRev }];
    if (arrived.has(entry.id)) return [];
    const rev = baseline?.type === "turn" && entry.id === baselineCommit ? baseline.lastRev : null;
    return [{ entry, point: checkpointOf(entry), rev }];
  });
}
