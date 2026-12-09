// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { EditorState } from "@codemirror/state";
import { Decoration, EditorView } from "@codemirror/view";

import { configFor, DiagramWidget, fillIn, hexOf, inkOn, legible, over, paletteFrom, parseColour, reason } from "./mermaid";

// The package draws by measuring text, which jsdom can't. What is tested
// here is what is done with a drawing, and with the lack of one.
const engine = vi.hoisted(() => ({
  asked: [] as Array<{ id: string; source: string }>,
  configured: [] as unknown[],
  /** What the next drawings have inside them, besides their first line. */
  inside: "",
}));
vi.mock("mermaid", () => ({
  default: {
    initialize: (config: unknown) => engine.configured.push(config),
    render: async (id: string, source: string) => {
      engine.asked.push({ id, source });
      if (source.includes("nonsense")) throw new Error("Parse error on line 2:\n...nonsense\n---^");
      return {
        svg:
          `<svg id="${id}" style="max-width: 412.5px;" viewBox="0 0 412.5 80">` +
          `<style>#${id} .node{fill:red}</style>` +
          `<a href="https://example.com" xlink:href="https://example.com"><text>${source.split("\n")[0]}</text></a>` +
          `${engine.inside.split("ID").join(id)}</svg>`,
      };
    },
  },
}));

const LIGHT = {
  page: "rgb(255, 255, 255)",
  text: "rgb(29, 29, 31)",
  quiet: "rgba(60, 60, 67, 0.6)",
  edge: "rgba(60, 60, 67, 0.3)",
  fill: "color(srgb 0.96 0.96 0.97)",
  subtle: "rgba(120, 120, 128, 0.08)",
  hair: "rgba(60, 60, 67, 0.18)",
  accent: "rgb(0, 122, 255)",
  note: "rgb(255, 244, 204)",
  noteEdge: "rgb(230, 180, 40)",
  ink: "rgb(29, 29, 31)",
  critical: "rgb(200, 40, 40)",
};

describe("colours", () => {
  it("reads what a browser reports and what a stylesheet says", () => {
    expect(parseColour("#fff")).toEqual([255, 255, 255, 1]);
    expect(parseColour("#1C1C1E")).toEqual([28, 28, 30, 1]);
    expect(parseColour("#00000080")?.[3]).toBeCloseTo(0.5, 2);
    expect(parseColour("rgb(10, 20, 30)")).toEqual([10, 20, 30, 1]);
    expect(parseColour("rgba(10, 20, 30, 0.25)")).toEqual([10, 20, 30, 0.25]);
    expect(parseColour("rgb(10 20 30 / 50%)")).toEqual([10, 20, 30, 0.5]);
    expect(parseColour("color(srgb 1 0.5 0 / 0.4)")).toEqual([255, 127.5, 0, 0.4]);
    expect(parseColour("transparent")).toEqual([0, 0, 0, 0]);
  });

  it("gives up on what it can't read rather than guess", () => {
    for (const value of ["", "var(--bg)", "#12345", "red", "color(display-p3 1 0 0)", "rgb(1, 2)"]) {
      expect(parseColour(value), value).toBeNull();
    }
  });

  it("lays a see-through colour over the page", () => {
    expect(hexOf(over([0, 0, 0, 0.5], [255, 255, 255, 1]))).toBe("#808080");
    expect(hexOf(over([10, 20, 30, 1], [255, 255, 255, 1]))).toBe("#0a141e");
  });

  it("picks the ink that reads best on a fill", () => {
    expect(inkOn("#257de0", ["#ffffff", "#1d1d1f"])).toBe("#ffffff");
    expect(inkOn("#f2a600", ["#ffffff", "#1d1d1f"])).toBe("#1d1d1f");
    expect(inkOn("nonsense", ["#ffffff", "#1d1d1f"])).toBe("#ffffff");
  });

  it("makes every colour of a palette solid hex, and knows a dark page", () => {
    const light = paletteFrom(LIGHT, " -apple-system, sans-serif ");
    expect(light.dark).toBe(false);
    expect(light.page).toBe("#ffffff");
    expect(light.fill).toBe("#f5f5f7");
    // 60% of rgb(60, 60, 67) over white.
    expect(light.quiet).toBe("#8a8a8e");
    expect(light.font).toBe("-apple-system, sans-serif");

    const dark = paletteFrom({ ...LIGHT, page: "rgb(28, 28, 30)", text: "rgb(245, 245, 247)" }, "");
    expect(dark.dark).toBe(true);
    expect(dark.font).toBe("system-ui, sans-serif");
    // Over the dark page this time.
    expect(dark.quiet).not.toBe(light.quiet);
  });

  it("falls back to the page for a colour it couldn't read", () => {
    const palette = paletteFrom({ ...LIGHT, fill: "var(--bg-code)" }, "x");
    expect(palette.fill).toBe(palette.page);
  });
});

describe("what mermaid is told", () => {
  const light = configFor(paletteFrom(LIGHT, "x"));
  const dark = configFor(paletteFrom({ ...LIGHT, page: "rgb(28, 28, 30)" }, "x"));

  it("never trusts the document, and draws no error of its own", () => {
    expect(light.securityLevel).toBe("strict");
    expect(light.suppressErrorRendering).toBe(true);
    expect(light.startOnLoad).toBe(false);
  });

  it("gives every colour as hex, which is all mermaid can work from", () => {
    const colours = (value: unknown, name: string): Array<[string, string]> =>
      typeof value === "string"
        ? [[name, value]]
        : value && typeof value === "object"
          ? Object.entries(value).flatMap(([key, inner]) => colours(inner, key))
          : [];
    const named = colours(light.themeVariables, "").filter(
      ([name]) => /colou?r|fill|bkg|background|border|^(pie|git|cScale|venn)\w*\d+$/i.test(name) && !/width|size/i.test(name),
    );
    expect(named.length).toBeGreaterThan(100);
    for (const [name, value] of named) {
      if (name === "plotColorPalette") continue;
      expect(value, name).toMatch(/^#[0-9a-f]{6}$/);
    }
  });

  it("steps the colours that tell things apart for the page they are on", () => {
    const vars = (config: typeof light) => config.themeVariables as Record<string, string>;
    expect(vars(light).pie1).toBe("#257de0");
    expect(vars(dark).pie1).toBe("#338ced");
    expect(vars(light).git0).toBe(vars(light).pie1);
    // Past the eighth they come round again.
    expect(vars(light).pie9).toBe(vars(light).pie1);
    expect(vars(light).cScale8).toBe(vars(light).cScale0);
    expect(vars(dark).darkMode).toBe(true);
  });
});

describe("why a diagram wasn't drawn", () => {
  it("is the first line of what mermaid said", () => {
    expect(reason(new Error("Parse error on line 3:\n...A --> \n-------^\nExpecting 'NODE'"))).toBe(
      "Parse error on line 3",
    );
    expect(reason("Lexical error.")).toBe("Lexical error");
    expect(reason(new Error("No diagram type detected matching given configuration for text: x"))).toBe(
      "Not a kind of diagram mermaid knows",
    );
    expect(reason(new Error(""))).toBe("Couldn't be drawn");
    expect(reason(new Error("x".repeat(300))).length).toBe(140);
  });
});

describe("what an older WebKit lacks", () => {
  // As macOS 12.0 has them: none of the four.
  const old = () => {
    class OldArray {}
    class OldString {}
    const scope = { Object: {}, Array: OldArray, String: OldString } as unknown as typeof globalThis;
    fillIn(scope);
    const call = <R>(on: object, name: string, self: unknown, ...args: unknown[]) =>
      (on as Record<string, (...a: unknown[]) => R>)[name].call(self, ...args);
    return {
      hasOwn: (object: object, key: string) => call<boolean>(scope.Object, "hasOwn", null, object, key),
      groupBy: (items: Iterable<unknown>, key: (item: never) => string) =>
        call<Record<string, unknown[]>>(scope.Object, "groupBy", null, items, key),
      at: (list: unknown[] | string, index: number) =>
        call<unknown>(typeof list === "string" ? OldString.prototype : OldArray.prototype, "at", list, index),
      clone: <T>(value: T) => call<T>(scope, "structuredClone", null, value),
    };
  };

  it("is given, to do what the real ones do", () => {
    const { hasOwn, groupBy, at, clone } = old();
    expect(hasOwn({ a: undefined }, "a")).toBe(true);
    expect(hasOwn({}, "toString")).toBe(false);
    expect(hasOwn(Object.create(null), "a")).toBe(false);

    const words = ["apple", "avocado", "banana"];
    const grouped = groupBy(words, (word: string) => word[0]);
    expect(grouped).toEqual({ a: ["apple", "avocado"], b: ["banana"] });
    expect(Object.getPrototypeOf(grouped)).toBeNull();
    expect(groupBy(new Set([1, 2, 3]), (n: number) => (n % 2 ? "odd" : "even"))).toEqual({ odd: [1, 3], even: [2] });

    for (const index of [0, 1, -1, -3, 3, -4, 1.9, NaN]) {
      expect(at(["a", "b", "c"], index), String(index)).toBe(["a", "b", "c"].at(index));
      expect(at("abc", index), String(index)).toBe("abc".at(index));
    }

    const loop: Record<string, unknown> = { points: [{ x: 1, y: 2 }], when: new Date(5), seen: new Set([1]) };
    loop.self = loop;
    loop.names = new Map([["a", { b: 1 }]]);
    const copy = clone(loop);
    expect(copy).toEqual(structuredClone(loop));
    expect(copy).not.toBe(loop);
    expect(copy.points).not.toBe(loop.points);
    expect((copy.points as object[])[0]).not.toBe((loop.points as object[])[0]);
    expect(copy.self).toBe(copy);
    expect(clone("text")).toBe("text");
    expect(clone(null)).toBeNull();
  });

  it("leaves alone what is there already", () => {
    const hasOwn = Object.hasOwn;
    const at = Array.prototype.at;
    const clone = globalThis.structuredClone;
    fillIn();
    expect(Object.hasOwn).toBe(hasOwn);
    expect(Array.prototype.at).toBe(at);
    expect(globalThis.structuredClone).toBe(clone);
  });
});

describe("a box the diagram coloured itself", () => {
  const light = paletteFrom(LIGHT, "x");
  const dark = paletteFrom({ ...LIGHT, page: "rgb(28, 28, 30)", text: "rgb(229, 229, 234)" }, "x");

  /** A box as mermaid draws one, its label in the text colour of `around`. */
  const box = (id: string, fill: string, says = "") =>
    `<g class="node default" id="${id}"><rect class="basic label-container" style="${fill}"></rect>` +
    `<g class="label" style="${says}"><rect></rect><foreignObject><div><span class="nodeLabel"><p>${id}</p></span></div></foreignObject></g></g>`;
  const group = (id: string, fill: string, inside: string) =>
    `<g class="cluster" id="${id}"><rect style="${fill}"></rect>` +
    `<g class="cluster-label"><foreignObject><div><span class="nodeLabel"><p>${id}</p></span></div></foreignObject></g>${inside}</g>`;

  let on: HTMLElement | undefined;
  afterEach(() => on?.remove());
  /** What is drawn, in the document, where the page's text is `text`. */
  function drawing(text: string, inside: string) {
    on = document.createElement("div");
    on.innerHTML = `<svg id="d1"><g style="color: ${text}">${inside}</g></svg>`;
    document.body.appendChild(on);
    return on;
  }

  it("has dark text when it is pale, on the dark page", () => {
    const rules = legible(drawing("rgb(229, 229, 234)", box("d1-Got", "fill:#d3f9d8 !important;stroke:#2b8a3e !important")), dark);
    expect(rules).toBe(`#d1 [id="d1-Got"] .nodeLabel{color:${dark.ink} !important}`);
  });

  it("has white text when it is dark, on the light page", () => {
    const rules = legible(drawing("rgb(29, 29, 31)", box("d1-Deep", "fill:#1c3d5a")), light);
    expect(rules).toBe(`#d1 [id="d1-Deep"] .nodeLabel{color:#ffffff !important}`);
  });

  it("is left alone where its text can be read already", () => {
    expect(legible(drawing("rgb(29, 29, 31)", box("d1-Pale", "fill:#d3f9d8")), light)).toBe("");
    expect(legible(drawing("rgb(229, 229, 234)", box("d1-Deep", "fill:#1c3d5a")), dark)).toBe("");
  });

  it("keeps the text colour it asks for, readable or not", () => {
    const inside = box("d1-Own", "fill:#d3f9d8 !important", "color:#c0eb75 !important");
    expect(legible(drawing("rgb(229, 229, 234)", inside), dark)).toBe("");
  });

  it("is not one the diagram left in the window's colours", () => {
    expect(legible(drawing("rgb(229, 229, 234)", box("d1-Plain", "")), dark)).toBe("");
    expect(legible(drawing("rgb(229, 229, 234)", box("d1-Edge", "stroke:#2b8a3e")), dark)).toBe("");
  });

  it("as a group, changes its own title and not the boxes inside it", () => {
    const inside = group("d1-Box", "fill:#fff3bf !important", box("d1-In", ""));
    expect(legible(drawing("rgb(229, 229, 234)", inside), dark)).toBe(
      `#d1 [id="d1-Box"]>.cluster-label .nodeLabel{color:${dark.ink} !important}`,
    );
  });

  it("is named in a rule that can't be broken out of", () => {
    const id = 'x"]{}</style><b>';
    const built = drawing("rgb(229, 229, 234)", box("d1-x", "fill:#d3f9d8"));
    built.querySelector(".node")!.id = id;
    const rules = legible(built, dark);
    // Nothing of the name is markup, or ends the string it is in.
    expect(rules).not.toContain("<");
    expect(rules.match(/"/g)?.length).toBe(2);
    expect(rules.match(/[{}]/g)?.length).toBe(2);
    // Read back by a browser, it names the same box.
    const style = document.createElement("style");
    style.textContent = rules;
    document.head.appendChild(style);
    const rule = (style.sheet!.cssRules[0] as CSSStyleRule).selectorText;
    style.remove();
    expect(built.querySelector(rule)).toBe(built.querySelector(".nodeLabel"));
  });
});

describe("a diagram on the page", () => {
  let view: EditorView | undefined;
  afterEach(() => {
    view?.destroy();
    view = undefined;
    engine.asked.length = 0;
  });

  /** A document with `widgets` at its end, each a block. */
  function page(...widgets: DiagramWidget[]) {
    const decorations = Decoration.set(
      widgets.map((widget, i) => Decoration.widget({ widget, block: true, side: i + 1 }).range(4)),
    );
    view = new EditorView({
      state: EditorState.create({ doc: "text", extensions: EditorView.decorations.of(decorations) }),
      parent: document.body,
    });
    return view;
  }
  const figures = (v: EditorView) => [...v.dom.querySelectorAll<HTMLElement>(".cm-md-mermaid")];
  const drawn = (v: EditorView, count = 1) =>
    vi.waitFor(() => expect(v.dom.querySelectorAll(".cm-md-mermaid-picture svg").length).toBe(count));

  it("is drawn off the page and put where the widget is", async () => {
    const v = page(new DiagramWidget("graph TD\n  A --> B", false));
    await drawn(v);
    expect(engine.asked.map((ask) => ask.source)).toEqual(["graph TD\n  A --> B"]);
    expect(figures(v)[0].textContent).toContain("graph TD");
    // Nothing of the drawing is left behind on the page.
    expect(document.querySelectorAll(".cm-md-mermaid-stage").length).toBe(0);
  });

  it("is told the window's colours before the first is drawn", async () => {
    await drawn(page(new DiagramWidget("pie\n  a: 1", false)));
    expect(engine.configured.length).toBe(1);
    expect(engine.configured[0]).toMatchObject({ theme: "base", securityLevel: "strict" });
  });

  it("gives each copy on the page ids of its own", async () => {
    const source = "graph LR\n  one --> two";
    const v = page(new DiagramWidget(source, false), new DiagramWidget(source, true));
    await drawn(v, 2);
    // Drawn once, shown twice.
    expect(engine.asked.filter((ask) => ask.source === source).length).toBe(1);
    const [a, b] = [...v.dom.querySelectorAll(".cm-md-mermaid-picture svg")];
    expect(a.id).not.toBe(b.id);
    // What is inside refers to its own id, not the other's.
    expect(a.querySelector("style")?.textContent).toContain(`#${a.id} `);
    expect(b.querySelector("style")?.textContent).toContain(`#${b.id} `);
  });

  it("keeps the text readable on a box the diagram coloured itself, in every copy", async () => {
    engine.inside =
      `<g style="color: rgb(29, 29, 31)"><g class="node default" id="ID-Deep"><rect class="basic label-container" style="fill:#1c3d5a"></rect>` +
      `<g class="label"><foreignObject><div><span class="nodeLabel"><p>Deep</p></span></div></foreignObject></g></g></g>`;
    const source = "graph LR\n  Deep\n  style Deep fill:#1c3d5a";
    const v = page(new DiagramWidget(source, false), new DiagramWidget(source, true));
    await drawn(v, 2);
    engine.inside = "";
    for (const svg of v.dom.querySelectorAll(".cm-md-mermaid-picture svg")) {
      const rules = [...svg.querySelectorAll("style")].at(-1)!.textContent;
      expect(rules).toBe(`#${svg.id} [id="${svg.id}-Deep"] .nodeLabel{color:#ffffff !important}`);
    }
    expect(document.querySelectorAll(".cm-md-mermaid-stage").length).toBe(0);
  });

  it("can't be followed anywhere", async () => {
    const v = page(new DiagramWidget("graph LR\n  link --> away", false));
    await drawn(v);
    const link = v.dom.querySelector(".cm-md-mermaid a")!;
    expect(link.getAttribute("href")).toBeNull();
    expect(link.getAttributeNS("http://www.w3.org/1999/xlink", "href")).toBeNull();
  });

  it("says how wide it is as a width, leaving the cap to the stylesheet", async () => {
    const v = page(new DiagramWidget("graph LR\n  wide --> er", false));
    await drawn(v);
    const svg = v.dom.querySelector<SVGSVGElement>(".cm-md-mermaid-picture svg")!;
    expect(svg.style.width).toBe("412.5px");
    expect(svg.style.maxWidth).toBe("");
  });

  it("shows its source and the reason when it can't be drawn", async () => {
    const v = page(new DiagramWidget("graph TD\n  nonsense -->", false));
    await vi.waitFor(() => expect(v.dom.querySelector(".cm-md-mermaid-error")).not.toBeNull());
    const [figure] = figures(v);
    expect(figure.querySelector("svg")).toBeNull();
    expect(figure.querySelector(".cm-md-mermaid-source")?.textContent).toBe("graph TD\n  nonsense -->");
    expect(figure.querySelector(".cm-md-mermaid-error")?.textContent).toBe("Parse error on line 2");
  });

  it("under its source, keeps the last drawing while the source doesn't parse", async () => {
    const good = new DiagramWidget("graph TD\n  kept --> here", true);
    const v = page(good);
    await drawn(v);
    const [figure] = figures(v);
    expect(figure.classList.contains("cm-md-mermaid-under")).toBe(true);

    const bad = new DiagramWidget("graph TD\n  kept --> nonsense", true);
    expect(bad.updateDOM(figure)).toBe(true);
    await vi.waitFor(() => expect(figure.querySelector(".cm-md-mermaid-error")).not.toBeNull(), { timeout: 2000 });
    // The source is on show above already; it isn't repeated.
    expect(figure.querySelector(".cm-md-mermaid-source")).toBeNull();
    expect(figure.querySelector(".cm-md-mermaid-picture")?.classList.contains("cm-md-mermaid-stale")).toBe(true);
    expect(figure.querySelector("svg")?.textContent).toContain("graph TD");

    // Mended: drawn again, and the reason goes.
    expect(new DiagramWidget("graph TD\n  kept --> mended", true).updateDOM(figure)).toBe(true);
    await vi.waitFor(() => expect(figure.querySelector(".cm-md-mermaid-error")).toBeNull(), { timeout: 2000 });
    expect(figure.querySelector(".cm-md-mermaid-stale")).toBeNull();
  });

  describe("looked at closer", () => {
    afterEach(() => {
      document.querySelector<HTMLElement>(".md-diagram-viewer-done")?.click();
    });
    const zoom = (figure: Element) => figure.querySelector<HTMLButtonElement>(":scope > .cm-md-mermaid-zoom");
    const closer = () => document.querySelector(".md-diagram-viewer .cm-md-mermaid-picture > svg");
    const later = () => new Promise((resolve) => setTimeout(resolve, 10));

    it("has a button for it once it is drawn, and none when it can't be", async () => {
      const v = page(new DiagramWidget("graph TD\n  big --> bigger", false), new DiagramWidget("graph TD\n  nonsense", false));
      await drawn(v);
      await vi.waitFor(() => expect(v.dom.querySelector(".cm-md-mermaid-error")).not.toBeNull());
      const [good, bad] = figures(v);
      expect(zoom(good)?.getAttribute("aria-label")).toBe("Enlarge diagram");
      expect(zoom(bad)).toBeNull();
    });

    it("opens by itself over the window, as a copy with ids of its own", async () => {
      const v = page(new DiagramWidget("graph TD\n  near --> nearer", false));
      await drawn(v);
      const [figure] = figures(v);
      expect(closer()).toBeNull();

      zoom(figure)!.click();
      const onPage = figure.querySelector(".cm-md-mermaid-picture svg")!;
      expect(closer()?.textContent).toContain("graph TD");
      expect(closer()!.id).not.toBe(onPage.id);
      expect(closer()!.querySelector("style")?.textContent).toContain(`#${closer()!.id} `);
      expect(closer()!.querySelector("a")?.getAttribute("href")).toBeNull();
      // The one on the page is as it was.
      expect(onPage.isConnected).toBe(true);
    });

    it("leaves the cursor and the keyboard where they were when its button is pressed", async () => {
      const widget = new DiagramWidget("graph TD\n  press --> me", false);
      const v = page(widget);
      await drawn(v);
      const button = zoom(figures(v)[0])!;
      const down = new MouseEvent("mousedown", { bubbles: true, cancelable: true });
      button.dispatchEvent(down);
      expect(down.defaultPrevented).toBe(true);
      // The editor is told the press is not its own; one on the diagram is.
      expect(widget.ignoreEvent(down)).toBe(true);
      const onDiagram = new MouseEvent("mousedown", { bubbles: true });
      figures(v)[0].querySelector(".cm-md-mermaid-picture")!.dispatchEvent(onDiagram);
      expect(widget.ignoreEvent(onDiagram)).toBe(false);
    });

    it("shows what the diagram on the page comes to show", async () => {
      const v = page(new DiagramWidget("graph TD\n  first --> draft", true));
      await drawn(v);
      const [figure] = figures(v);
      zoom(figure)!.click();
      expect(closer()?.textContent).toContain("graph TD");

      new DiagramWidget("sequenceDiagram\n  second ->> draft", true).updateDOM(figure);
      await vi.waitFor(() => expect(closer()?.textContent).toContain("sequenceDiagram"), { timeout: 2000 });
      // A source that doesn't parse leaves the last drawing there, as on the page.
      new DiagramWidget("sequenceDiagram\n  nonsense", true).updateDOM(figure);
      await vi.waitFor(() => expect(figure.querySelector(".cm-md-mermaid-error")).not.toBeNull(), { timeout: 2000 });
      expect(closer()?.textContent).toContain("sequenceDiagram");
    });

    it("stays open when another figure takes the place of the one it was opened from", async () => {
      // In Edit, the diagram under its source and the one in place of it.
      const source = "graph TD\n  same --> diagram";
      const under = new DiagramWidget(source, true);
      const v = page(under, new DiagramWidget(source, false));
      await drawn(v, 2);
      const [first, second] = figures(v);
      zoom(first)!.click();

      under.destroy(first);
      await later();
      expect(closer()).not.toBeNull();

      // Now it is the second one's: gone with it.
      new DiagramWidget(source, false).destroy(second);
      await later();
      expect(closer()).toBeNull();
    });

    it("closes when the diagram is gone from the page", async () => {
      const v = page(new DiagramWidget("graph TD\n  going --> gone", false));
      await drawn(v);
      zoom(figures(v)[0])!.click();
      expect(closer()).not.toBeNull();
      v.destroy();
      view = undefined;
      await later();
      expect(closer()).toBeNull();
    });
  });

  it("is the same widget only for the same source in the same place", () => {
    const widget = new DiagramWidget("a", false);
    expect(widget.eq(new DiagramWidget("a", false))).toBe(true);
    expect(widget.eq(new DiagramWidget("b", false))).toBe(false);
    expect(widget.eq(new DiagramWidget("a", true))).toBe(false);
  });
});
