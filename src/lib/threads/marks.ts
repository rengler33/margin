/** Highlights in the editor for the text each thread is attached to. */

import { Facet, StateEffect, StateField, type EditorState } from "@codemirror/state";
import { Decoration, EditorView, type DecorationSet } from "@codemirror/view";

import { tableMarks } from "../editor/preview";
import type { ThreadKind } from "../types";

export interface ThreadMark {
  id: number;
  from: number;
  to: number;
  kind: ThreadKind;
}

/** Replace the highlighted threads. */
export const setThreadMarks = StateEffect.define<{ marks: ThreadMark[]; active: number | null }>();

/** Called when the reader clicks a highlight. */
export const threadClick = Facet.define<(id: number) => void>();

const field = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(value, tr) {
    // Highlights travel with the text as it is edited around them.
    value = value.map(tr.changes);
    for (const effect of tr.effects) {
      if (!effect.is(setThreadMarks)) continue;
      const length = tr.state.doc.length;
      value = Decoration.set(
        effect.value.marks
          .filter((m) => m.to > m.from && m.to <= length)
          .map((m) =>
            Decoration.mark({
              class: `cm-thread cm-thread-${m.kind}${m.id === effect.value.active ? " cm-thread-active" : ""}`,
              attributes: { "data-thread": String(m.id) },
              thread: m.id,
            }).range(m.from, m.to),
          ),
        true,
      );
    }
    return value;
  },
  // A rendered table stands in place of its lines, and draws the highlights
  // on its own text.
  provide: (f) => [EditorView.decorations.from(f), tableMarks.from(f)],
});

/** Where each thread's highlight is right now. */
export function threadRanges(state: EditorState): Map<number, { from: number; to: number }> {
  const out = new Map<number, { from: number; to: number }>();
  const cursor = state.field(field).iter();
  for (; cursor.value; cursor.next()) {
    const id = cursor.value.spec.thread as number;
    const known = out.get(id);
    // A highlight split by an edit still belongs to one thread.
    out.set(id, known ? { from: Math.min(known.from, cursor.from), to: Math.max(known.to, cursor.to) } : { from: cursor.from, to: cursor.to });
  }
  return out;
}

export const threadMarks = [
  field,
  EditorView.domEventHandlers({
    click(event, view) {
      const el = (event.target as HTMLElement | null)?.closest<HTMLElement>("[data-thread]");
      if (!el) return false;
      // A drag that ends on a highlight is a selection, not a click.
      if (!getSelection()?.isCollapsed) return false;
      const id = Number(el.dataset.thread);
      for (const handler of view.state.facet(threadClick)) handler(id);
      return false;
    },
  }),
];
