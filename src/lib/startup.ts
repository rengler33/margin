/** Marks the stages of startup, so `MARGIN_TRACE=1` can say where the time
 * went. The marks cost nothing when nobody asks for them. */

import { backend } from "./ipc";

const PREFIX = "margin:";
let reported = false;

export function mark(stage: string) {
  if (!reported) performance.mark(PREFIX + stage);
}

/** The first document is on screen: startup is over. */
export function finished() {
  if (reported) return;
  mark("document shown");
  reported = true;
  const report = backend.reportStartup;
  if (!report) return;
  // When the main thread next comes free, and when the next frame is drawn:
  // a gap between them is time spent laying out and painting.
  setTimeout(() => performance.mark(`${PREFIX}main thread idle`));
  requestAnimationFrame(() => performance.mark(`${PREFIX}first frame`));
  // Two frames on, the first paint has been recorded as well.
  requestAnimationFrame(() =>
    requestAnimationFrame(() => {
      const origin = performance.timeOrigin;
      const navigation = performance.getEntriesByType("navigation")[0] as
        | PerformanceNavigationTiming
        | undefined;
      const marks: Array<[string, number]> = [["page requested", origin]];
      if (navigation) marks.push(["scripts ran", origin + navigation.domContentLoadedEventEnd]);
      for (const entry of performance.getEntriesByType("mark")) {
        if (entry.name.startsWith(PREFIX)) marks.push([entry.name.slice(PREFIX.length), origin + entry.startTime]);
      }
      for (const entry of performance.getEntriesByType("paint")) {
        marks.push([entry.name.replaceAll("-", " "), origin + entry.startTime]);
      }
      report(marks.sort((a, b) => a[1] - b[1]));
    }),
  );
}
