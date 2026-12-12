/**
 * Render a run of inline markdown (emphasis, code, links…) to DOM nodes.
 *
 * Used wherever a small piece of markdown is shown outside the editor buffer:
 * table cells today, thread quotes and history summaries later. Block syntax
 * is not interpreted. Everything is built with DOM APIs, never innerHTML, so
 * document content can't inject markup.
 */

import { GFM, parser as baseParser } from "@lezer/markdown";
import type { SyntaxNode } from "@lezer/common";

// With every block construct removed, any text parses as a single paragraph:
// "# not a heading" inside a table cell stays text.
const parser = baseParser.configure([
  GFM,
  {
    remove: [
      "LinkReference",
      "IndentedCode",
      "FencedCode",
      "Blockquote",
      "HorizontalRule",
      "BulletList",
      "OrderedList",
      "ATXHeading",
      "HTMLBlock",
      "SetextHeading",
      "Table",
      "TaskList",
    ],
  },
]);

/** Only links a reader could reasonably expect to follow. */
export function safeHref(url: string): string | null {
  const trimmed = url.trim();
  if (/^(https?:|mailto:)/i.test(trimmed)) return trimmed;
  // Relative paths and anchors are resolved by the app, not the webview.
  if (!/^[a-z][a-z0-9+.-]*:/i.test(trimmed)) return trimmed;
  return null;
}

/** Makes the node for a run of `text` that is shown as written: the run, and
 * where in `text` it starts. */
export type Leaf = (run: string, at: number) => Node;

/**
 * `leaf` makes each run of text, for a caller that has to know which part of
 * the source every piece of what is shown came from. Left out, a run is a
 * text node.
 */
export function renderInline(text: string, doc: Document = document, leaf?: Leaf): DocumentFragment {
  const out = doc.createDocumentFragment();
  const make: Leaf = leaf ?? ((run) => doc.createTextNode(run));
  const paragraph = parser.parse(text).topNode.firstChild;
  if (paragraph) render(children(paragraph), paragraph.from, paragraph.to, text, out, doc, make);
  else out.appendChild(make(text, 0));
  return out;
}

function children(node: SyntaxNode): SyntaxNode[] {
  const out: SyntaxNode[] = [];
  for (let child = node.firstChild; child; child = child.nextSibling) out.push(child);
  return out;
}

function render(
  nodes: readonly SyntaxNode[],
  from: number,
  to: number,
  text: string,
  parent: Node,
  doc: Document,
  leaf: Leaf,
) {
  let pos = from;
  const plain = (end: number) => {
    if (end > pos) parent.appendChild(leaf(text.slice(pos, end), pos));
    pos = Math.max(pos, end);
  };

  for (const node of nodes) {
    if (node.from < pos) continue;
    const kids = children(node);
    const marks = kids.filter((c) => c.name.endsWith("Mark"));
    // The text between a construct's opening and closing marks.
    const innerFrom = marks.length ? marks[0].to : node.from;
    const innerTo = marks.length > 1 ? marks[marks.length - 1].from : node.to;
    const within = (a: number, b: number) => kids.filter((c) => c.from >= a && c.to <= b);

    const wrap = (tag: string, a = innerFrom, b = innerTo) => {
      plain(node.from);
      const el = doc.createElement(tag);
      render(within(a, b), a, b, text, el, doc, leaf);
      parent.appendChild(el);
      pos = node.to;
      return el;
    };

    switch (node.name) {
      case "Emphasis":
        wrap("em");
        break;
      case "StrongEmphasis":
        wrap("strong");
        break;
      case "Strikethrough":
        wrap("del");
        break;
      case "InlineCode": {
        plain(node.from);
        const code = doc.createElement("code");
        const inner = text.slice(innerFrom, innerTo);
        const shown = inner.trim();
        if (shown) code.appendChild(leaf(shown, innerFrom + inner.indexOf(shown)));
        parent.appendChild(code);
        pos = node.to;
        break;
      }
      case "Link": {
        // [text](url) — the text ends at the first closing bracket.
        const close = marks.find((m) => text[m.from] === "]");
        const url = kids.find((c) => c.name === "URL");
        const a = wrap("a", innerFrom, close ? close.from : innerTo);
        const href = url && safeHref(text.slice(url.from, url.to));
        if (href) a.dataset.href = href;
        break;
      }
      case "Autolink":
      case "URL": {
        plain(node.from);
        const url = node.name === "URL" ? node : kids.find((c) => c.name === "URL");
        const value = url ? text.slice(url.from, url.to) : text.slice(node.from, node.to);
        const a = doc.createElement("a");
        a.appendChild(leaf(value, url ? url.from : node.from));
        const href = safeHref(value);
        if (href) a.dataset.href = href;
        parent.appendChild(a);
        pos = node.to;
        break;
      }
      case "Escape":
        plain(node.from);
        parent.appendChild(leaf(text.slice(node.from + 1, node.to), node.from + 1));
        pos = node.to;
        break;
      case "HardBreak":
        plain(node.from);
        parent.appendChild(doc.createElement("br"));
        pos = node.to;
        break;
      default:
        // Images, raw HTML and anything unrecognised stay as source text.
        break;
    }
  }
  plain(to);
}
