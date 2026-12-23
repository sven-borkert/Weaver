import { diffLines } from "diff";
import { cutWhole } from "../documents/textEnds";
import { diffTables } from "../tables/diff";
import type { TableColumn, TableData, TableRow } from "../tables/types";
import { boundedJson } from "./events";

export type PreviewTextLine = { type: "add" | "del" | "same"; text: string };
/** Lines left out here: an unchanged stretch, or all later changed lines that did not fit. */
export type PreviewGap = {
  type: "skip";
  skipped: PreviewTextLine["type"];
  count: number;
  /** The section that the next change is in. */
  heading?: string;
};
export type PreviewLine = PreviewTextLine | PreviewGap;

/** Fits a complete rewrite of all but the largest documents. */
export const MAX_PREVIEW_CHARS = 500_000;
// Limits a preview to 10,000 lines, because the card renders each of them.
const MIN_LINE_CHARS = 50;
const CONTEXT_LINES = 3;
// The time to compare grows with the square of the changed lines.
const MAX_COMPARED_CHANGES = 4_000;
const SPARE_CHARS = 500;
const MAX_ROW_NAME_CHARS = 40;
const MAX_HEADING_CHARS = 100;
const MARKDOWN_HEADING = /^#{1,6} /;

function textLines(text: string): string[] {
  const lines = text.split("\n");
  if (lines.at(-1) === "") lines.pop();
  return lines;
}

const typed =
  (type: PreviewTextLine["type"]) =>
  (text: string): PreviewTextLine => ({ type, text });

/** Everything between the common start and the common end counts as replaced. */
function replacedMiddle(from: string[], to: string[]): PreviewTextLine[] {
  const shorter = Math.min(from.length, to.length);
  let start = 0;
  while (start < shorter && from[start] === to[start]) start++;
  let end = 0;
  while (end < shorter - start && from.at(-1 - end) === to.at(-1 - end)) end++;
  return [
    ...to.slice(0, start).map(typed("same")),
    ...from.slice(start, from.length - end).map(typed("del")),
    ...to.slice(start, to.length - end).map(typed("add")),
    ...to.slice(to.length - end).map(typed("same")),
  ];
}

function compareLines(from: string, to: string): PreviewTextLine[] {
  const parts = diffLines(from, to, {
    ignoreNewlineAtEof: true,
    maxEditLength: MAX_COMPARED_CHANGES,
  });
  if (!parts) return replacedMiddle(textLines(from), textLines(to));
  return parts.flatMap((part) =>
    textLines(part.value).map(
      typed(part.added ? "add" : part.removed ? "del" : "same"),
    ),
  );
}

const shorten = (text: string, max: number) =>
  text.length > max ? `${cutWhole(text, max - 1)}…` : text;

function skipUnchanged(
  lines: PreviewTextLine[],
  headingPattern: RegExp,
): PreviewLine[] {
  const result: PreviewLine[] = [];
  let index = 0;
  while (index < lines.length) {
    let end = index;
    while (end < lines.length && lines[end]!.type === "same") end++;
    const before = index === 0 ? 0 : CONTEXT_LINES;
    const after = end === lines.length ? 0 : CONTEXT_LINES;
    const count = end - index - before - after;
    if (count > 1) {
      const headings = lines
        .slice(index, after > 0 ? end - after : index)
        .filter((line) => headingPattern.test(line.text));
      const heading = headings.at(-1)?.text;
      result.push(
        ...lines.slice(index, index + before),
        {
          type: "skip",
          skipped: "same",
          count,
          ...(heading && { heading: shorten(heading, MAX_HEADING_CHARS) }),
        },
        ...lines.slice(end - after, end),
      );
    } else result.push(...lines.slice(index, end));
    index = end;
    while (index < lines.length && lines[index]!.type !== "same")
      result.push(lines[index++]!);
  }
  return result;
}

/** Keeps the start of what does not fit. Added lines go first, because they get written. */
function fitLines(lines: PreviewLine[]): {
  lines: PreviewLine[];
  truncated: boolean;
} {
  const sizes = lines.map((line) =>
    Math.max(MIN_LINE_CHARS, JSON.stringify(line).length + 1),
  );
  const space = MAX_PREVIEW_CHARS - SPARE_CHARS;
  const added = lines.reduce(
    (sum, line, index) => (line.type === "add" ? sum + sizes[index]! : sum),
    0,
  );
  const left = { added: Math.min(added, space), other: space - added };
  const gaps: Partial<Record<PreviewTextLine["type"], PreviewGap>> = {};
  const shown: PreviewLine[] = [];
  lines.forEach((line, index) => {
    const share = line.type === "add" ? "added" : "other";
    if (sizes[index]! <= left[share]) {
      left[share] -= sizes[index]!;
      shown.push(line);
      return;
    }
    left[share] = 0;
    const [skipped, count] =
      line.type === "skip" ? [line.skipped, line.count] : [line.type, 1];
    const gap = (gaps[skipped] ??= { type: "skip", skipped, count: 0 });
    if (gap.count === 0) shown.push(gap);
    gap.count += count;
  });
  return { lines: shown, truncated: Boolean(gaps.add ?? gaps.del) };
}

/** What a change does to a text. `header` names what changes besides the text. */
export function documentPreview(
  from: string,
  to: string,
  header: PreviewTextLine[] = [],
  headingPattern = MARKDOWN_HEADING,
): unknown {
  const changes = skipUnchanged(compareLines(from, to), headingPattern);
  return boundedJson(
    { kind: "document", ...fitLines([...header, ...changes]) },
    MAX_PREVIEW_CHARS,
  );
}

const sizeOf = (value: unknown) => JSON.stringify(value).length + 1;

/** How many items of each list fit. A list is cut only if it needs more than its share. */
function fitLists(sizes: number[][], space: number): number[] {
  const totals = sizes.map((list) => list.reduce((sum, size) => sum + size, 0));
  const fitting = sizes.map(() => 0);
  const bySize = totals
    .map((_, list) => list)
    .sort((a, b) => totals[a]! - totals[b]!);
  bySize.forEach((list, position) => {
    let share = space / (bySize.length - position);
    for (const size of sizes[list]!) {
      if (size > share) break;
      share -= size;
      space -= size;
      fitting[list]!++;
    }
  });
  return fitting;
}

export function newTablePreview(
  { title, columns, rows }: TableData,
  folderPath: string[],
): unknown {
  const frame = {
    kind: "table",
    title,
    folder: folderPath.join("/"),
    columns,
    rowCount: rows.length,
  };
  const [shown] = fitLists(
    [rows.map(sizeOf)],
    MAX_PREVIEW_CHARS - SPARE_CHARS - sizeOf(frame),
  );
  return boundedJson(
    {
      ...frame,
      sampleRows: rows.slice(0, shown),
      truncated: shown! < rows.length,
    },
    MAX_PREVIEW_CHARS,
  );
}

/** Where a reader finds the row: its number and its first value. */
function rowName(row: TableRow, index: number, columns: TableColumn[]): string {
  const number = String(index + 1);
  for (const { id, type } of columns) {
    const value = row.cells[id];
    if (type === "select" || type === "document") continue;
    if (typeof value !== "string" && typeof value !== "number") continue;
    const name = String(value).trim().split("\n")[0]!;
    if (name) return `${number} · ${shorten(name, MAX_ROW_NAME_CHARS)}`;
  }
  return number;
}

export function tableChangePreview(from: TableData, to: TableData): unknown {
  const diff = diffTables(from, to);
  const removedColumns = new Set<string>();
  const redefinedColumns = new Set<string>();
  for (const change of diff.columnChanges) {
    if (change.kind === "removed") removedColumns.add(change.column.id);
    if (change.kind === "retyped" || change.kind === "options")
      redefinedColumns.add(change.columnId);
  }
  const names = new Map(
    from.rows.map((row, index) => [row.id, rowName(row, index, from.columns)]),
  );
  const isEdit = (cell: { columnId: string }) =>
    !removedColumns.has(cell.columnId);
  const changedCells = [
    ...diff.changedCells.filter(isEdit),
    ...diff.changedCells.filter((cell) => !isEdit(cell)),
  ].map((cell) => ({ ...cell, row: names.get(cell.rowId)! }));
  const addedIds = new Set(diff.addedRows);
  const removedIds = new Set(diff.removedRows);
  const addedRows = to.rows.filter((row) => addedIds.has(row.id));
  const removedRows = from.rows.filter((row) => removedIds.has(row.id));
  const frame = {
    kind: "table",
    columns: to.columns,
    previousColumns: from.columns.filter((column) =>
      redefinedColumns.has(column.id),
    ),
  };
  const outline = { ...diff, addedRows: [], removedRows: [], changedCells: [] };
  // Each row also takes the space of its ID in `diff`.
  const rowSize = (row: TableRow) => sizeOf(row) + sizeOf(row.id);
  const [added, removed, changed] = fitLists(
    [
      addedRows.map(rowSize),
      removedRows.map(rowSize),
      changedCells.map(sizeOf),
    ],
    MAX_PREVIEW_CHARS - SPARE_CHARS - sizeOf(frame) - sizeOf(outline),
  ) as [number, number, number];
  const hidden = {
    addedRows: addedRows.length - added,
    removedRows: removedRows.length - removed,
    changedCells: changedCells.length - changed,
  };
  return boundedJson(
    {
      ...frame,
      diff: {
        ...diff,
        addedRows: diff.addedRows.slice(0, added),
        removedRows: diff.removedRows.slice(0, removed),
        changedCells: changedCells.slice(0, changed),
      },
      addedRows: addedRows.slice(0, added),
      removedRows: removedRows.slice(0, removed),
      hidden,
      truncated: Object.values(hidden).some((count) => count > 0),
    },
    MAX_PREVIEW_CHARS,
  );
}
