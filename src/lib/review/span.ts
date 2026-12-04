/**
 * Choosing a stretch of a file's history in the history panel.
 *
 * The panel lists changes; a comparison is between two versions, and a
 * version is the file as it stood between two changes. So a stretch is
 * picked by the changes it takes in — click the newest one wanted, then the
 * oldest — and the two versions follow from that: the old one is the file
 * just before the oldest change, the new one the file just after the newest.
 */

/** As much of a turn as choosing needs. */
export interface Stop {
  id: number;
  /** The revision the file was at before this turn; `null` for the first. */
  parentRev: number | null;
  /** The revision the turn left the file at. */
  lastRev: number;
  /** Not a change: the file as Margin first saw it. */
  baseline: boolean;
}

/** Every change made after revision `after`, up to and including `upto`. */
export interface Bounds {
  after: number;
  upto: number;
}

/**
 * The stretch from one change to another, both included, whichever was
 * picked first. A change with itself is just that change.
 *
 * "First seen" isn't a change, so it can only be where a stretch starts
 * from; on its own it means everything since.
 */
export function between(a: Stop, b: Stop, currentRev: number): Bounds | null {
  const [newer, older] = a.lastRev >= b.lastRev ? [a, b] : [b, a];
  if (older.baseline) {
    return { after: older.lastRev, upto: newer.baseline ? currentRev : newer.lastRev };
  }
  if (older.parentRev === null) return null;
  return { after: older.parentRev, upto: newer.lastRev };
}

/**
 * The newest and oldest changes a stretch takes in, which is where its two
 * ends are drawn. `stops` is newest first, as the panel lists them.
 */
export function ends(stops: readonly Stop[], bounds: Bounds): { newest: number; oldest: number } | null {
  const inside = stops.filter((s) => !s.baseline && s.lastRev > bounds.after && s.lastRev <= bounds.upto);
  if (!inside.length) return null;
  return { newest: inside[0].id, oldest: inside[inside.length - 1].id };
}
