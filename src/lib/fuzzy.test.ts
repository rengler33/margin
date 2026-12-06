import { describe, expect, it } from "vitest";
import { fuzzyMatch } from "./fuzzy";

const at = (query: string, text: string) => fuzzyMatch(query, text)?.positions ?? null;

describe("fuzzyMatch", () => {
  it("finds the letters in order, ignoring case", () => {
    expect(at("ARD", "auth-redesign")).toEqual([0, 5, 7]);
    expect(at("dra", "auth-redesign")).toBeNull();
    expect(at("", "anything")).toEqual([]);
    expect(at("longer than it", "short")).toBeNull();
  });

  it("prefers a run of letters to the first place each could be found", () => {
    // Greedy would take the "d" of "dashboard"; "design" has them together.
    expect(at("des", "dashboard-design")).toEqual([10, 11, 12]);
  });

  it("prefers the starts of words", () => {
    expect(at("rd", "carthorse-redesign")).toEqual([10, 12]);
    expect(at("ad", "readme/authDraft")).toEqual([7, 11]);
  });

  it("scores a closer match higher", () => {
    const together = fuzzyMatch("plan", "plan.md")!.score;
    const apart = fuzzyMatch("plan", "p-l-a-n.md")!.score;
    const scattered = fuzzyMatch("plan", "people-learn-a-new.md")!.score;
    expect(together).toBeGreaterThan(apart);
    expect(apart).toBeGreaterThan(scattered);
  });
});
