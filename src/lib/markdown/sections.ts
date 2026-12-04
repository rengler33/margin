/** Which part of a document a line belongs to, for saying where a change or
 * a comment is. The engine does the same for diffs (`diff.rs`, `sections`). */

/** What a line inside the frontmatter block is said to be in. */
export const FRONTMATTER = "frontmatter";

/**
 * The heading line `index` (zero-based) sits under, if any. `frontmatter` is
 * how many lines the document's frontmatter takes up: its lines are YAML, so
 * a `# comment` there is not a heading.
 */
export function sectionAt(
  line: (index: number) => string,
  index: number,
  frontmatter: number,
): string | null {
  if (index < frontmatter) return FRONTMATTER;
  for (let i = index; i >= frontmatter; i--) {
    const heading = /^#{1,6}\s+(.*?)\s*#*$/.exec(line(i));
    if (heading) return heading[1];
  }
  return null;
}
