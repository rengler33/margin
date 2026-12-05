/**
 * Choosing a stretch of a file's history in the Changes panel.
 *
 * The panel lists changes: the turns Margin recorded and the commits that
 * touched the file. A comparison is between two versions, and a version is
 * the file as it stood between two changes. So a stretch is picked by the
 * changes it takes in (click one, then another) and the two versions follow
 * from that: the old one is the file just before the older change, the new
 * one the file just after the newer.
 */

/** As much of a turn as choosing needs. */
export interface Stop {
  id: number;
  /** The revision the file was at before this turn; `null` for the first. */
  parentRev: number | null;
  /** The revision the turn left the file at. */
  lastRev: number;
}

/** A row of the panel. A commit is a change like any other: it took the
 * file from what its parent had to what it has. */
export type Row = ({ type: "turn" } & Stop) | { type: "commit"; id: string };

/** A version of the file that a comparison can start or end at. */
export type Version =
  | { type: "now" }
  | { type: "revision"; id: number }
  | { type: "commit"; id: string }
  | { type: "beforeCommit"; id: string };

export interface Span {
  from: Version;
  to: Version;
}

/** How the panel names a row. */
export const rowKey = (row: { type: string; id: number | string }) => row.type + row.id;

const before = (row: Row): Version | null =>
  row.type === "commit"
    ? { type: "beforeCommit", id: row.id }
    : row.parentRev === null
      ? null
      : { type: "revision", id: row.parentRev };

const after = (row: Row): Version =>
  row.type === "commit" ? { type: "commit", id: row.id } : { type: "revision", id: row.lastRev };

/**
 * The stretch from one row to another, both included, whichever was picked
 * first. A row with itself is just that change. `rows` is newest first, as
 * the panel lists them. `null` when the older one has nothing before it to
 * compare against.
 */
export function stretch(rows: readonly Row[], a: Row, b: Row): Span | null {
  const at = (row: Row) => rows.findIndex((r) => rowKey(r) === rowKey(row));
  if (at(a) < 0 || at(b) < 0) return null;
  const [newer, older] = at(a) <= at(b) ? [a, b] : [b, a];
  const from = before(older);
  return from && { from, to: after(newer) };
}

/** Every change made after revision `after`, up to and including `upto`. */
export interface Bounds {
  after: number;
  upto: number;
}

/**
 * The newest and oldest turns a stretch of the file's own history takes in.
 * `stops` is newest first.
 */
export function ends(stops: readonly Stop[], bounds: Bounds): { newest: number; oldest: number } | null {
  const inside = stops.filter((s) => s.lastRev > bounds.after && s.lastRev <= bounds.upto);
  if (!inside.length) return null;
  return { newest: inside[0].id, oldest: inside[inside.length - 1].id };
}

/** Where a comparison's two ends are drawn: New above a row, Old beside
 * one. An end with no row to hang from is `null`. */
export interface Marks {
  newAbove: string | null;
  oldAt: string | null;
  oldSide: "above" | "below";
}

/**
 * Where the ends of a comparison lie in the list. New goes above the newest
 * change it takes in and Old below the oldest. A comparison that starts at a
 * commit itself (rather than just before it) leaves that commit out, so Old
 * goes above its row; one that runs from a commit to the file as it is now
 * takes in everything above, so New goes above the top row.
 *
 * `currentRev` is the revision the file is at now. `null` when nothing
 * changed in between.
 */
export function marks(rows: readonly Row[], span: Span, currentRev: number): Marks | null {
  const { from, to } = span;
  const turns = rows.filter((r): r is { type: "turn" } & Stop => r.type === "turn");
  if (from.type === "now") return null;

  // All within the file's own history: go by the turns in between.
  if (from.type === "revision" && (to.type === "revision" || to.type === "now")) {
    const found = ends(turns, { after: from.id, upto: to.type === "now" ? currentRev : to.id });
    return found && { newAbove: `turn${found.newest}`, oldAt: `turn${found.oldest}`, oldSide: "below" };
  }

  // A commit at either end: each end goes by its own row.
  const row = (key: string | undefined) => (key !== undefined && rows.some((r) => rowKey(r) === key) ? key : null);
  const turnKey = (turn: Stop | undefined) => (turn ? `turn${turn.id}` : null);
  const newAbove =
    to.type === "commit"
      ? row(`commit${to.id}`)
      : to.type === "now"
        ? row(rows[0] && rowKey(rows[0]))
        : to.type === "revision"
          ? turnKey(turns.find((t) => t.lastRev <= to.id))
          : null;
  if (from.type === "revision") {
    const oldest = turns.filter((t) => t.lastRev > from.id).pop();
    return { newAbove, oldAt: turnKey(oldest), oldSide: "below" };
  }
  return { newAbove, oldAt: row(`commit${from.id}`), oldSide: from.type === "commit" ? "above" : "below" };
}

/** The rows a comparison takes in: those between its two ends. */
export function within(rows: readonly Row[], at: Marks | null): Set<string> {
  const keys = rows.map(rowKey);
  const first = at?.newAbove ? keys.indexOf(at.newAbove) : -1;
  const old = at?.oldAt ? keys.indexOf(at.oldAt) : -1;
  if (!at || first < 0 || old < 0) return new Set();
  return new Set(keys.slice(first, at.oldSide === "below" ? old + 1 : old));
}
