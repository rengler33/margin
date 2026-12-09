// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";

import { defuse, fitScale, naturalSize, nextScale, openViewer, type Viewer } from "./viewer";

const drawing = (width: number, height: number, inside = "<text>a diagram</text>") =>
  `<svg id="d1" width="100%" style="max-width: ${width}px;" viewBox="0 0 ${width} ${height}">${inside}</svg>`;

describe("sizes", () => {
  it("fits a drawing in the room there is, by whichever side is tighter", () => {
    expect(fitScale({ width: 2000, height: 500 }, { width: 1000, height: 600 })).toBe(0.5);
    expect(fitScale({ width: 400, height: 1200 }, { width: 1000, height: 600 })).toBe(0.5);
    expect(fitScale({ width: 250, height: 100 }, { width: 1000, height: 600 })).toBe(4);
  });

  it("leaves a drawing its own size when there is nothing to measure", () => {
    expect(fitScale({ width: 0, height: 100 }, { width: 1000, height: 600 })).toBe(1);
    expect(fitScale({ width: 100, height: 100 }, { width: 0, height: 0 })).toBe(1);
    expect(fitScale({ width: 100, height: 100 }, { width: -64, height: 500 })).toBe(1);
  });

  it("steps through the usual sizes, and the one that fits", () => {
    const range = { min: 0.25, max: 8 };
    expect(nextScale(1, 1, range, 0.62)).toBe(1.5);
    expect(nextScale(1, -1, range, 0.62)).toBe(0.75);
    // The size that fits is a stop on the way.
    expect(nextScale(0.75, -1, range, 0.62)).toBe(0.62);
    expect(nextScale(0.62, -1, range, 0.62)).toBe(0.5);
    // From a size a pinch left it at, to the nearest stop that way.
    expect(nextScale(1.37, 1, range, 0.62)).toBe(1.5);
    expect(nextScale(1.37, -1, range, 0.62)).toBe(1);
  });

  it("stops at the ends", () => {
    const range = { min: 0.18, max: 8 };
    expect(nextScale(8, 1, range, 0.18)).toBe(8);
    expect(nextScale(0.25, -1, range, 0.18)).toBe(0.18);
    expect(nextScale(0.18, -1, range, 0.18)).toBe(0.18);
    // A stop a hair away is the same size, not a step.
    expect(nextScale(0.999, 1, { min: 0.25, max: 8 }, 0.5)).toBe(1.5);
  });

  it("reads how large a drawing says it is", () => {
    const host = document.createElement("div");
    host.innerHTML = drawing(640, 320);
    expect(naturalSize(host.querySelector("svg")!)).toEqual({ width: 640, height: 320 });
    // The width mermaid gives is the one to go by; the box only has the shape.
    host.innerHTML = `<svg style="max-width: 300px" viewBox="-8 -8 600 200"></svg>`;
    expect(naturalSize(host.querySelector("svg")!)).toEqual({ width: 300, height: 100 });
    host.innerHTML = `<svg viewBox="0,0,120,60"></svg>`;
    expect(naturalSize(host.querySelector("svg")!)).toEqual({ width: 120, height: 60 });
    host.innerHTML = `<svg></svg>`;
    expect(naturalSize(host.querySelector("svg")!)).toEqual({ width: 300, height: 150 });
  });

  it("takes the addresses off links", () => {
    const host = document.createElement("div");
    host.innerHTML = `<svg><a href="https://example.com" xlink:href="https://example.com"><text>x</text></a></svg>`;
    defuse(host);
    const link = host.querySelector("a")!;
    expect(link.getAttribute("href")).toBeNull();
    expect(link.getAttributeNS("http://www.w3.org/1999/xlink", "href")).toBeNull();
    expect(link.textContent).toBe("x");
  });
});

describe("a diagram, closer", () => {
  let viewer: Viewer | undefined;
  afterEach(() => {
    viewer?.close();
    viewer = undefined;
    document.body.innerHTML = "";
    vi.restoreAllMocks();
  });

  /** A window whose viewer has this much room for the drawing and its margin. */
  const room = (width: number, height: number) => {
    vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(width);
    vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(height);
  };
  const root = () => document.querySelector<HTMLElement>(".md-diagram-viewer");
  const stage = () => document.querySelector<HTMLElement>(".md-diagram-viewer-stage")!;
  const size = () => document.querySelector<HTMLElement>(".md-diagram-viewer-size")!;
  const picture = () => document.querySelector<SVGSVGElement>(".md-diagram-viewer .cm-md-mermaid-picture > svg")!;
  const button = (label: string) => document.querySelector<HTMLButtonElement>(`.md-diagram-viewer [aria-label="${label}"]`)!;
  const press = (key: string, init: KeyboardEventInit = {}) => {
    const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...init });
    (document.activeElement ?? document.body).dispatchEvent(event);
    return event;
  };

  it("opens over the window with the drawing in it, and takes the keyboard", () => {
    const field = document.body.appendChild(document.createElement("input"));
    field.focus();
    viewer = openViewer(drawing(640, 320));

    expect(root()?.getAttribute("role")).toBe("dialog");
    expect(picture().textContent).toBe("a diagram");
    expect(document.activeElement).toBe(stage());
    expect(viewer.open).toBe(true);
  });

  it("goes inside what a theme colours, when there is one", () => {
    const app = document.body.appendChild(document.createElement("div"));
    app.id = "app";
    viewer = openViewer(drawing(640, 320));
    expect(root()?.parentElement).toBe(app);
  });

  it("opens with all of a large drawing in view", () => {
    // 1000 by 500 for the drawing, once the margin is off.
    room(1064, 564);
    viewer = openViewer(drawing(2000, 500));
    expect(size().textContent).toBe("50%");
    expect(picture().style.width).toBe("1000px");
    expect(picture().style.height).toBe("250px");
    expect(picture().style.maxWidth).toBe("none");
    // From there the label goes to its own size, and back.
    expect(size().title).toBe("Actual size");
    size().click();
    expect(size().textContent).toBe("100%");
    expect(size().title).toBe("Zoom to fit");
    size().click();
    expect(size().textContent).toBe("50%");
  });

  it("opens a small drawing larger, but no more than twice its size", () => {
    room(1064, 564);
    viewer = openViewer(drawing(200, 100));
    expect(size().textContent).toBe("200%");
    expect(picture().style.width).toBe("400px");
    expect(size().title).toBe("Zoom in");
    size().click();
    expect(size().textContent).toBe("400%");
    size().click();
    expect(size().textContent).toBe("200%");
  });

  it("zooms by its buttons and by the keys, and stops at the ends", () => {
    room(1064, 564);
    viewer = openViewer(drawing(1000, 500));
    expect(size().textContent).toBe("100%");

    button("Zoom in").click();
    expect(size().textContent).toBe("150%");
    press("+");
    expect(size().textContent).toBe("200%");
    press("=", { metaKey: true });
    expect(size().textContent).toBe("300%");
    press("-");
    button("Zoom out").click();
    expect(size().textContent).toBe("150%");
    press("0");
    expect(size().textContent).toBe("100%");

    for (let i = 0; i < 12; i++) press("+");
    expect(size().textContent).toBe("800%");
    expect(button("Zoom in").disabled).toBe(true);
    expect(button("Zoom out").disabled).toBe(false);
    for (let i = 0; i < 12; i++) press("-");
    expect(size().textContent).toBe("25%");
    expect(button("Zoom out").disabled).toBe(true);
    press("1");
    expect(size().textContent).toBe("100%");
  });

  it("can always show all of a drawing, however large", () => {
    room(1064, 564);
    viewer = openViewer(drawing(10000, 500));
    expect(size().textContent).toBe("10%");
    expect(button("Zoom out").disabled).toBe(true);
    press("+");
    expect(size().textContent).toBe("25%");
    press("-");
    expect(size().textContent).toBe("10%");
  });

  it("zooms with a pinch, as WebKit says one and as other engines do", () => {
    room(1064, 564);
    viewer = openViewer(drawing(1000, 500));

    // WebKit: the scale is from where the pinch began.
    const gesture = (type: string, scale: number) => {
      const event = Object.assign(new Event(type, { bubbles: true, cancelable: true }), { scale, clientX: 500, clientY: 300 });
      stage().dispatchEvent(event);
      return event;
    };
    expect(gesture("gesturestart", 1).defaultPrevented).toBe(true);
    gesture("gesturechange", 1.5);
    expect(size().textContent).toBe("150%");
    gesture("gesturechange", 2.5);
    expect(size().textContent).toBe("250%");
    gesture("gestureend", 2.5);
    gesture("gesturestart", 1);
    gesture("gesturechange", 0.5);
    expect(size().textContent).toBe("125%");

    // Elsewhere: a wheel with Control held, a little at a time.
    const wheel = (init: WheelEventInit) => {
      const event = new WheelEvent("wheel", { bubbles: true, cancelable: true, clientX: 500, clientY: 300, ...init });
      stage().dispatchEvent(event);
      return event;
    };
    press("1");
    expect(wheel({ deltaY: -10, ctrlKey: true }).defaultPrevented).toBe(true);
    expect(size().textContent).toBe("111%");
    // A whole notch of a mouse's wheel, with ⌘, is not a leap.
    wheel({ deltaY: 120, metaKey: true });
    expect(size().textContent).toBe("82%");
    // Two fingers scroll, and are left to.
    expect(wheel({ deltaY: 40 }).defaultPrevented).toBe(false);
    expect(size().textContent).toBe("82%");
  });

  it("moves with the arrow keys", () => {
    viewer = openViewer(drawing(1000, 500));
    const moved = (stage().scrollBy = vi.fn());
    const event = press("ArrowRight");
    press("ArrowUp");
    expect(moved.mock.calls).toEqual([
      [80, 0],
      [0, -80],
    ]);
    expect(event.defaultPrevented).toBe(true);
  });

  it("goes closer and back on a double click", () => {
    room(1064, 564);
    viewer = openViewer(drawing(2000, 1000));
    expect(size().textContent).toBe("50%");
    stage().dispatchEvent(new MouseEvent("dblclick", { bubbles: true, clientX: 300, clientY: 200 }));
    expect(size().textContent).toBe("100%");
    stage().dispatchEvent(new MouseEvent("dblclick", { bubbles: true, clientX: 300, clientY: 200 }));
    expect(size().textContent).toBe("50%");
  });

  it("stays fitted when the window changes size, unless it was zoomed", () => {
    room(1064, 564);
    viewer = openViewer(drawing(2000, 500));
    expect(size().textContent).toBe("50%");
    room(864, 564);
    window.dispatchEvent(new Event("resize"));
    expect(size().textContent).toBe("40%");

    press("1");
    room(1064, 564);
    window.dispatchEvent(new Event("resize"));
    expect(size().textContent).toBe("100%");
  });

  it("closes on Escape, which goes no further, and gives the keyboard back", () => {
    const field = document.body.appendChild(document.createElement("input"));
    field.focus();
    const closed = vi.fn();
    const heard = vi.fn();
    window.addEventListener("keydown", heard);
    viewer = openViewer(drawing(640, 320), closed);

    // The window's own Escape leaves a review.
    const event = press("Escape");
    window.removeEventListener("keydown", heard);
    expect(event.defaultPrevented).toBe(true);
    expect(heard).not.toHaveBeenCalled();
    expect(root()).toBeNull();
    expect(closed).toHaveBeenCalledTimes(1);
    expect(viewer.open).toBe(false);
    expect(document.activeElement).toBe(field);
    // Closed is closed.
    viewer.close();
    expect(closed).toHaveBeenCalledTimes(1);
  });

  it("closes on Done", () => {
    viewer = openViewer(drawing(640, 320));
    [...document.querySelectorAll<HTMLButtonElement>(".md-diagram-viewer button")].find((b) => b.textContent === "Done")!.click();
    expect(root()).toBeNull();
  });

  it("leaves other keys to whoever wants them", () => {
    viewer = openViewer(drawing(640, 320));
    const heard = vi.fn();
    window.addEventListener("keydown", heard);
    const event = press("p", { metaKey: true });
    window.removeEventListener("keydown", heard);
    expect(event.defaultPrevented).toBe(false);
    expect(heard).toHaveBeenCalledTimes(1);
  });

  it("keeps Tab among its own controls", () => {
    document.body.appendChild(document.createElement("input"));
    room(1064, 564);
    viewer = openViewer(drawing(1000, 500));
    const stops = () => document.activeElement?.getAttribute("aria-label") ?? document.activeElement?.textContent;
    const seen = [stops()];
    for (let i = 0; i < 5; i++) {
      press("Tab");
      seen.push(stops());
    }
    expect(seen).toEqual([
      "Diagram. Scroll to move, pinch to zoom.",
      "Zoom out",
      "100%. Zoom in",
      "Zoom in",
      "Done",
      "Diagram. Scroll to move, pinch to zoom.",
    ]);
    press("Tab", { shiftKey: true });
    expect(stops()).toBe("Done");
  });

  it("is one at a time", () => {
    const closed = vi.fn();
    const first = openViewer(drawing(640, 320), closed);
    viewer = openViewer(drawing(300, 300, "<text>another</text>"));
    expect(first.open).toBe(false);
    expect(closed).toHaveBeenCalledTimes(1);
    expect(document.querySelectorAll(".md-diagram-viewer").length).toBe(1);
    expect(picture().textContent).toBe("another");
  });

  it("takes another drawing in place of the one shown, at the size it was at", () => {
    room(1064, 564);
    viewer = openViewer(drawing(1000, 500));
    press("+");
    expect(size().textContent).toBe("150%");

    viewer.show(drawing(800, 400, `<a href="https://example.com"><text>redrawn</text></a>`));
    expect(picture().textContent).toBe("redrawn");
    expect(size().textContent).toBe("150%");
    expect(picture().style.width).toBe("1200px");
    expect(picture().querySelector("a")?.getAttribute("href")).toBeNull();

    // All in view before, all in view after, whatever size that takes.
    press("0");
    expect(size().textContent).toBe("125%");
    viewer.show(drawing(2000, 500));
    expect(size().textContent).toBe("50%");
  });
});
