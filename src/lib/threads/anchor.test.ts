import { describe, expect, it } from "vitest";
import { CONTEXT, locate, makeSelector } from "./anchor";

const DOC = `# Auth Redesign

## Goals

- Access tokens expire after **15 minutes**.
- Refresh tokens rotate on every use and are **revoked on reuse**.
- No change to the sign-in flow for existing users.

## Token refresh

Refresh tokens are stored in an httpOnly cookie scoped to \`/auth\`, so ordinary page requests never carry them.
`;

const select = (text: string, quote: string, nth = 0) => {
  let from = -1;
  for (let i = 0; i <= nth; i++) from = text.indexOf(quote, from + 1);
  return makeSelector(text, from, from + quote.length);
};
const found = (text: string, selector: ReturnType<typeof makeSelector>) => {
  const anchor = locate(text, selector);
  return anchor && { text: text.slice(anchor.from, anchor.to), exact: anchor.exact };
};

describe("makeSelector", () => {
  it("captures the quote with context either side", () => {
    const s = select(DOC, "rotate on every use");
    expect(s.quote).toBe("rotate on every use");
    expect(s.prefix).toBe(DOC.slice(s.offsetHint - CONTEXT, s.offsetHint));
    expect(s.prefix.endsWith("Refresh tokens ")).toBe(true);
    expect(s.suffix.startsWith(" and are **revoked")).toBe(true);
  });

  it("copes with the edges of the document", () => {
    const s = makeSelector("short", 0, 5);
    expect(s).toMatchObject({ quote: "short", prefix: "", suffix: "" });
  });
});

describe("locate", () => {
  it("finds unchanged text where it was", () => {
    const s = select(DOC, "revoked on reuse");
    expect(locate(DOC, s)).toEqual({ from: s.offsetHint, to: s.offsetHint + 16, exact: true });
  });

  it("follows text that moved", () => {
    const s = select(DOC, "revoked on reuse");
    const moved = "A new introduction paragraph.\n\n" + DOC;
    expect(found(moved, s)).toEqual({ text: "revoked on reuse", exact: true });
    expect(locate(moved, s)!.from).toBe(s.offsetHint + 31);
  });

  it("tells repeated text apart by its surroundings", () => {
    const text = "alpha tokens beta\n\ngamma tokens delta\n\nepsilon tokens zeta\n";
    const s = select(text, "tokens", 1);
    // Everything shifts and the hint now points at the wrong occurrence.
    const edited = "tokens tokens tokens\n\n" + text;
    const anchor = locate(edited, s)!;
    expect(edited.slice(anchor.from - 6, anchor.to + 6)).toBe("gamma tokens delta");
  });

  it("prefers the nearest occurrence when context is no help", () => {
    const text = "x same y\n".repeat(5);
    const s = makeSelector(text, text.indexOf("same", 20), text.indexOf("same", 20) + 4);
    const shifted = "!" + text;
    expect(locate(shifted, s)!.from).toBe(s.offsetHint + 1);
  });

  it("finds text that was lightly edited", () => {
    const s = select(DOC, "stored in an httpOnly cookie scoped to `/auth`");
    const edited = DOC.replace("stored in an httpOnly cookie scoped", "kept in an httpOnly cookie that is scoped");
    const result = found(edited, s)!;
    expect(result.exact).toBe(false);
    expect(result.text).toBe("kept in an httpOnly cookie that is scoped to `/auth`");
  });

  it("finds a short quote with a typo fixed", () => {
    const s = select(DOC, "expire after **15 minutes**");
    const edited = DOC.replace("expire after **15 minutes**", "expire after **20 minutes**");
    expect(found(edited, s)).toEqual({ text: "expire after **20 minutes**", exact: false });
  });

  it("orphans a thread whose text is gone", () => {
    const s = select(DOC, "Refresh tokens rotate on every use and are **revoked on reuse**.");
    const edited = DOC.replace(/- Refresh tokens rotate.*\n/, "- Sessions last a week.\n");
    expect(locate(edited, s)).toBeNull();
  });

  it("does not guess at very short quotes", () => {
    const s = select(DOC, "flow");
    expect(locate(DOC.replace("flow", "path"), s)).toBeNull();
  });

  it("does not match a different passage that shares both ends", () => {
    const quote = "The quick brown fox jumps over the lazy dog near the river bank today.";
    const text = `Intro.\n\n${quote}\n\nOutro.\n`;
    const s = select(text, quote);
    const other =
      "Intro.\n\nThe quick brown fox jumps over the " +
      "fence, runs across three fields, swims a lake, climbs a hill, and at last sleeps under a tree by ".repeat(3) +
      "the lazy dog near the river bank today.\n";
    expect(locate(other, s)).toBeNull();
  });
});
