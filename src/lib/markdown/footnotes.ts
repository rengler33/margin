/**
 * Footnotes for the Lezer markdown parser: `[^label]` references and the
 * `[^label]:` that opens a definition. GitHub-flavoured markdown has them;
 * the parser's GFM bundle doesn't.
 */

import type { MarkdownConfig } from "@lezer/markdown";

const OPEN = 91; // [
const CLOSE = 93; // ]
const CARET = 94; // ^
const COLON = 58; // :

export const Footnotes: MarkdownConfig = {
  defineNodes: ["FootnoteReference", "FootnoteDefinitionMark"],
  parseInline: [
    {
      name: "Footnote",
      // Otherwise `[^1]` is read as the start of a link.
      before: "Link",
      parse(cx, next, pos) {
        if (next !== OPEN || cx.char(pos + 1) !== CARET) return -1;
        let end = pos + 2;
        for (; end < cx.end; end++) {
          const ch = cx.char(end);
          if (ch === CLOSE) break;
          // Labels are a single word.
          if (ch === OPEN || ch === 32 || ch === 9 || ch === 10) return -1;
        }
        if (end >= cx.end || end === pos + 2) return -1;
        // At the very start of a block and followed by a colon, this is the
        // definition itself rather than a reference to it.
        const defines = pos === cx.offset && cx.char(end + 1) === COLON;
        return cx.addElement(
          cx.elt(defines ? "FootnoteDefinitionMark" : "FootnoteReference", pos, defines ? end + 2 : end + 1),
        );
      },
    },
  ],
};
