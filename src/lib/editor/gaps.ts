/**
 * A workaround for WebKit, as WKWebView ships it on macOS: when CodeMirror
 * resizes one of the spacers that stand in for text it hasn't drawn, setting
 * its inline height, the page can go on laying the spacer out at its old
 * height, sometimes for good. Everything below it then sits hundreds of
 * pixels from where CodeMirror's height map puts it, so scrolling to a line
 * misses and each correction overshoots the other way. Nothing short of
 * rebuilding the spacer's box (`display: none` and back) fixes it; setting
 * the style again doesn't, nor does changing an attribute or a class.
 *
 * So after each update that can change the spacers, any whose laid-out
 * height disagrees with its own style is rebuilt. Where the browser lays
 * them out properly, this only reads. CodeMirror ignores changes inside a
 * widget's DOM, which is what a spacer is.
 */

import { EditorView, ViewPlugin, type ViewUpdate } from "@codemirror/view";

function stale(view: EditorView): HTMLElement[] {
  const out: HTMLElement[] = [];
  for (const child of view.contentDOM.children) {
    if (!(child instanceof HTMLElement) || !child.classList.contains("cm-gap")) continue;
    const height = parseFloat(child.style.height);
    if (Number.isFinite(height) && Math.abs(child.getBoundingClientRect().height - height) > 1) out.push(child);
  }
  return out;
}

function rebuild(gaps: HTMLElement[]) {
  for (const gap of gaps) gap.style.display = "none";
  // The box has to go away before it can come back.
  void gaps[0]?.offsetHeight;
  for (const gap of gaps) gap.style.display = "";
}

export const gapLayout = ViewPlugin.fromClass(
  class {
    constructor(view: EditorView) {
      this.check(view);
    }

    update(update: ViewUpdate) {
      if (update.viewportChanged || update.heightChanged || update.geometryChanged || update.docChanged) {
        this.check(update.view);
      }
    }

    check(view: EditorView) {
      view.requestMeasure({
        key: this,
        read: stale,
        write: (gaps) => {
          if (gaps.length) rebuild(gaps);
        },
      });
    }
  },
);
