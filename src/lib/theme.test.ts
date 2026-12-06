import { describe, expect, it } from "vitest";
import {
  addHandle,
  colorAt,
  DEFAULT_THEME,
  handleAt,
  hexOf,
  hsbOf,
  moveHandle,
  parseTheme,
  pointOf,
  recolor,
  removeHandle,
  themeProperties,
  type HSB,
} from "./theme";

const FIELD = { width: 312, height: 230 };
const near = (a: number, b: number, digits = 6) => expect(a).toBeCloseTo(b, digits);
/** Hue distance, the short way round. */
const apart = (a: HSB, b: HSB) => ((b.h - a.h + 1.5) % 1) - 0.5;

describe("theme colours", () => {
  it("reads and writes hex", () => {
    for (const hex of ["#E5484D", "#0090FF", "#FFFFFF", "#000000", "#8E4EC6"]) {
      expect(hexOf(hsbOf(hex)!)).toBe(hex);
    }
    expect(hsbOf("not a colour")).toBeNull();
    expect(hsbOf("#fff")).toBeNull();
  });

  it("places a colour on the field where picking it there gives it back", () => {
    const color = { h: 0.3, s: 0.6, b: 0.9 };
    const at = pointOf(color, FIELD);
    const back = colorAt(at.x, at.y, FIELD);
    near(back.h, 0.3);
    near(back.s, 0.6);
    // Red is to the right of the centre, a quarter turn is straight up.
    expect(pointOf({ h: 0, s: 1, b: 1 }, FIELD).x).toBeGreaterThan(FIELD.width / 2);
    expect(pointOf({ h: 0.25, s: 1, b: 1 }, FIELD).y).toBeLessThan(FIELD.height / 2);
  });

  it("finds the handle under the pointer", () => {
    const handles = [
      { h: 0, s: 0.5, b: 0.9 },
      { h: 0.5, s: 0.5, b: 0.9 },
    ];
    const second = pointOf(handles[1], FIELD);
    expect(handleAt(handles, second.x + 3, second.y, FIELD)).toBe(1);
    expect(handleAt(handles, FIELD.width / 2, 0, FIELD)).toBeNull();
  });

  it("turns every colour with the big handle and moves the others alone", () => {
    const handles = [
      { h: 0.1, s: 0.5, b: 0.9 },
      { h: 0.3, s: 0.4, b: 0.8 },
      { h: 0.95, s: 0.6, b: 0.7 },
    ];
    const turned = moveHandle(handles, 0, { h: 0.6, s: 0.7 });
    expect(turned[0]).toEqual({ h: 0.6, s: 0.7, b: 0.9 });
    near(apart(turned[0], turned[1]), apart(handles[0], handles[1]));
    near(apart(turned[0], turned[2]), apart(handles[0], handles[2]));
    near(turned[1].s, 0.6);
    near(turned[2].s, 0.8);
    expect(turned[1].b).toBe(0.8);

    const alone = moveHandle(handles, 2, { h: 0.5, s: 0.2 });
    expect(alone.slice(0, 2)).toEqual(handles.slice(0, 2));
    expect(alone[2]).toEqual({ h: 0.5, s: 0.2, b: 0.7 });
  });

  it("recolours from a swatch, keeping the colours' spacing", () => {
    const handles = [
      { h: 0.1, s: 0.5, b: 0.9 },
      { h: 0.3, s: 0.6, b: 0.9 },
    ];
    const swatch = hsbOf("#0090FF")!;
    const result = recolor(handles, swatch);
    expect(result[0]).toEqual(swatch);
    near(apart(result[0], result[1]), apart(handles[0], handles[1]));
    // A grey makes them all that grey.
    const grey = recolor(handles, hsbOf("#747474")!);
    expect(grey.every((c) => c.s === 0 && hexOf(c) === "#747474")).toBe(true);
  });

  it("adds up to three colours and always keeps one", () => {
    let handles = [{ h: 0.9, s: 0.2, b: 0.9 }];
    handles = addHandle(handles);
    near(handles[1].h, 0.08);
    expect(handles[1].s).toBe(0.35);
    handles = addHandle(addHandle(handles));
    expect(handles).toHaveLength(3);
    expect(removeHandle(handles, 1).map((c) => c.h)).toEqual([handles[0].h, handles[2].h]);
    // With the first selected, the last goes: the big handle stays.
    expect(removeHandle(handles, 0)).toEqual(handles.slice(0, 2));
    expect(removeHandle([handles[0]], 0)).toHaveLength(1);
  });
});

describe("stored themes", () => {
  it("falls back to the default for anything missing or malformed", () => {
    expect(parseTheme(undefined)).toEqual(DEFAULT_THEME);
    expect(parseTheme("{not json")).toEqual(DEFAULT_THEME);
    expect(parseTheme(JSON.stringify({ colors: ["#zzzzzz", 4], appearance: "sepia", intensity: 7, grain: "x" }))).toEqual({
      ...DEFAULT_THEME,
      intensity: 1,
    });
    expect(parseTheme(JSON.stringify({ colors: ["#aabbcc", "#112233", "#445566", "#778899"] })).colors).toEqual([
      "#AABBCC",
      "#112233",
      "#445566",
    ]);
  });
});

describe("theme on the window", () => {
  const theme = { ...DEFAULT_THEME, colors: ["#E5484D", "#0090FF"], intensity: 0.6, grain: 0.5 };

  it("leaves the window alone with no colour", () => {
    expect(Object.values(themeProperties(DEFAULT_THEME, false)).every((v) => v === null)).toBe(true);
  });

  it("tints the sidebar and washes the document lightly", () => {
    const light = themeProperties(theme, false);
    expect(light["--theme-sidebar"]).toBe(
      "linear-gradient(155deg, rgba(229, 72, 77, 0.58), rgba(0, 144, 255, 0.58)), linear-gradient(rgba(246, 246, 246, 0.552), rgba(246, 246, 246, 0.552))",
    );
    expect(light["--theme-wash"]).toBe("rgb(115, 108, 166)");
    expect(light["--theme-wash-amount"]).toBe("9.24%");
    expect(light["--theme-grain-blend"]).toBe("multiply");
    const dark = themeProperties(theme, true);
    expect(dark["--theme-sidebar"]).toContain("rgba(33, 33, 36, 0.552)");
    expect(dark["--theme-grain-blend"]).toBe("plus-lighter");
    expect(parseFloat(dark["--theme-wash-amount"]!)).toBeLessThan(parseFloat(light["--theme-wash-amount"]!));
  });
});
