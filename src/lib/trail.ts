/** The documents visited in this window, so the reader can go back and
 * forward between them the way a browser does between pages. */

export interface Trail {
  /** Documents left behind, oldest first. */
  back: number[];
  /** Documents gone back from, nearest last. */
  forward: number[];
}

export type Direction = "back" | "forward";

/** More than anyone retraces; keeps a long session from growing without end. */
const LIMIT = 100;

export const emptyTrail = (): Trail => ({ back: [], forward: [] });

/** The reader chose `to` while `from` was showing. Choosing a document
 * directly, rather than stepping to it, drops whatever lay forward. */
export function visit(trail: Trail, from: number | null, to: number): Trail {
  if (from === null || from === to) return trail;
  return { back: [...trail.back, from].slice(-LIMIT), forward: [] };
}

/** Where a step in `direction` would lead: the nearest document that still
 * exists and isn't the one already showing. */
export function peek(
  trail: Trail,
  current: number | null,
  direction: Direction,
  exists: (id: number) => boolean,
): number | null {
  const stack = trail[direction];
  for (let i = stack.length - 1; i >= 0; i--) {
    if (stack[i] !== current && exists(stack[i])) return stack[i];
  }
  return null;
}

/** Take a step. Documents that have since been deleted are passed over and
 * forgotten. Returns `null` when there is nowhere to go. */
export function step(
  trail: Trail,
  current: number | null,
  direction: Direction,
  exists: (id: number) => boolean,
): { trail: Trail; target: number } | null {
  const target = peek(trail, current, direction, exists);
  if (target === null) return null;
  const other: Direction = direction === "back" ? "forward" : "back";
  const from = trail[direction];
  const kept = from.slice(0, from.lastIndexOf(target));
  const onto = current === null ? trail[other] : [...trail[other], current].slice(-LIMIT);
  return {
    trail: direction === "back" ? { back: kept, forward: onto } : { back: onto, forward: kept },
    target,
  };
}
