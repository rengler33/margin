/**
 * A table as it is written, and the changes that edit one (spec 013).
 *
 * Every change here is the smallest that does the job: a cell's own text,
 * a line for a row, a cell in each row for a column. Nothing else in the
 * table is touched, so a table edited in Edit keeps the spacing its author
 * gave it wherever the edit didn't have to change it.
 */

/** One row as written. */
export interface RowSource {
  /** Where in the document the row's text starts: after the indentation or
   * quote marks of whatever the table is inside. */
  from: number;
  /** The row's text, to the end of its line. */
  text: string;
  /** What is on its line before it. */
  prefix: string;
}

export interface TableSource {
  header: RowSource;
  /** The row of dashes under the header. */
  delimiter: RowSource;
  rows: RowSource[];
}

/** A cell of a row, as places in the row's text. */
export interface Cell {
  /** Everything between its two pipes, the spaces round its text included. */
  from: number;
  to: number;
  /** Its text, without those spaces. An empty stretch in an empty cell. */
  textFrom: number;
  textTo: number;
}

export interface Row {
  cells: Cell[];
  /** The row starts with a pipe, and ends with one. Neither is needed. */
  leading: boolean;
  trailing: boolean;
}

export interface Change {
  from: number;
  to: number;
  insert: string;
}

export type Align = "left" | "center" | "right" | null;

const blank = (ch: string) => ch === " " || ch === "\t";

/**
 * The cells of a row. A pipe ends a cell unless a backslash escapes it,
 * inside a code span too, as GitHub has it. The pipe a row opens with ends
 * no cell, and nothing but spaces after its last pipe is no cell either.
 */
export function parseRow(text: string): Row {
  const pipes: number[] = [];
  for (let i = 0; i < text.length; i++) {
    if (text[i] === "\\") i++;
    else if (text[i] === "|") pipes.push(i);
  }
  let end = text.length;
  while (end > 0 && blank(text[end - 1])) end--;

  const cells: Cell[] = [];
  const cell = (from: number, to: number) => {
    let textFrom = from;
    let textTo = to;
    while (textFrom < textTo && blank(text[textFrom])) textFrom++;
    while (textTo > textFrom && blank(text[textTo - 1])) textTo--;
    // An empty cell's text is where a letter typed into it would go.
    if (textFrom === textTo) textFrom = textTo = Math.min(from + 1, to);
    cells.push({ from, to, textFrom, textTo });
  };
  const empty = (from: number, to: number) => {
    for (let i = from; i < to; i++) if (!blank(text[i])) return false;
    return true;
  };

  const leading = pipes.length > 0 && empty(0, pipes[0]);
  const trailing = pipes.length > 0 && pipes[pipes.length - 1] === end - 1 && !(leading && pipes.length === 1);
  if (!leading) cell(0, pipes.length ? pipes[0] : end);
  for (let i = 0; i + 1 < pipes.length; i++) cell(pipes[i] + 1, pipes[i + 1]);
  if (pipes.length && !trailing && !empty(pipes[pipes.length - 1] + 1, end)) cell(pipes[pipes.length - 1] + 1, end);
  return { cells, leading, trailing };
}

/** How each column is aligned, from the row of dashes. */
export function alignments(delimiter: string): Align[] {
  return parseRow(delimiter).cells.map(({ textFrom, textTo }) => {
    const left = delimiter[textFrom] === ":";
    const right = textTo > textFrom && delimiter[textTo - 1] === ":";
    return left && right ? "center" : right ? "right" : left ? "left" : null;
  });
}

/** The row at `index`: 0 is the header, and the rest follow it. */
export const rowAt = (table: TableSource, index: number): RowSource | undefined =>
  index === 0 ? table.header : table.rows[index - 1];

/** How many columns the table has, which is how many its header has. */
export const columns = (table: TableSource) => parseRow(table.header.text).cells.length;

/**
 * What a cell may hold of what was typed: one line, and no pipe that isn't
 * escaped, since either would end the cell.
 */
export function cellText(typed: string): string {
  let out = "";
  const line = typed.replace(/\s*\r?\n\s*/g, " ");
  for (let i = 0; i < line.length; i++) {
    if (line[i] === "\\" && i + 1 < line.length) out += line[i] + line[++i];
    else if (line[i] === "|") out += "\\|";
    else out += line[i];
  }
  return out;
}

/**
 * How wide the column is written, if every row writes it the same: the
 * table's pipes line up there, and an edit can keep them lined up. Null if
 * they don't.
 */
export function columnWidth(table: TableSource, column: number): number | null {
  let at: Cell | null = null;
  for (const row of [table.header, table.delimiter, ...table.rows]) {
    const cell = parseRow(row.text).cells[column];
    if (!cell) return null;
    if (at && (cell.from !== at.from || cell.to !== at.to)) return null;
    at = cell;
  }
  return at && at.to - at.from;
}

/** `change` without what it leaves as it was at either end. */
function least(change: Change, was: string): Change {
  const { insert } = change;
  let start = 0;
  while (start < was.length && start < insert.length && was[start] === insert[start]) start++;
  let end = 0;
  while (
    end < was.length - start &&
    end < insert.length - start &&
    was[was.length - 1 - end] === insert[insert.length - 1 - end]
  ) {
    end++;
  }
  return { from: change.from + start, to: change.to - end, insert: insert.slice(start, insert.length - end) };
}

/**
 * Put `text` in a cell. The spaces round it stay as they are. Where the
 * column is `width` wide in every row, they are added to or taken from so
 * that it still is, if the text fits.
 *
 * `at` is where the cell's text then starts in the document.
 */
export function setCell(
  table: TableSource,
  row: number,
  column: number,
  text: string,
  width: number | null = null,
): { changes: Change[]; at: number } | null {
  const source = rowAt(table, row);
  if (!source) return null;
  const { cells, trailing } = parseRow(source.text);
  const cell = cells[column];

  if (!cell) {
    // A row shorter than the header: the cells it leaves out come first.
    let end = source.text.length;
    while (end > 0 && blank(source.text[end - 1])) end--;
    let insert = trailing ? "" : " |";
    for (let i = cells.length; i < column; i++) insert += "  |";
    const at = source.from + end + insert.length + 1;
    if (!text) return { changes: [], at: source.from + end };
    return { changes: [{ from: source.from + end, to: source.from + end, insert: `${insert} ${text} |` }], at };
  }

  const was = source.text.slice(cell.from, cell.to);
  const hadText = cell.textTo > cell.textFrom;
  let lead = hadText ? source.text.slice(cell.from, cell.textFrom) : " ";
  let trail = hadText ? source.text.slice(cell.textTo, cell.to) : " ";
  if (width !== null && width - text.length >= 2) {
    const spare = width - text.length;
    // Numbers set against the right of their column keep their side.
    if (hadText && lead.length > 1 && trail.length <= 1) lead = " ".repeat(spare - trail.length);
    else {
      if (lead.length > spare - 1) lead = " ";
      trail = " ".repeat(spare - lead.length);
    }
  } else if (width !== null) {
    lead = trail = " ";
  }
  // A backslash at the end would escape the pipe that closes the cell.
  if (!trail && /(^|[^\\])(\\\\)*\\$/.test(text)) trail = " ";
  const room = text ? lead + text + trail : width !== null ? " ".repeat(width) : hadText ? lead + trail || " " : was;
  const change = least({ from: source.from + cell.from, to: source.from + cell.to, insert: room }, was);
  return {
    changes: change.from === change.to && !change.insert ? [] : [change],
    at: source.from + cell.from + (text ? lead.length : Math.min(1, room.length)),
  };
}

/** The end of a row's line in the document. */
const lineEnd = (row: RowSource) => row.from + row.text.length;

/**
 * A new, empty row. `at` is where among the rows under the header it goes:
 * 0 is first. It is written like the row of dashes, with spaces for the
 * dashes, so it is as wide as the table where the table's pipes line up.
 */
export function insertRow(table: TableSource, at: number): Change[] {
  const above = at <= 0 ? table.delimiter : table.rows[Math.min(at, table.rows.length) - 1];
  const dashes = table.delimiter.text.trimEnd();
  const { cells, leading, trailing } = parseRow(dashes);
  // Room to type in, where the dashes have none round them.
  const room = (cell: Cell) => " ".repeat(Math.max(2, cell.to - cell.from));
  let text: string;
  if (leading && trailing) {
    text = dashes.replace(/[^|\s]/g, " ");
    for (const cell of [...cells].reverse()) text = text.slice(0, cell.from) + room(cell) + text.slice(cell.to);
  } else {
    // A row of nothing but spaces needs its outer pipes to have any cells.
    text = `|${cells.map(room).join("|")}|`;
  }
  return [{ from: lineEnd(above), to: lineEnd(above), insert: `\n${above.prefix}${text}` }];
}

/** Take out a row under the header: `at` counts from 0, as in `insertRow`. */
export function deleteRow(table: TableSource, at: number): Change[] {
  const row = table.rows[at];
  if (!row) return [];
  const above = at === 0 ? table.delimiter : table.rows[at - 1];
  return [{ from: lineEnd(above), to: lineEnd(row), insert: "" }];
}

/** A new, empty column before column `at`, or after the last. */
export function insertColumn(table: TableSource, at: number): Change[] {
  const count = columns(table);
  at = Math.max(0, Math.min(at, count));
  // As its neighbour's dashes are written: `---` or ` --- `.
  const near = parseRow(table.delimiter.text).cells[Math.min(at, count - 1)];
  const spaced = !!near && near.textFrom > near.from;
  const dashes = spaced ? " --- " : "---";
  const changes: Change[] = [];
  for (const source of [table.header, table.delimiter, ...table.rows]) {
    const { cells, leading, trailing } = parseRow(source.text);
    // A row that stops short of here has no cell to put one beside.
    if (at > cells.length) continue;
    const room = source === table.delimiter ? dashes : " ".repeat(dashes.length);
    if (at < cells.length) {
      const pos = source.from + cells[at].from;
      changes.push({ from: pos, to: pos, insert: at === 0 && !leading ? `|${room}|` : `${room}|` });
    } else {
      let end = source.text.length;
      while (end > 0 && blank(source.text[end - 1])) end--;
      changes.push({ from: source.from + end, to: source.from + end, insert: trailing ? `${room}|` : ` |${room}|` });
    }
  }
  return changes;
}

/** Take out column `at`. Not the last one a table has. */
export function deleteColumn(table: TableSource, at: number): Change[] {
  if (columns(table) < 2) return [];
  const changes: Change[] = [];
  for (const source of [table.header, table.delimiter, ...table.rows]) {
    const { cells, trailing } = parseRow(source.text);
    const cell = cells[at];
    if (!cell) continue;
    const last = at === cells.length - 1;
    if (!last || trailing) {
      // The cell, and the pipe that closes it.
      changes.push({ from: source.from + cell.from, to: source.from + cell.to + 1, insert: "" });
    } else {
      // The last cell of a row with no closing pipe: the pipe before it.
      let from = Math.max(0, cell.from - 1);
      while (from > 0 && blank(source.text[from - 1])) from--;
      // A row that was one cell and no pipe is still a row without it.
      changes.push({ from: source.from + from, to: source.from + cell.to, insert: from === 0 ? "|" : "" });
    }
  }
  return changes;
}

/** Align a column, by the colons in its dashes. As wide as it was. */
export function setAlign(table: TableSource, column: number, align: Align): Change[] {
  const { delimiter } = table;
  const cell = parseRow(delimiter.text).cells[column];
  if (!cell) return [];
  const was = delimiter.text.slice(cell.textFrom, cell.textTo);
  const colons = align === "center" ? 2 : align ? 1 : 0;
  const dashes = "-".repeat(Math.max(was.length - colons, 1));
  const text = align === "center" ? `:${dashes}:` : align === "left" ? `:${dashes}` : align === "right" ? `${dashes}:` : dashes;
  if (text === was) return [];
  return [{ from: delimiter.from + cell.textFrom, to: delimiter.from + cell.textTo, insert: text }];
}
