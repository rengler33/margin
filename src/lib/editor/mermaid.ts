/**
 * Diagrams: a fenced block marked `mermaid`, drawn (spec 010).
 *
 * This is the only file that touches the mermaid package. The package is
 * several times the size of the rest of the app, so it is loaded the first
 * time a diagram is on screen and not before.
 *
 * `preview.ts` decides which blocks are diagrams and where one goes; this
 * file draws it, in the window's own colours, and keeps what it has drawn.
 */

import { EditorView, WidgetType } from "@codemirror/view";
import type { MermaidConfig } from "mermaid";

import { defuse, lineIcon, openViewer, type Viewer } from "./viewer";

// ── Colour ──────────────────────────────────────────────────────────────────
// Mermaid works its colours out from a few it is given, and reads hex only.
// The window's are custom properties, some of them see-through, so each is
// read as the browser resolves it and laid over the page.

export type RGBA = [red: number, green: number, blue: number, alpha: number];

/** A colour as `getComputedStyle` gives it, or as written in tokens.css. */
export function parseColour(value: string): RGBA | null {
  const text = value.trim().toLowerCase();
  if (text === "transparent") return [0, 0, 0, 0];
  const hex = /^#([0-9a-f]{3,8})$/.exec(text)?.[1];
  if (hex && hex.length !== 5 && hex.length !== 7) {
    const wide = hex.length < 6 ? [...hex].map((c) => c + c).join("") : hex;
    const part = (i: number) => parseInt(wide.slice(i, i + 2), 16);
    return [part(0), part(2), part(4), wide.length === 8 ? part(6) / 255 : 1];
  }
  const call = /^(rgba?|color)\(([^)]*)\)$/.exec(text);
  if (!call) return null;
  const [body, alphaPart] = call[2].split("/");
  const parts = body.split(/[\s,]+/).filter(Boolean);
  const number = (part: string, whole: number) =>
    part.endsWith("%") ? (parseFloat(part) / 100) * whole : parseFloat(part);
  let channels: number[];
  let alpha = alphaPart?.trim();
  if (call[1] === "color") {
    // `color(srgb 0.9 0.9 0.9)`: what a `color-mix()` computes to.
    if (parts.shift() !== "srgb") return null;
    channels = parts.slice(0, 3).map((part) => number(part, 1) * 255);
  } else {
    channels = parts.slice(0, 3).map((part) => number(part, 255));
    alpha ??= parts[3];
  }
  const opacity = alpha === undefined ? 1 : number(alpha, 1);
  if (channels.length !== 3 || [...channels, opacity].some((n) => !Number.isFinite(n))) return null;
  const clamp = (n: number, max: number) => Math.min(max, Math.max(0, n));
  return [clamp(channels[0], 255), clamp(channels[1], 255), clamp(channels[2], 255), clamp(opacity, 1)];
}

/** `top` as it looks over `under`, which is taken to be solid. */
export function over(top: RGBA, under: RGBA): RGBA {
  const mix = (i: 0 | 1 | 2) => top[i] * top[3] + under[i] * (1 - top[3]);
  return [mix(0), mix(1), mix(2), 1];
}

export function hexOf(colour: RGBA): string {
  return "#" + [colour[0], colour[1], colour[2]].map((v) => Math.round(v).toString(16).padStart(2, "0")).join("");
}

/** Relative luminance, 0 (black) to 1 (white), as WCAG has it. */
export function luminance(colour: RGBA): number {
  const linear = (v: number) => {
    const s = v / 255;
    return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * linear(colour[0]) + 0.7152 * linear(colour[1]) + 0.0722 * linear(colour[2]);
}

const contrast = (a: RGBA, b: RGBA) => {
  const [light, dark] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (light + 0.05) / (dark + 0.05);
};

/** Whichever of `inks` reads best on `fill`. */
export function inkOn(fill: string, inks: string[]): string {
  const under = parseColour(fill);
  if (!under) return inks[0];
  let best = inks[0];
  let most = 0;
  for (const ink of inks) {
    const colour = parseColour(ink);
    const ratio = colour ? contrast(colour, under) : 0;
    if (ratio > most) [best, most] = [ink, ratio];
  }
  return best;
}

/**
 * Colours for what a diagram tells apart by colour alone: the slices of a
 * pie, the branches of a git graph. Eight hues, in an order that keeps
 * neighbours apart for readers who are colour-blind, and stepped separately
 * for the light page and the dark (see the decisions log, 2026-12-09). Past
 * the eighth they come round again.
 */
const SERIES = {
  light: ["#257de0", "#f47230", "#00b894", "#f2a600", "#ee7fac", "#008a17", "#6a4ce2", "#ec4647"],
  dark: ["#338ced", "#e76624", "#00a888", "#d28e05", "#e24d8b", "#0aac23", "#9887ef", "#eb6263"],
};

/** The window's colours a diagram is drawn in, every one solid, as hex. */
export interface Palette {
  dark: boolean;
  font: string;
  page: string;
  text: string;
  /** Lines and arrows. */
  quiet: string;
  /** The edge of a box. */
  edge: string;
  /** The inside of a box. */
  fill: string;
  /** A group's background, behind boxes. */
  subtle: string;
  hair: string;
  accent: string;
  note: string;
  noteEdge: string;
  /** Dark ink, in either appearance: for text on a coloured fill. */
  ink: string;
  critical: string;
}

/** The properties a palette is read from; see tokens.css. */
const TOKENS: Record<Exclude<keyof Palette, "dark" | "font">, string> = {
  page: "--bg",
  text: "--text-body",
  quiet: "--text-2",
  edge: "--text-4",
  fill: "--bg-code",
  subtle: "--fill-quiet",
  hair: "--border-strong",
  accent: "--accent-fill",
  note: "--thread-q-chip",
  noteEdge: "--thread-q-line",
  ink: "--on-highlight",
  critical: "--del-text",
};

const WHITE: RGBA = [255, 255, 255, 1];

/** Work a palette out from colours as the browser reports them. */
export function paletteFrom(colours: Record<keyof typeof TOKENS, string>, font: string): Palette {
  const page = over(parseColour(colours.page) ?? WHITE, WHITE);
  const solid = (name: keyof typeof TOKENS) => hexOf(over(parseColour(colours[name]) ?? page, page));
  const names = Object.keys(TOKENS) as Array<keyof typeof TOKENS>;
  const resolved = Object.fromEntries(names.map((name) => [name, solid(name)])) as Record<keyof typeof TOKENS, string>;
  return { ...resolved, page: hexOf(page), dark: luminance(page) < 0.2, font: font.trim() || "system-ui, sans-serif" };
}

function readPalette(scope: HTMLElement): Palette {
  // A custom property isn't resolved until something uses it.
  const probe = document.createElement("span");
  probe.style.display = "none";
  scope.appendChild(probe);
  const colours = {} as Record<keyof typeof TOKENS, string>;
  for (const [name, token] of Object.entries(TOKENS) as Array<[keyof typeof TOKENS, string]>) {
    probe.style.color = `var(${token})`;
    colours[name] = getComputedStyle(probe).color;
  }
  const font = getComputedStyle(scope).getPropertyValue("--font-ui");
  probe.remove();
  return paletteFrom(colours, font);
}

/** What mermaid is told, for a palette. */
export function configFor(p: Palette): MermaidConfig {
  const series = p.dark ? SERIES.dark : SERIES.light;
  const slot = (i: number) => series[i % series.length];
  const label = (i: number) => inkOn(slot(i), ["#ffffff", p.ink]);
  const numbered = (name: string, count: number, value: (i: number) => string, first = 0) =>
    Object.fromEntries(Array.from({ length: count }, (_, i) => [`${name}${i + first}`, value(i)]));
  return {
    startOnLoad: false,
    // The document may have come from anywhere: its labels are text, never
    // markup, and nothing in a diagram can be clicked.
    securityLevel: "strict",
    // A diagram that can't be drawn is said so by `Figure`, not by a
    // picture of a bomb left at the foot of the page.
    suppressErrorRendering: true,
    theme: "base",
    // Said outright: left unsaid, each kind of diagram has its own.
    look: "classic",
    fontFamily: p.font,
    // The size of the interface's text. Said here as well as in the theme:
    // a sequence diagram takes its sizes from this one, whatever its own say.
    fontSize: 14,
    // A box as wide as what it says, not 120 px at the least: across a
    // column of text, a few of those in a row are already too wide.
    flowchart: { minNodeWidth: 0 },
    // The day and the month, without the year, which a chart's title has
    // and which a column of text has no room to repeat under every line.
    gantt: { axisFormat: "%b %-d" },
    themeVariables: {
      darkMode: p.dark,
      background: p.page,
      fontFamily: p.font,
      fontSize: "14px",
      useGradient: false,
      dropShadow: "none",

      primaryColor: p.fill,
      primaryTextColor: p.text,
      primaryBorderColor: p.edge,
      secondaryColor: p.subtle,
      secondaryTextColor: p.text,
      secondaryBorderColor: p.hair,
      tertiaryColor: p.subtle,
      tertiaryTextColor: p.text,
      tertiaryBorderColor: p.hair,
      textColor: p.text,
      titleColor: p.text,
      lineColor: p.quiet,
      arrowheadColor: p.quiet,
      mainBkg: p.fill,
      nodeBorder: p.edge,
      clusterBkg: p.subtle,
      clusterBorder: p.hair,
      edgeLabelBackground: p.page,

      // Sequence
      actorBkg: p.fill,
      actorBorder: p.edge,
      actorLineColor: p.edge,
      signalColor: p.quiet,
      signalTextColor: p.text,
      labelBoxBkgColor: p.fill,
      labelBoxBorderColor: p.edge,
      activationBkgColor: p.fill,
      activationBorderColor: p.edge,
      sequenceNumberColor: p.page,
      noteBkgColor: p.note,
      noteTextColor: p.text,
      noteBorderColor: p.noteEdge,

      // State, class, entities
      labelBackgroundColor: p.page,
      compositeBackground: p.page,
      compositeTitleBackground: p.fill,
      compositeBorder: p.edge,
      altBackground: p.subtle,
      relationLabelBackground: p.page,
      attributeBackgroundColorOdd: p.page,
      attributeBackgroundColorEven: p.subtle,
      rowOdd: p.page,
      rowEven: p.subtle,

      // Gantt
      sectionBkgColor: p.subtle,
      sectionBkgColor2: p.subtle,
      altSectionBkgColor: p.page,
      excludeBkgColor: p.subtle,
      gridColor: p.hair,
      taskBkgColor: slot(0),
      taskBorderColor: slot(0),
      taskTextColor: label(0),
      taskTextLightColor: label(0),
      taskTextDarkColor: p.text,
      taskTextOutsideColor: p.text,
      activeTaskBkgColor: slot(2),
      activeTaskBorderColor: slot(2),
      doneTaskBkgColor: p.fill,
      doneTaskBorderColor: p.edge,
      critBkgColor: slot(7),
      critBorderColor: slot(7),
      todayLineColor: p.critical,
      vertLineColor: p.quiet,

      // Told apart by colour
      ...numbered("pie", 12, slot, 1),
      pieTitleTextSize: "16px",
      pieTitleTextColor: p.text,
      pieSectionTextSize: "13px",
      pieSectionTextColor: p.ink,
      pieLegendTextSize: "13px",
      pieLegendTextColor: p.text,
      // Slices are kept apart by a gap of page, not an outline.
      pieStrokeColor: p.page,
      pieStrokeWidth: "2px",
      pieOuterStrokeColor: p.page,
      pieOuterStrokeWidth: "0px",
      pieOpacity: "1",
      ...numbered("cScale", 12, slot),
      ...numbered("cScaleLabel", 12, label),
      ...numbered("cScaleInv", 12, label),
      ...numbered("cScalePeer", 12, slot),
      ...numbered("fillType", 8, slot),
      ...numbered("git", 8, slot),
      ...numbered("gitInv", 8, label),
      ...numbered("gitBranchLabel", 8, label),
      ...numbered("venn", 8, slot, 1),
      tagLabelColor: p.text,
      tagLabelBackground: p.fill,
      tagLabelBorder: p.edge,
      commitLabelColor: p.text,
      commitLabelBackground: p.fill,

      // Charts
      quadrant1Fill: p.fill,
      quadrant2Fill: p.subtle,
      quadrant3Fill: p.fill,
      quadrant4Fill: p.subtle,
      quadrant1TextFill: p.quiet,
      quadrant2TextFill: p.quiet,
      quadrant3TextFill: p.quiet,
      quadrant4TextFill: p.quiet,
      quadrantPointFill: slot(0),
      quadrantPointTextFill: p.text,
      quadrantXAxisTextFill: p.text,
      quadrantYAxisTextFill: p.text,
      quadrantInternalBorderStrokeFill: p.hair,
      quadrantExternalBorderStrokeFill: p.edge,
      quadrantTitleFill: p.text,
      xyChart: {
        backgroundColor: p.page,
        titleColor: p.text,
        dataLabelColor: p.text,
        legendTextColor: p.text,
        xAxisTitleColor: p.text,
        xAxisLabelColor: p.quiet,
        xAxisTickColor: p.edge,
        xAxisLineColor: p.edge,
        yAxisTitleColor: p.text,
        yAxisLabelColor: p.quiet,
        yAxisTickColor: p.edge,
        yAxisLineColor: p.edge,
        plotColorPalette: series.join(","),
      },
      radar: { axisColor: p.edge, graticuleColor: p.edge },
      archEdgeColor: p.quiet,
      archEdgeArrowColor: p.quiet,
      archGroupBorderColor: p.edge,
    },
  };
}

// ── Drawing ─────────────────────────────────────────────────────────────────

/** A diagram as drawn, or why it wasn't. `again` is for a failure that says
 * nothing about the diagram, which the next showing of it should retry. */
export type Drawing = { svg: string; id: string } | { error: string; again?: boolean };

type Engine = (typeof import("mermaid"))["default"];
let engine: Promise<Engine> | null = null;

/** A copy of plain data, all the way down: what mermaid clones. */
function copyOf<T>(value: T, seen = new Map<object, unknown>()): T {
  if (typeof value !== "object" || value === null) return value;
  if (seen.has(value)) return seen.get(value) as T;
  const start = <C>(copy: C) => (seen.set(value, copy), copy);
  if (Array.isArray(value)) {
    const copy = start<unknown[]>([]);
    for (const item of value) copy.push(copyOf(item, seen));
    return copy as T;
  }
  if (value instanceof Date) return new Date(value.getTime()) as T;
  if (value instanceof Map) {
    const copy = start(new Map());
    for (const [key, item] of value) copy.set(copyOf(key, seen), copyOf(item, seen));
    return copy as T;
  }
  if (value instanceof Set) {
    const copy = start(new Set());
    for (const item of value) copy.add(copyOf(item, seen));
    return copy as T;
  }
  const copy = start<Record<string, unknown>>({});
  for (const [key, item] of Object.entries(value)) copy[key] = copyOf(item, seen);
  return copy as T;
}

/**
 * The app runs on the WebKit of the macOS it is on, back to 12.0, and
 * mermaid calls four things that came later: `structuredClone`,
 * `Object.hasOwn` and `at` with 12.3, `Object.groupBy` with 14.4. Each is
 * given here where it is missing, as far as mermaid uses it. Without them a
 * diagram there would show only its source, and the reason.
 */
export function fillIn(scope: typeof globalThis = globalThis) {
  const give = (on: object, name: string, value: unknown) => {
    if (!(name in on)) Object.defineProperty(on, name, { value, writable: true, configurable: true });
  };
  give(scope.Object, "hasOwn", (object: object, key: PropertyKey) =>
    Object.prototype.hasOwnProperty.call(object, key),
  );
  give(scope.Object, "groupBy", <T>(items: Iterable<T>, key: (item: T, index: number) => PropertyKey) => {
    const groups = Object.create(null) as Record<PropertyKey, T[]>;
    let index = 0;
    for (const item of items) (groups[key(item, index++)] ??= []).push(item);
    return groups;
  });
  function at(this: ArrayLike<unknown>, index: number) {
    const whole = Math.trunc(index) || 0;
    return this[whole < 0 ? whole + this.length : whole];
  }
  give(scope.Array.prototype, "at", at);
  give(scope.String.prototype, "at", at);
  give(scope, "structuredClone", (value: unknown) => copyOf(value));
}

function load(): Promise<Engine> {
  if (!engine) fillIn();
  engine ??= import("mermaid").then((module) => module.default);
  // Not found once (a build without its chunk) needn't mean never.
  engine.catch(() => (engine = null));
  return engine;
}

/** Marks the ids of this window's diagrams, which are made unique each
 * time one is put on the page (see `Figure.put`). */
const ID = `mmd${Math.random().toString(36).slice(2, 8)}n`;
let serial = 0;
/** Mermaid draws one diagram at a time, with one configuration. */
let queue: Promise<unknown> = Promise.resolve();
let configured: string | null = null;

/** The first line of what went wrong, which is the part that says it. */
export function reason(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  const first = message.split("\n")[0].trim().replace(/[:.]$/, "");
  if (/^No diagram type detected/i.test(first)) return "Not a kind of diagram mermaid knows";
  return first.length > 140 ? `${first.slice(0, 139)}…` : first || "Couldn't be drawn";
}

/**
 * Where a diagram is drawn before it is shown. Mermaid measures its text as
 * it draws, so this has what a diagram on the page has: the same width to
 * fill and the same type (`.cm-md-mermaid` in editor.css).
 */
function stage(width: number): HTMLElement {
  const element = document.createElement("div");
  element.className = "cm-md-mermaid cm-md-mermaid-stage";
  element.setAttribute("aria-hidden", "true");
  element.style.width = `${width}px`;
  document.body.appendChild(element);
  return element;
}

/** Under this, text is hard to read on what is behind it (WCAG's 4.5:1). */
const READABLE = 4.5;

/** `text` inside a quoted string in a stylesheet, whatever is in it. */
const quoted = (text: string) =>
  [...text].map((c) => (/[\w-]/.test(c) ? c : `\\${c.codePointAt(0)!.toString(16)} `)).join("");

/**
 * Rules for the boxes a diagram coloured itself (`style`, `classDef`)
 * without saying what colour their text is. The text is then the page's,
 * which on the dark page is pale, as most of the fills people pick are:
 * where it can't be read on its box, it is set in an ink that can. A box
 * that says its own text colour keeps it.
 *
 * `drawing` is in the document, for the browser to say what each colour
 * comes to (a name, a class's rule).
 */
export function legible(drawing: Element, p: Palette): string {
  const id = drawing.querySelector("svg")?.id;
  const page = parseColour(p.page);
  if (!id || !page) return "";
  const colour = (value: string, under: RGBA) => {
    const read = parseColour(value);
    return read && read[3] > 0 ? over(read, under) : null;
  };
  const rules: string[] = [];
  for (const box of drawing.querySelectorAll<SVGGElement>("g.node[id], g.cluster[id]")) {
    const group = box.classList.contains("cluster");
    const label = box.querySelector(group ? ":scope > .cluster-label .nodeLabel" : ".nodeLabel");
    if (!label) continue;
    const said = label.closest('[style*="color"]');
    if (said && box.contains(said)) continue;
    const shape = [...box.querySelectorAll<SVGElement>("rect, polygon, circle, ellipse, path")].find(
      (each) => /(^|;)\s*fill\s*:/.test(each.getAttribute("style") ?? "") && !each.closest(".label, .cluster-label"),
    );
    const fill = shape && colour(getComputedStyle(shape).fill, page);
    const text = fill && colour(getComputedStyle(label).color, fill);
    if (!fill || !text || contrast(text, fill) >= READABLE) continue;
    const ink = inkOn(hexOf(fill), [hexOf(text), p.text, p.ink, "#ffffff"]);
    if (ink === hexOf(text)) continue;
    const at = `#${id} [id="${quoted(box.id)}"]`;
    rules.push(`${at}${group ? ">.cluster-label" : ""} .nodeLabel{color:${ink} !important}`);
  }
  return rules.join("");
}

/** A drawing with the rules that keep its text readable, if it needs any. */
function readable(svg: string, on: HTMLElement, p: Palette): string {
  // Nearly every diagram: nothing in it is coloured by hand.
  const end = svg.lastIndexOf("</svg>");
  if (end < 0 || !/style="[^"]*fill\s*:/.test(svg)) return svg;
  on.innerHTML = svg;
  const rules = legible(on, p);
  on.textContent = "";
  return rules ? `${svg.slice(0, end)}<style>${rules}</style>${svg.slice(end)}` : svg;
}

function draw(source: string, palette: Palette, key: string, width: number): Promise<Drawing> {
  const run = queue.then(async (): Promise<Drawing> => {
    const id = `${ID}${++serial}`;
    const on = stage(width);
    try {
      let mermaid: Engine;
      try {
        mermaid = await load();
      } catch {
        return { error: "Diagrams couldn't be loaded", again: true };
      }
      if (configured !== key) {
        mermaid.initialize(configFor(palette));
        configured = key;
      }
      const { svg } = await mermaid.render(id, source, on);
      return { svg: readable(svg, on, palette), id };
    } catch (error) {
      return { error: reason(error) };
    } finally {
      on.remove();
    }
  });
  queue = run;
  return run;
}

/** Diagrams drawn already, newest last, by palette and source. */
const drawn = new Map<string, Drawing>();
const drawing = new Map<string, Promise<Drawing>>();
const KEPT = 80;

function keep(key: string, result: Drawing) {
  drawn.delete(key);
  drawn.set(key, result);
  for (const oldest of drawn.keys()) {
    if (drawn.size <= KEPT) break;
    drawn.delete(oldest);
  }
}

/** How tall each diagram came out, so that one not yet on screen takes
 * about the room it will. */
const heights = new Map<string, number>();

// ── The window's colours, as they are now ───────────────────────────────────

let palette: { colours: Palette; key: string } | null = null;
const figures = new Set<Figure>();
/** The diagram being looked at closer (viewer.ts), and the figure on the
 * page it is the diagram of: what that one comes to show, this shows. */
let closer: { viewer: Viewer; figure: Figure } | null = null;
let watching = false;

function paletteFor(scope: HTMLElement) {
  if (!palette) {
    const colours = readPalette(scope);
    palette = { colours, key: JSON.stringify(colours) };
  }
  return palette;
}

/** Draw every diagram on show again if the window's colours have changed:
 * light to dark, or a theme's wash on the page (spec 005). */
function watch() {
  if (watching) return;
  watching = true;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const changed = () => {
    clearTimeout(timer);
    // A theme being dragged changes with every frame.
    timer = setTimeout(() => {
      const before = palette?.key;
      palette = null;
      for (const figure of [...figures]) {
        if (!figure.dom.isConnected) figure.close();
        else if (paletteFor(figure.view.dom).key !== before) figure.show(figure.source, false);
      }
    }, 150);
  };
  window.matchMedia?.("(prefers-color-scheme: dark)").addEventListener("change", changed);
  const app = document.getElementById("app");
  if (app && typeof MutationObserver !== "undefined") {
    new MutationObserver(changed).observe(app, { attributes: true, attributeFilter: ["style"] });
  }
}

// ── On the page ─────────────────────────────────────────────────────────────

/** One diagram on the page: what it shows, and what it is waiting for. */
class Figure {
  source = "";
  private wanted = "";
  private timer: ReturnType<typeof setTimeout> | undefined;
  private closed = false;
  /** What is drawn here now, if anything is. */
  private drawing: Extract<Drawing, { svg: string }> | null = null;
  /** How many times a diagram has been put on the page, anywhere. */
  private static copies = 0;

  constructor(
    readonly dom: HTMLElement,
    readonly view: EditorView,
    /** Under its source, which is on show, rather than in place of it. */
    public under: boolean,
  ) {
    figures.add(this);
    watch();
  }

  /**
   * Show `source` drawn. `soon` is for a source being typed: it is drawn
   * once the typing pauses, and until it is the last drawing stays.
   */
  show(source: string, soon: boolean) {
    this.source = source;
    this.dom.className = this.under ? "cm-md-mermaid cm-md-mermaid-under" : "cm-md-mermaid";
    const { colours, key: paletteKey } = paletteFor(this.view.dom);
    const key = `${paletteKey}\n${source}`;
    if (key === this.wanted) return;
    this.wanted = key;
    clearTimeout(this.timer);

    const ready = drawn.get(key);
    if (ready) {
      keep(key, ready);
      this.put(ready);
      return;
    }
    if (!this.dom.firstChild) {
      const height = heights.get(source);
      if (height) this.dom.style.minHeight = `${height}px`;
    }
    const start = () => {
      let pending = drawing.get(key);
      if (!pending) {
        // As wide as the column, less its gutters.
        const width = Math.max(320, (this.view.contentDOM.clientWidth || 760) - 80);
        pending = draw(source, colours, paletteKey, width).then((result) => {
          drawing.delete(key);
          if (!("again" in result)) keep(key, result);
          return result;
        });
        drawing.set(key, pending);
      }
      void pending.then((result) => {
        if (this.closed || this.wanted !== key) return;
        this.put(result);
        if ("again" in result) this.wanted = "";
      });
    };
    if (soon) this.timer = setTimeout(start, 250);
    else start();
  }

  private put(result: Drawing) {
    const { dom } = this;
    dom.style.minHeight = "";
    let picture = dom.querySelector<HTMLElement>(":scope > .cm-md-mermaid-picture");
    dom.querySelector(":scope > .cm-md-mermaid-source")?.remove();
    dom.querySelector(":scope > .cm-md-mermaid-error")?.remove();

    if ("svg" in result) {
      if (!picture) {
        picture = document.createElement("div");
        dom.prepend(picture);
      }
      picture.className = "cm-md-mermaid-picture";
      this.drawing = result;
      picture.innerHTML = Figure.copy(result);
      // Mermaid says how wide a diagram is by capping a full-width one.
      // Said as its width, the stylesheet's own cap can apply instead,
      // which lets a wide diagram past the column of text (editor.css).
      const svg = picture.querySelector<SVGSVGElement>(":scope > svg");
      const natural = svg && parseFloat(svg.style.maxWidth);
      if (svg && natural) {
        svg.style.maxWidth = "";
        svg.style.width = `${natural}px`;
      }
      defuse(picture);
      if (!dom.querySelector(":scope > .cm-md-mermaid-zoom")) dom.appendChild(this.zoomButton());
      if (closer?.figure === this) closer.viewer.show(Figure.copy(result));
    } else {
      if (this.under) {
        // Half-typed, most likely. What was last drawn stays, dimmed.
        picture?.classList.add("cm-md-mermaid-stale");
      } else {
        // Nothing else shows the source here.
        picture?.remove();
        this.drawing = null;
        dom.querySelector(":scope > .cm-md-mermaid-zoom")?.remove();
        const source = document.createElement("pre");
        source.className = "cm-md-mermaid-source";
        source.textContent = this.source;
        dom.appendChild(source);
      }
      const error = document.createElement("div");
      error.className = "cm-md-mermaid-error";
      error.textContent = result.error;
      // Next to the source either way: under it, and so above a drawing.
      if (this.under) dom.prepend(error);
      else dom.appendChild(error);
    }

    const source = this.source;
    this.view.requestMeasure({
      key: this,
      read: () => {
        if (dom.isConnected) {
          if (heights.size > 500) heights.clear();
          heights.set(source, dom.getBoundingClientRect().height);
        }
      },
    });
  }

  /** A drawing's markup, to put on the page once. The same drawing may be
   * on the page twice (both sides of a comparison, or here and closer), and
   * what is inside one refers to its id. */
  private static copy(drawing: Extract<Drawing, { svg: string }>): string {
    return drawing.svg.split(drawing.id).join(`${drawing.id}c${++Figure.copies}`);
  }

  /** In the corner, while the pointer is over the diagram: opens it closer. */
  private zoomButton(): HTMLElement {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "cm-md-mermaid-zoom";
    button.title = "Enlarge";
    button.setAttribute("aria-label", "Enlarge diagram");
    button.appendChild(lineIcon("enlarge", 14));
    // Pressing it is not a click in the document: the cursor and the
    // keyboard stay where they are.
    button.addEventListener("mousedown", (event) => event.preventDefault());
    button.addEventListener("click", () => this.enlarge());
    return button;
  }

  private enlarge() {
    if (!this.drawing) return;
    const viewer = openViewer(Figure.copy(this.drawing), () => {
      if (closer?.viewer === viewer) closer = null;
    });
    closer = { viewer, figure: this };
  }

  close() {
    this.closed = true;
    clearTimeout(this.timer);
    figures.delete(this);
    if (closer?.figure !== this) return;
    // Taken off the page, with its diagram being looked at closer. Another
    // figure may have taken its place: in Edit one under its source becomes
    // one in place of it as the keyboard leaves the document, which opening
    // the viewer does. If none has, the diagram is gone, and so is the view.
    setTimeout(() => {
      if (closer?.figure !== this) return;
      const heir = [...figures].find(
        (other) => other.view === this.view && other.source === this.source && other.dom.isConnected,
      );
      if (heir) closer.figure = heir;
      else closer.viewer.close();
    }, 0);
  }
}

const figureOf = new WeakMap<HTMLElement, Figure>();

/** A diagram, in place of its source or under it. */
export class DiagramWidget extends WidgetType {
  constructor(
    readonly source: string,
    readonly under: boolean,
  ) {
    super();
  }
  eq(other: DiagramWidget) {
    return other.source === this.source && other.under === this.under;
  }
  get estimatedHeight() {
    return heights.get(this.source) ?? -1;
  }
  toDOM(view: EditorView) {
    const dom = document.createElement("div");
    const figure = new Figure(dom, view, this.under);
    figureOf.set(dom, figure);
    figure.show(this.source, false);
    return dom;
  }
  /** The source changed: keep what is drawn until the new one is. */
  updateDOM(dom: HTMLElement) {
    const figure = figureOf.get(dom);
    if (!figure) return false;
    figure.under = this.under;
    figure.show(this.source, true);
    return true;
  }
  destroy(dom: HTMLElement) {
    figureOf.get(dom)?.close();
  }
  /** A click on a diagram is a click in the document, and puts the cursor
   * in its source. One on its button is the button's. */
  ignoreEvent(event: Event) {
    return event.target instanceof Element && !!event.target.closest(".cm-md-mermaid-zoom");
  }
}
