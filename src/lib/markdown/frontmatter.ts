/**
 * YAML frontmatter: the `---` … `---` block many markdown files open with
 * (agent skills, static sites, notes apps). It is part of the file like any
 * other line, and is saved, diffed and attributed the same way; it is only
 * read differently. Left to the markdown parser it comes out as a rule
 * followed by a heading, since text over a line of dashes is one.
 *
 * `crates/margin-core/src/diff.rs` (`frontmatter_lines`) applies the same
 * rule; change them together.
 */

import { Language, LanguageSupport } from "@codemirror/language";
import { yamlFrontmatter } from "@codemirror/lang-yaml";
import { Parser, type Input, type NodeType, type PartialParse, type TreeFragment } from "@lezer/common";

/** The frontmatter grammar's parser: what marks a tree as one of its own. */
type FramedParser = Parser & { readonly topNode: NodeType };

/** Longer than this and it isn't frontmatter, whatever it opens with. */
const LIMIT = 64 * 1024;

/**
 * How many lines of `text` are frontmatter, fences included; 0 if it has
 * none. `text` may be just the head of a longer document.
 *
 * It counts when the very first line is `---`, a later line is `---` too,
 * and the line after the opening one isn't blank. A document that merely
 * starts with a horizontal rule is not swallowed: either nothing closes the
 * block, or prose follows the rule after a blank line.
 */
export function frontmatterLines(text: string): number {
  if (!text.startsWith("---")) return 0;
  const lines = text.slice(0, LIMIT).split("\n");
  const line = (i: number) => (lines[i].endsWith("\r") ? lines[i].slice(0, -1) : lines[i]);
  if (line(0) !== "---" || lines.length < 2) return 0;
  if (line(1) !== "---" && line(1).trim() === "") return 0;
  // The last piece may be a line cut short by the limit; a fence there
  // could be the start of something longer.
  const complete = text.length > LIMIT ? lines.length - 1 : lines.length;
  for (let i = 1; i < complete; i++) if (line(i) === "---") return i + 1;
  return 0;
}

/**
 * Parses with one parser or another depending on whether the document has
 * frontmatter. The frontmatter grammar on its own would treat a leading
 * `---` as opening a block even when nothing closes it.
 */
class FrontmatterSwitch extends Parser {
  constructor(
    private readonly plain: Parser,
    private readonly withFrontmatter: FramedParser,
  ) {
    super();
  }

  createParse(
    input: Input,
    fragments: readonly TreeFragment[],
    ranges: readonly { from: number; to: number }[],
  ): PartialParse {
    const has = frontmatterLines(input.read(0, Math.min(input.length, LIMIT + 1))) > 0;
    // A tree from the other parser has nothing this one can reuse.
    const top = this.withFrontmatter.topNode;
    const reusable = fragments.filter((f) => (f.tree.type === top) === has);
    return (has ? this.withFrontmatter : this.plain).createParse(input, reusable, ranges);
  }
}

/** `content` (markdown, with its keymap and the rest), plus frontmatter. */
export function withFrontmatter(content: LanguageSupport): LanguageSupport {
  const framed = yamlFrontmatter({ content });
  const parser = new FrontmatterSwitch(content.language.parser, framed.language.parser as FramedParser);
  return new LanguageSupport(
    new Language(content.language.data, parser, [], content.language.name),
    content.support,
  );
}
