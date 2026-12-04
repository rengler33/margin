import { describe, expect, it } from "vitest";
import { emptyTrail, peek, step, visit, type Trail } from "./trail";

const all = () => true;

/** Visit each document in turn, starting from nothing. */
function walk(...ids: number[]): { trail: Trail; current: number | null } {
  let trail = emptyTrail();
  let current: number | null = null;
  for (const id of ids) {
    trail = visit(trail, current, id);
    current = id;
  }
  return { trail, current };
}

describe("trail", () => {
  it("has nowhere to go at first", () => {
    const { trail, current } = walk(1);
    expect(peek(trail, current, "back", all)).toBeNull();
    expect(peek(trail, current, "forward", all)).toBeNull();
    expect(step(trail, current, "back", all)).toBeNull();
  });

  it("goes back through the documents visited, then forward again", () => {
    const { trail } = walk(1, 2, 3);
    const first = step(trail, 3, "back", all)!;
    expect(first.target).toBe(2);
    const second = step(first.trail, 2, "back", all)!;
    expect(second.target).toBe(1);
    expect(step(second.trail, 1, "back", all)).toBeNull();

    const third = step(second.trail, 1, "forward", all)!;
    expect(third.target).toBe(2);
    const fourth = step(third.trail, 2, "forward", all)!;
    expect(fourth.target).toBe(3);
    expect(step(fourth.trail, 3, "forward", all)).toBeNull();
    expect(fourth.trail).toEqual(trail);
  });

  it("drops what lay forward when a document is chosen directly", () => {
    const { trail } = walk(1, 2, 3);
    const back = step(trail, 3, "back", all)!;
    const chosen = visit(back.trail, 2, 4);
    expect(peek(chosen, 4, "forward", all)).toBeNull();
    expect(peek(chosen, 4, "back", all)).toBe(2);
  });

  it("ignores choosing the document already showing", () => {
    const { trail } = walk(1, 2);
    expect(visit(trail, 2, 2)).toBe(trail);
  });

  it("passes over documents that no longer exist", () => {
    const { trail } = walk(1, 2, 3);
    const exists = (id: number) => id !== 2;
    expect(peek(trail, 3, "back", exists)).toBe(1);
    const back = step(trail, 3, "back", exists)!;
    expect(back.target).toBe(1);
    // The deleted document is forgotten, not left to trip over later.
    expect(back.trail).toEqual({ back: [], forward: [3] });
  });

  it("never steps to the document already showing", () => {
    // 1 → 2 → 1, then 2 is deleted: going back would only lead to 1 itself.
    const { trail } = walk(1, 2, 1);
    expect(step(trail, 1, "back", (id) => id !== 2)).toBeNull();
  });

  it("keeps a bounded number of documents", () => {
    const { trail } = walk(...Array.from({ length: 500 }, (_, i) => i));
    expect(trail.back.length).toBe(100);
    expect(trail.back.at(-1)).toBe(498);
  });
});
