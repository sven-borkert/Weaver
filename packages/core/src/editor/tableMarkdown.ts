import type { JSONContent } from "@tiptap/core";
import { MAX_MARKDOWN_CHARS } from "../documents/limits";

const RULE_ENDS = new Map([
  ["left", [":", ""]],
  ["center", [":", ":"]],
  ["right", ["", ":"]],
]);

/** Even an empty cell takes three characters, so no document has room for more of them. */
const MAX_TABLE_CELLS = Math.floor(MAX_MARKDOWN_CHARS / 3);

const arrayOf = (value: unknown): unknown[] =>
  Array.isArray(value) ? value : [];

const widest = (rows: readonly { length: number }[]): number =>
  rows.reduce((most, { length }) => Math.max(most, length), 0);

/** Whether the rows of a table, each filled up to the longest, are more than a document can hold. */
export function isTableTooLarge(table: { content?: unknown }): boolean {
  const rows = arrayOf(table.content) as Array<{ content?: unknown } | null>;
  const columns = widest(rows.map((row) => arrayOf(row?.content)));
  return columns * rows.length > MAX_TABLE_CELLS;
}

/** A line break becomes a tag, and a run of white space one space; no-break spaces stay. */
function cellText(
  { content = [] }: JSONContent,
  write: (node: JSONContent) => string,
): string {
  return content
    .map(write)
    .join("\n")
    .replace(/[ \t]+/g, " ")
    .replace(/ ?\r?\n ?/g, "<br>")
    .replace(/[^\S\u00a0\u2007\u202f]+/g, " ")
    .trim();
}

/** A table whose columns line up, unless that alone would make the document too long. */
export function tableMarkdown(
  { content = [] }: JSONContent,
  write: (node: JSONContent) => string,
): string {
  const rows = content.map((row) =>
    (row.content ?? []).map((cell) => cellText(cell, write)),
  );
  const columns = widest(rows);
  if (columns === 0) return "";
  const widths = Array.from({ length: columns }, () => 3);
  const ends = Array.from({ length: columns }, () => ["", ""]);
  rows.forEach((row, line) =>
    row.forEach((text, at) => {
      widths[at] = Math.max(widths[at]!, text.length);
      const align = content[line]!.content![at]!.attrs?.align as string;
      if (ends[at]!.join("") === "")
        ends[at] = RULE_ENDS.get(align) ?? ["", ""];
    }),
  );
  const hasHead = !!content[0]!.content?.some(
    ({ type }) => type === "tableHeader",
  );
  const body = hasHead ? rows.slice(1) : rows;
  const lineLength = widths.reduce((sum, width) => sum + width + 3, 2);
  const isLinedUp = lineLength * (body.length + 2) <= MAX_MARKDOWN_CHARS;
  const line = (cells: string[]) => `| ${cells.join(" | ")} |\n`;
  const padded = (row: string[]) =>
    line(
      widths.map((width, at) => (row[at] ?? "").padEnd(isLinedUp ? width : 0)),
    );
  const rule = widths.map(
    (width, at) =>
      `${ends[at]![0]}${"-".repeat(isLinedUp ? width : 3)}${ends[at]![1]}`,
  );
  return `\n${padded(hasHead ? rows[0]! : [])}${line(rule)}${body.map(padded).join("")}`;
}
