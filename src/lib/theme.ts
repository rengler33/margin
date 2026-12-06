/**
 * The window's theme: up to three colours, light, dark or the system's
 * appearance, how strongly the colours tint the window, and grain.
 *
 * The editor and its colour maths are OpenBoard's (ThemeEditor.swift,
 * SpaceTheme.swift and site/theme.js, https://github.com/igorsyrbu/openboard),
 * used under its MIT licence:
 *
 *   Copyright (c) 2026 igorsyrbu and OpenBoard contributors
 *
 *   Permission is hereby granted, free of charge, to any person obtaining a
 *   copy of this software and associated documentation files (the
 *   "Software"), to deal in the Software without restriction, including
 *   without limitation the rights to use, copy, modify, merge, publish,
 *   distribute, sublicense, and/or sell copies of the Software, and to permit
 *   persons to whom the Software is furnished to do so, subject to the
 *   following conditions: The above copyright notice and this permission
 *   notice shall be included in all copies or substantial portions of the
 *   Software. THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND.
 */

export type Appearance = "auto" | "light" | "dark";

export interface Theme {
  /** One to three colours, `#RRGGBB`. */
  colors: string[];
  appearance: Appearance;
  /** 0 to 1: how solid the sidebar is and how much the colours show. 0 is no colour at all. */
  intensity: number;
  /** 0 to 1. */
  grain: number;
}

export const DEFAULT_THEME: Theme = {
  colors: ["#8E4EC6", "#3E63DD"],
  appearance: "auto",
  intensity: 0,
  grain: 0,
};

/** How strong a theme starts once a colour is chosen with the tint off. */
export const FIRST_INTENSITY = 0.5;

/** A colour as hue, saturation and brightness, each 0 to 1. */
export interface HSB {
  h: number;
  s: number;
  b: number;
}

/** Preset colours, a page at a time. */
export const SWATCHES: Array<{ name: string; colors: string[] }> = [
  {
    name: "Vivid",
    colors: ["#E5484D", "#F76B15", "#FFC53D", "#46A758", "#12A594", "#0090FF", "#3E63DD", "#8E4EC6", "#D6409F"],
  },
  {
    name: "Pastel",
    colors: ["#F4C2C2", "#F8D5B5", "#F6E7A8", "#C8E6C0", "#B8E3DC", "#BBD8F2", "#C9C8F2", "#DCC6EE", "#F1C4DD"],
  },
  { name: "Neutral", colors: ["#FFFFFF", "#E4E4E4", "#C4C4C4", "#9C9C9C", "#747474", "#4E4E4E", "#2C2C2C", "#000000"] },
];

const clamp = (value: number, min = 0, max = 1) => Math.min(max, Math.max(min, value));
const wrap = (hue: number) => ((hue % 1) + 1) % 1;

// ── Colour ──────────────────────────────────────────────────────────────────

export function rgbOf({ h, s, b }: HSB): [number, number, number] {
  const i = Math.floor(h * 6);
  const f = h * 6 - i;
  const p = b * (1 - s);
  const q = b * (1 - f * s);
  const t = b * (1 - (1 - f) * s);
  const rows = [
    [b, t, p],
    [q, b, p],
    [p, b, t],
    [p, q, b],
    [t, p, b],
    [b, p, q],
  ];
  return rows[((i % 6) + 6) % 6].map((v) => Math.round(clamp(v) * 255)) as [number, number, number];
}

export function hexOf(color: HSB): string {
  return "#" + rgbOf(color).map((v) => v.toString(16).padStart(2, "0").toUpperCase()).join("");
}

export function hsbOf(hex: string): HSB | null {
  const match = /^#?([0-9a-f]{6})$/i.exec(hex.trim());
  if (!match) return null;
  const n = parseInt(match[1], 16);
  const [r, g, b] = [(n >> 16) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
  const max = Math.max(r, g, b);
  const d = max - Math.min(r, g, b);
  let h = 0;
  if (d) h = max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return { h: wrap(h / 6), s: max ? d / max : 0, b: max };
}

export const rgba = (color: HSB, alpha = 1) => `rgba(${rgbOf(color).join(", ")}, ${+alpha.toFixed(3)})`;

// ── The colour field ────────────────────────────────────────────────────────
// The angle around the centre is the hue, the distance from it the
// saturation. Brightness isn't on the field; a handle keeps its own.

export interface Field {
  width: number;
  height: number;
}

const radiusOf = ({ width, height }: Field) => Math.min(width, height) / 2 - 18;

export function colorAt(x: number, y: number, field: Field, brightness = 0.9): HSB {
  const dx = x - field.width / 2;
  const dy = field.height / 2 - y;
  return { h: wrap(Math.atan2(dy, dx) / (2 * Math.PI)), s: clamp(Math.hypot(dx, dy) / radiusOf(field)), b: brightness };
}

export function pointOf(color: HSB, field: Field): { x: number; y: number } {
  const angle = color.h * 2 * Math.PI;
  const distance = color.s * radiusOf(field);
  return { x: field.width / 2 + Math.cos(angle) * distance, y: field.height / 2 - Math.sin(angle) * distance };
}

/** The handle within reach of a point, nearest first, if any. */
export function handleAt(handles: HSB[], x: number, y: number, field: Field, reach = 26): number | null {
  let best: number | null = null;
  let nearest = reach;
  handles.forEach((handle, index) => {
    const at = pointOf(handle, field);
    const distance = Math.hypot(at.x - x, at.y - y);
    if (distance < nearest) {
      best = index;
      nearest = distance;
    }
  });
  return best;
}

/**
 * Move handle `index` to `to`. The first, big handle turns the whole set, so
 * the colours keep their spacing and stay in harmony; the others move alone.
 */
export function moveHandle(handles: HSB[], index: number, to: { h: number; s: number }): HSB[] {
  if (index !== 0) return handles.map((handle, i) => (i === index ? { ...handle, h: to.h, s: to.s } : handle));
  const first = handles[0];
  const turn = to.h - first.h;
  const reach = to.s - first.s;
  return handles.map((handle, i) =>
    i === 0 ? { ...handle, h: to.h, s: to.s } : { ...handle, h: wrap(handle.h + turn), s: clamp(handle.s + reach) },
  );
}

/**
 * Recolour the set from a swatch: the first handle takes it and the others
 * turn with it, keeping their spacing. A grey makes every handle that grey.
 */
export function recolor(handles: HSB[], swatch: HSB): HSB[] {
  const first = handles[0];
  if (!first) return [swatch];
  const turned = handles.map((handle) =>
    swatch.s < 0.05
      ? { h: handle.h, s: 0, b: swatch.b }
      : { h: wrap(swatch.h + handle.h - first.h), s: clamp(swatch.s + handle.s - first.s, 0.15, 1), b: swatch.b },
  );
  turned[0] = swatch;
  return turned;
}

/** A third of the way round from the last colour, up to three. */
export function addHandle(handles: HSB[]): HSB[] {
  const last = handles[handles.length - 1];
  if (!last || handles.length >= 3) return handles;
  return [...handles, { h: wrap(last.h + 0.18), s: Math.max(0.35, last.s), b: last.b }];
}

/** Take out the selected colour, or the last when the first is selected; one always stays. */
export function removeHandle(handles: HSB[], selected: number): HSB[] {
  if (handles.length <= 1) return handles;
  const index = selected > 0 && selected < handles.length ? selected : handles.length - 1;
  return handles.filter((_, i) => i !== index);
}

// ── Stored ──────────────────────────────────────────────────────────────────

/** A stored theme, with anything missing or malformed at its default. */
export function parseTheme(value: string | undefined): Theme {
  let raw: Partial<Theme> = {};
  try {
    raw = value ? JSON.parse(value) : {};
  } catch {
    raw = {};
  }
  const colors = Array.isArray(raw.colors)
    ? raw.colors.filter((c): c is string => typeof c === "string" && hsbOf(c) !== null).slice(0, 3)
    : [];
  const number = (v: unknown, fallback: number) => (typeof v === "number" && Number.isFinite(v) ? clamp(v) : fallback);
  return {
    colors: colors.length ? colors.map((c) => hexOf(hsbOf(c)!)) : DEFAULT_THEME.colors,
    appearance: raw.appearance === "light" || raw.appearance === "dark" ? raw.appearance : "auto",
    intensity: number(raw.intensity, DEFAULT_THEME.intensity),
    grain: number(raw.grain, DEFAULT_THEME.grain),
  };
}

/** A theme kept to come back to: its colours, strength and grain. Light or
 * dark is left as it is when one is chosen. */
export type Look = Pick<Theme, "colors" | "intensity" | "grain">;

/** As many saved looks as fit in a row of the editor. */
export const MAX_LOOKS = 5;

export function lookOf({ colors, intensity, grain }: Look): Look {
  return { colors: [...colors], intensity, grain };
}

/** The same colours, in the same order, at the same strength and grain (to the percent). */
export function sameLook(a: Look, b: Look): boolean {
  const percent = (v: number) => Math.round(v * 100);
  return (
    a.colors.length === b.colors.length &&
    a.colors.every((c, i) => c.toUpperCase() === b.colors[i].toUpperCase()) &&
    percent(a.intensity) === percent(b.intensity) &&
    percent(a.grain) === percent(b.grain)
  );
}

/** Whether `theme` can be saved to `looks`: it has colour, isn't there already, and there is room. */
export function canKeep(looks: Look[], theme: Look): boolean {
  return theme.intensity > 0 && looks.length < MAX_LOOKS && !looks.some((look) => sameLook(look, theme));
}

/** `looks` with `theme` added at the end, if it can be. */
export function keepLook(looks: Look[], theme: Look): Look[] {
  return canKeep(looks, theme) ? [...looks, lookOf(theme)] : looks;
}

/** Stored looks, leaving out any that are malformed or have no colour. */
export function parseLooks(value: string | undefined): Look[] {
  let raw: unknown;
  try {
    raw = value ? JSON.parse(value) : [];
  } catch {
    return [];
  }
  if (!Array.isArray(raw)) return [];
  return raw
    .filter(
      (item): item is Look =>
        typeof item === "object" &&
        item !== null &&
        Array.isArray((item as Look).colors) &&
        (item as Look).colors.some((c) => typeof c === "string" && hsbOf(c) !== null),
    )
    .map((item) => lookOf(parseTheme(JSON.stringify(item))))
    .filter((look) => look.intensity > 0)
    .slice(0, MAX_LOOKS);
}

// ── On the window ───────────────────────────────────────────────────────────

/** Custom properties that put a theme on the window (see tokens.css and the sidebar). */
export function themeProperties(theme: Theme, dark: boolean): Record<string, string | null> {
  const colors = theme.colors.map(hsbOf).filter((c): c is HSB => c !== null);
  if (!theme.intensity || !colors.length) {
    return {
      "--theme-sidebar": null,
      "--theme-wash": null,
      "--theme-wash-amount": null,
      "--theme-grain-opacity": null,
      "--theme-grain-blend": null,
    };
  }
  const stops = colors.length === 1 ? [colors[0], colors[0]] : colors;
  // How solid the sidebar is: at 0 the desktop shows through with only a
  // light tint; at 1 it is an opaque base with the full gradient over it.
  const strength = (0.25 + 0.55 * theme.intensity) * (dark ? 0.8 : 1);
  const base = dark ? "33, 33, 36" : "246, 246, 246";
  const solid = `rgba(${base}, ${+(0.92 * theme.intensity).toFixed(3)})`;
  // The document gets a wash of the colours, never more than a sixth.
  const average = [0, 1, 2].map((i) => stops.reduce((sum, c) => sum + rgbOf(c)[i], 0) / stops.length);
  const wash = theme.intensity * (dark ? 0.55 : 0.7) * 0.22;
  return {
    "--theme-sidebar": `linear-gradient(155deg, ${stops.map((c) => rgba(c, strength)).join(", ")}), linear-gradient(${solid}, ${solid})`,
    "--theme-wash": `rgb(${average.map(Math.round).join(", ")})`,
    "--theme-wash-amount": `${+(wash * 100).toFixed(2)}%`,
    "--theme-grain-opacity": String(+(theme.grain * (dark ? 0.08 : 0.14)).toFixed(3)),
    "--theme-grain-blend": dark ? "plus-lighter" : "multiply",
  };
}

let grainUrl: string | null = null;

/** A small tile of fixed noise, made once. Seeded, so it is the same every time. */
function grainTile(): string | null {
  if (grainUrl) return grainUrl;
  const side = 128;
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = side;
  const context = canvas.getContext?.("2d");
  if (!context) return null;
  const image = context.createImageData(side, side);
  let state = 0x9e3779b9;
  for (let i = 0; i < side * side; i++) {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    const v = state >>> 24;
    image.data.set([v, v, v, 255], i * 4);
  }
  context.putImageData(image, 0, 0);
  grainUrl = `url(${canvas.toDataURL("image/png")})`;
  return grainUrl;
}

const systemDark = () => window.matchMedia?.("(prefers-color-scheme: dark)").matches ?? false;
let current: Theme = DEFAULT_THEME;
let watching = false;
/** Where the theme goes: everything it colours is inside (see tokens.css). */
const holder = () => document.getElementById("app") ?? document.documentElement;
/** What is on the holder now, so only what changed is written: every write
 * to a custom property there restyles all that is inside. */
const written = new Map<string, string>();
let pending: Theme | null = null;
let frame = 0;

function write(name: string, value: string | null) {
  if ((written.get(name) ?? null) === value) return;
  const element = holder();
  if (value === null) {
    written.delete(name);
    element.style.removeProperty(name);
  } else {
    written.set(name, value);
    element.style.setProperty(name, value);
  }
}

/** Put `theme` on this window, and keep it right when the system's appearance changes. */
export function applyTheme(theme: Theme) {
  if (frame) cancelAnimationFrame(frame);
  frame = 0;
  pending = null;
  current = theme;
  const dark = theme.appearance === "auto" ? systemDark() : theme.appearance === "dark";
  for (const [name, value] of Object.entries(themeProperties(theme, dark))) write(name, value);
  write("--theme-grain", theme.intensity && theme.grain ? grainTile() : null);
  if (!watching && window.matchMedia) {
    watching = true;
    window.matchMedia("(prefers-color-scheme: dark)").addEventListener("change", () => applyTheme(current));
  }
}

/**
 * [applyTheme] in time for the next frame, for a drag: pointer events can
 * come faster than frames, and restyling the window for each is wasted.
 */
export function applyThemeSoon(theme: Theme) {
  pending = theme;
  frame ||= requestAnimationFrame(() => {
    frame = 0;
    if (pending) applyTheme(pending);
  });
}
