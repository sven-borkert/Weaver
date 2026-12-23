import type { MergeConflict } from "@weaver/core/tables/merge";
import type { CellChange, TableDiff } from "@weaver/core/tables/diff";
import type {
  CellValue,
  TableColumn,
  TableRow,
} from "@weaver/core/tables/types";
import { CANONICAL_UUID_RE } from "@weaver/core/tables/validation";

import { formatDateTimeCell } from "./datetime";

export type ConflictSection = {
  kind: "title" | "columns" | "rows" | "cells";
  heading: string;
  items: string[];
};

export type TableDiffSection = {
  kind: "title" | "columns" | "rows" | "cells";
  heading: string;
  items: string[];
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isMergeConflict(value: unknown): value is MergeConflict {
  if (!isRecord(value)) return false;

  switch (value.kind) {
    case "title":
      return true;
    case "column":
      return (
        typeof value.columnId === "string" &&
        CANONICAL_UUID_RE.test(value.columnId)
      );
    case "row":
      return (
        typeof value.rowId === "string" && CANONICAL_UUID_RE.test(value.rowId)
      );
    case "cell":
      return (
        typeof value.rowId === "string" &&
        CANONICAL_UUID_RE.test(value.rowId) &&
        typeof value.columnId === "string" &&
        CANONICAL_UUID_RE.test(value.columnId)
      );
    default:
      return false;
  }
}

export function parseTableConflicts(value: unknown): MergeConflict[] | null {
  return Array.isArray(value) &&
    value.length > 0 &&
    value.every(isMergeConflict)
    ? value
    : null;
}

function shortId(id: string): string {
  return id.slice(0, 7);
}

const DIFF_TEXT_MAX_CHARS = 120;

/** Truncates a possibly-long diff cell to its first line, then a char cap. */
function truncateDiffText(
  value: string,
  maxChars = DIFF_TEXT_MAX_CHARS,
): string {
  const firstLine = value.split("\n")[0] ?? "";
  const truncatedToLine = firstLine.length < value.length;
  const capped =
    firstLine.length > maxChars ? firstLine.slice(0, maxChars) : firstLine;
  const truncated = truncatedToLine || capped.length < firstLine.length;
  return truncated ? `${capped}…` : capped;
}

function columnLabel(
  columnId: string,
  columns: readonly TableColumn[],
): string {
  return (
    columns.find((column) => column.id === columnId)?.name ??
    `Column ${shortId(columnId)}`
  );
}

function rowLabel(rowId: string, rows: readonly TableRow[]): string {
  const index = rows.findIndex((row) => row.id === rowId);
  return index === -1 ? `Row ${shortId(rowId)}` : `Row ${index + 1}`;
}

function assertNever(value: never): never {
  throw new Error(`Unhandled table conflict: ${JSON.stringify(value)}`);
}

export function presentTableConflicts(
  conflicts: readonly MergeConflict[],
  columns: readonly TableColumn[],
  rows: readonly TableRow[],
): ConflictSection[] {
  const sections: Record<ConflictSection["kind"], string[]> = {
    title: [],
    columns: [],
    rows: [],
    cells: [],
  };

  for (const conflict of conflicts) {
    switch (conflict.kind) {
      case "title":
        sections.title.push("Title changed in both versions");
        break;
      case "column":
        sections.columns.push(
          `${columnLabel(conflict.columnId, columns)} changed in both versions`,
        );
        break;
      case "row":
        sections.rows.push(
          `${rowLabel(conflict.rowId, rows)} changed in both versions`,
        );
        break;
      case "cell":
        sections.cells.push(
          `${rowLabel(conflict.rowId, rows)} · ${columnLabel(conflict.columnId, columns)}`,
        );
        break;
      default:
        assertNever(conflict);
    }
  }

  const presented: ConflictSection[] = [
    { kind: "title", heading: "Title", items: sections.title },
    { kind: "columns", heading: "Columns", items: sections.columns },
    { kind: "rows", heading: "Rows", items: sections.rows },
    { kind: "cells", heading: "Cells", items: sections.cells },
  ];
  return presented.filter((section) => section.items.length > 0);
}

type ColumnFormat = Pick<TableColumn, "type" | "options">;

/** The type of a column with its options. */
export function columnTypeText({ type, options }: ColumnFormat): string {
  return options?.length
    ? `${type}: ${options.map((option) => option.label).join(", ")}`
    : type;
}

/** The whole value as text. */
export function formatCellValue(
  value: CellValue | null,
  column: ColumnFormat | undefined,
  documentTitles?: ReadonlyMap<string, string>,
): string {
  if (value === null || value === "") return "Empty";
  const optionLabel = (id: string) =>
    column?.options?.find((option) => option.id === id)?.label;
  if (Array.isArray(value))
    return value.map((id) => optionLabel(id) ?? id).join(", ");
  if (typeof value === "boolean") return value ? "Yes" : "No";
  if (typeof value === "number") return String(value);
  switch (column?.type) {
    case "datetime":
      return formatDateTimeCell(value);
    case "select":
      return optionLabel(value) ?? `Option ${shortId(value)}`;
    case "document":
      return documentTitles?.get(value) ?? `Document ${shortId(value)}`;
    default:
      return value;
  }
}

const isCutInLists = (column: ColumnFormat | undefined) =>
  column?.type === "longtext" || column?.type === "url";

/** The value for a list of many changes, where long text is cut. */
export function formatDiffCellValue(
  value: CellValue | null,
  column: ColumnFormat | undefined,
): string {
  const text = formatCellValue(value, column);
  return isCutInLists(column) ? truncateDiffText(text) : text;
}

const byId = <T extends { id: string }>(items: readonly T[]) =>
  new Map(items.map((item) => [item.id, item]));

/** The columns before the change, as far as the diff and the old definitions tell. */
export function columnsBefore(
  { columnChanges }: Pick<TableDiff, "columnChanges">,
  columns: readonly TableColumn[],
  previousColumns: readonly TableColumn[] = [],
): TableColumn[] {
  const previous = byId(previousColumns);
  const added = new Set<string>();
  const removed: TableColumn[] = [];
  const oldTypes = new Map<string, TableColumn["type"]>();
  for (const change of columnChanges) {
    if (change.kind === "added") added.add(change.column.id);
    if (change.kind === "removed") removed.push(change.column);
    if (change.kind === "retyped") oldTypes.set(change.columnId, change.from);
  }
  return [
    ...columns
      .filter((column) => !added.has(column.id))
      .map(
        (column) =>
          previous.get(column.id) ?? {
            ...column,
            type: oldTypes.get(column.id) ?? column.type,
          },
      ),
    ...removed,
  ];
}

/** `row` tells where a reader finds the row. */
export type NamedCellChange = CellChange & { row?: string };

function describeCellChanges(
  diff: Pick<TableDiff, "columnChanges"> & {
    changedCells: readonly NamedCellChange[];
  },
  columns: readonly TableColumn[],
  previousColumns: readonly TableColumn[] | undefined,
  format: (value: CellValue | null, column?: TableColumn) => string,
) {
  const after = byId(columns);
  const before = byId(columnsBefore(diff, columns, previousColumns));
  return diff.changedCells.map(({ rowId, columnId, row, from, to }) => {
    const newColumn = after.get(columnId);
    const oldColumn = before.get(columnId) ?? newColumn;
    const name =
      (newColumn ?? oldColumn)?.name ?? `Column ${shortId(columnId)}`;
    const texts = { from: format(from, oldColumn), to: format(to, newColumn) };
    // One moment in two time zones, or two documents of one title.
    const looksTheSame =
      texts.from === texts.to &&
      typeof from === "string" &&
      typeof to === "string" &&
      oldColumn?.type === newColumn?.type &&
      !isCutInLists(newColumn);
    return {
      label: `Row ${row ?? shortId(rowId)} · ${name}`,
      ...(looksTheSame ? { from, to } : texts),
    };
  });
}

/** Each changed cell with its whole old and new value. */
export function presentCellChanges(
  diff: Parameters<typeof describeCellChanges>[0],
  columns: readonly TableColumn[],
  previousColumns?: readonly TableColumn[],
  documentTitles?: ReadonlyMap<string, string>,
) {
  return describeCellChanges(diff, columns, previousColumns, (value, column) =>
    formatCellValue(value, column, documentTitles),
  );
}

type WithOptions = Pick<TableColumn, "options">;

function optionChanges(before: WithOptions, after: WithOptions): string {
  const from = before.options ?? [];
  const to = after.options ?? [];
  const oldOptions = byId(from);
  const newOptions = byId(to);
  const kept = to.filter(({ id }) => oldOptions.has(id));
  const keptBefore = from.filter(({ id }) => newOptions.has(id));
  return [
    ...to
      .filter(({ id }) => !oldOptions.has(id))
      .map(({ label }) => `added ${label}`),
    ...kept.flatMap(({ id, label }) => {
      const oldLabel = oldOptions.get(id)!.label;
      return oldLabel === label ? [] : [`renamed ${oldLabel} → ${label}`];
    }),
    ...from
      .filter(({ id }) => !newOptions.has(id))
      .map(({ label }) => `removed ${label}`),
    ...(kept.some(({ id }, index) => id !== keptBefore[index]?.id)
      ? ["order changed"]
      : []),
  ].join(", ");
}

export function presentTableDiff(
  diff: TableDiff,
  columns: readonly TableColumn[],
  previousColumns?: readonly TableColumn[],
): TableDiffSection[] {
  const displayColumns = [
    ...columns,
    ...diff.columnChanges.flatMap((change) =>
      change.kind === "removed" ? [change.column] : [],
    ),
  ];
  const findColumn = (id: string, from = columns) =>
    from.find((column) => column.id === id);
  const titleItems = diff.titleChange
    ? [`${diff.titleChange.from} → ${diff.titleChange.to}`]
    : [];
  const columnItems = diff.columnChanges.map((change) => {
    switch (change.kind) {
      case "added":
        return `Added ${change.column.name} (${columnTypeText(change.column)})`;
      case "removed":
        return `Removed ${change.column.name} (${columnTypeText(change.column)})`;
      case "renamed":
        return `Renamed ${change.from} → ${change.to}`;
      case "retyped": {
        const before = findColumn(change.columnId, previousColumns ?? []);
        const after = { ...findColumn(change.columnId), type: change.to };
        const changes =
          before?.options && after.options ? optionChanges(before, after) : "";
        return `Retyped ${columnLabel(change.columnId, displayColumns)}: ${change.from} → ${columnTypeText(after)}${changes && ` (${changes})`}`;
      }
      case "options": {
        const before = findColumn(change.columnId, previousColumns ?? []);
        const after = findColumn(change.columnId);
        const changes = before && after ? optionChanges(before, after) : "";
        const label = columnLabel(change.columnId, displayColumns);
        return changes
          ? `Options of ${label}: ${changes}`
          : `Options changed for ${label}`;
      }
      default:
        return assertNever(change);
    }
  });
  if (diff.columnsReordered) columnItems.push("Column order changed");
  const rowItems = [
    ...diff.addedRows.map((rowId) => `Added Row ${shortId(rowId)}`),
    ...diff.removedRows.map((rowId) => `Removed Row ${shortId(rowId)}`),
    ...(diff.rowsReordered ? ["Row order changed"] : []),
  ];
  const cellItems = describeCellChanges(
    diff,
    columns,
    previousColumns,
    formatDiffCellValue,
  ).map(({ label, from, to }) => `${label}: ${from} → ${to}`);

  return [
    { kind: "title" as const, heading: "Title", items: titleItems },
    { kind: "columns" as const, heading: "Columns", items: columnItems },
    { kind: "rows" as const, heading: "Rows", items: rowItems },
    { kind: "cells" as const, heading: "Cells", items: cellItems },
  ].filter((section) => section.items.length > 0);
}
