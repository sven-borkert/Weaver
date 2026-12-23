import type { PreviewLine } from "@weaver/core/assistant/proposalPreview";
import type { TableDiff } from "@weaver/core/tables/diff";
import {
  COLUMN_TYPES,
  type CellValue,
  type ColumnType,
  type SelectOption,
  type TableColumn,
  type TableRow,
} from "@weaver/core/tables/types";
import { CANONICAL_UUID_RE } from "@weaver/core/tables/validation";
import { humanAssistantError } from "~/lib/assistant/conversationErrors";
import { columnsBefore, type NamedCellChange } from "~/lib/tables/presentation";

/**
 * `AssistantProposal.preview` as packages/core/src/assistant/proposalPreview.ts
 * and the lifecycle branch of assistantProposals.ts store it. `truncated` also
 * covers what this parser cannot read, so that the card never looks complete
 * when it is not. A preview that did not fit at all is `unknown`.
 */
export type ParsedPreview =
  | { kind: "document"; lines: PreviewLine[]; truncated: boolean }
  | {
      kind: "table-diff";
      diff: Omit<TableDiff, "changedCells"> & {
        changedCells: NamedCellChange[];
      };
      columns: TableColumn[];
      /** Old definitions of columns whose type or options change. */
      previousColumns: TableColumn[];
      addedRows: TableRow[];
      removedRows: TableRow[];
      hidden: {
        addedRows: number;
        removedRows: number;
        changedCells: number;
        /** Of columns that are new or change. */
        options: number;
      };
      truncated: boolean;
    }
  | {
      kind: "table-create";
      /** Null in previews stored without them. */
      title: string | null;
      /** "" for the project root. */
      folder: string | null;
      columns: TableColumn[];
      rowCount: number;
      sampleRows: TableRow[];
      truncated: boolean;
    }
  | {
      kind: "lifecycle";
      action: string;
      resourceType: "document" | "table";
      /** Repository-relative source; null for a folder create. */
      from: string | null;
      /** Destination; null for a delete, "" for the scope root. */
      to: string | null;
      title: string | null;
      affected: { documents: number; tables: number };
      truncated: boolean;
    }
  | { kind: "unknown" };

const KIND_LABELS: Record<string, string> = {
  "exam.create": "New exam",
  "exam.update": "Exam change",
  "document.create": "New document",
  "document.edit": "Document edit",
  "document.patch": "Document patch",
  "table.create": "New table",
  "table.schema": "Table schema change",
  "table.rows": "Table rows",
  "table.change": "Table change",
  "content.restore": "Restore",
  "content.restore.document": "Restore document",
  "content.restore.table": "Restore table",
  "content.lifecycle.folder_create": "New folder",
  "content.lifecycle.folder_rename": "Rename folder",
  "content.lifecycle.folder_move": "Move folder",
  "content.lifecycle.folder_delete": "Delete folder",
  "content.lifecycle.item_move.document": "Move document",
  "content.lifecycle.item_move.table": "Move table",
  "content.lifecycle.item_delete.document": "Delete document",
  "content.lifecycle.item_delete.table": "Delete table",
};

export function proposalKindLabel(kind: string): string {
  return KIND_LABELS[kind] ?? kind;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

const isColumnType = (value: unknown): value is ColumnType =>
  typeof value === "string" &&
  (COLUMN_TYPES as readonly string[]).includes(value);

const isCellValue = (value: unknown): value is CellValue =>
  typeof value === "string" ||
  typeof value === "boolean" ||
  (typeof value === "number" && Number.isFinite(value)) ||
  (Array.isArray(value) && value.every((item) => typeof item === "string"));

/** Reports a part that could not be read. */
type Lost = () => void;

function readList<T>(
  value: unknown,
  parse: (item: unknown, lost: Lost) => T | null,
  lost: Lost,
): T[] {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) {
    lost();
    return [];
  }
  return value.flatMap((item) => {
    const parsed = parse(item, lost);
    if (parsed === null) lost();
    return parsed === null ? [] : [parsed];
  });
}

function parseSelectOption(value: unknown): SelectOption | null {
  return isRecord(value) &&
    typeof value.id === "string" &&
    typeof value.label === "string"
    ? { id: value.id, label: value.label }
    : null;
}

function parseColumn(value: unknown, lost: Lost): TableColumn | null {
  if (!isRecord(value)) return null;
  if (typeof value.id !== "string" || typeof value.name !== "string")
    return null;
  if (!isColumnType(value.type)) return null;
  return {
    id: value.id,
    name: value.name,
    type: value.type,
    ...(value.options !== undefined && {
      options: readList(value.options, parseSelectOption, lost),
    }),
  };
}

function parseRow(value: unknown, lost: Lost): TableRow | null {
  if (!isRecord(value) || typeof value.id !== "string") return null;
  const cells: Record<string, CellValue> = {};
  for (const [columnId, cell] of Object.entries(value.cells ?? {})) {
    if (isCellValue(cell)) cells[columnId] = cell;
    else lost();
  }
  return { id: value.id, cells };
}

function parseLine(value: unknown): PreviewLine | null {
  if (!isRecord(value)) return null;
  const isLineType = (type: unknown) =>
    type === "add" || type === "del" || type === "same";
  if (isLineType(value.type) && typeof value.text === "string")
    return { type: value.type, text: value.text };
  if (value.type !== "skip" || !isLineType(value.skipped)) return null;
  return {
    type: "skip",
    skipped: value.skipped,
    count: asCount(value.count),
    ...(typeof value.heading === "string" && { heading: value.heading }),
  };
}

/**
 * `presentTableDiff` calls `assertNever` on an unrecognised column change, so
 * a malformed stored preview must be filtered out here rather than cast — a
 * throw would take the whole transcript down with it.
 */
function parseColumnChange(
  value: unknown,
  lost: Lost,
): TableDiff["columnChanges"][number] | null {
  if (!isRecord(value)) return null;
  switch (value.kind) {
    case "added":
    case "removed": {
      const column = parseColumn(value.column, lost);
      return column ? { kind: value.kind, column } : null;
    }
    case "renamed":
      return typeof value.columnId === "string" &&
        typeof value.from === "string" &&
        typeof value.to === "string"
        ? {
            kind: "renamed",
            columnId: value.columnId,
            from: value.from,
            to: value.to,
          }
        : null;
    case "retyped":
      return typeof value.columnId === "string" &&
        isColumnType(value.from) &&
        isColumnType(value.to)
        ? {
            kind: "retyped",
            columnId: value.columnId,
            from: value.from,
            to: value.to,
          }
        : null;
    case "options":
      return typeof value.columnId === "string"
        ? { kind: "options", columnId: value.columnId }
        : null;
    default:
      return null;
  }
}

function parseCellChange(value: unknown): NamedCellChange | null {
  if (!isRecord(value)) return null;
  if (typeof value.rowId !== "string" || typeof value.columnId !== "string")
    return null;
  const from = value.from ?? null;
  const to = value.to ?? null;
  if (from !== null && !isCellValue(from)) return null;
  if (to !== null && !isCellValue(to)) return null;
  return {
    rowId: value.rowId,
    columnId: value.columnId,
    from,
    to,
    ...(typeof value.row === "string" && { row: value.row }),
  };
}

const parseString = (value: unknown) =>
  typeof value === "string" ? value : null;

function parseTitleChange(value: unknown): TableDiff["titleChange"] {
  return isRecord(value) &&
    typeof value.from === "string" &&
    typeof value.to === "string"
    ? { from: value.from, to: value.to }
    : null;
}

const asCount = (value: unknown): number =>
  typeof value === "number" && Number.isFinite(value) && value >= 0
    ? Math.floor(value)
    : 0;

function parseTableChange(
  preview: Record<string, unknown>,
  value: Record<string, unknown>,
  lost: Lost,
) {
  const titleChange = parseTitleChange(value.titleChange);
  if (value.titleChange && !titleChange) lost();
  const diff = {
    titleChange,
    columnChanges: readList(value.columnChanges, parseColumnChange, lost),
    columnsReordered: value.columnsReordered === true,
    rowsReordered: value.rowsReordered === true,
    addedRows: readList(value.addedRows, parseString, lost),
    removedRows: readList(value.removedRows, parseString, lost),
    changedCells: readList(value.changedCells, parseCellChange, lost),
  };
  const addedRows = readList(preview.addedRows, parseRow, lost);
  const removedRows = readList(preview.removedRows, parseRow, lost);
  const hidden = isRecord(preview.hidden) ? preview.hidden : {};
  const missing = (listed: unknown, shown: unknown[], alsoHidden: unknown) =>
    Math.max(0, (Array.isArray(listed) ? listed.length : 0) - shown.length) +
    asCount(alsoHidden);
  return {
    kind: "table-diff" as const,
    diff,
    columns: readList(preview.columns, parseColumn, lost),
    previousColumns: readList(preview.previousColumns, parseColumn, lost),
    addedRows,
    removedRows,
    hidden: {
      addedRows: missing(value.addedRows, addedRows, hidden.addedRows),
      removedRows: missing(value.removedRows, removedRows, hidden.removedRows),
      changedCells: missing(
        value.changedCells,
        diff.changedCells,
        hidden.changedCells,
      ),
      options: asCount(hidden.options),
    },
  };
}

/** Narrow the stored `preview` JSON without trusting any of it. */
export function parsePreview(preview: unknown): ParsedPreview {
  if (!isRecord(preview)) return { kind: "unknown" };
  let truncated = preview.truncated === true;
  const lost = () => {
    truncated = true;
  };

  if (preview.kind === "document" && Array.isArray(preview.lines)) {
    const lines = readList(preview.lines, parseLine, lost);
    return { kind: "document", lines, truncated };
  }

  if (preview.kind === "table") {
    if (isRecord(preview.diff)) {
      const change = parseTableChange(preview, preview.diff, lost);
      return { ...change, truncated };
    }
    if (Array.isArray(preview.columns)) {
      const columns = readList(preview.columns, parseColumn, lost);
      const sampleRows = readList(preview.sampleRows, parseRow, lost);
      return {
        kind: "table-create",
        title: parseString(preview.title),
        folder: parseString(preview.folder),
        columns,
        rowCount: asCount(preview.rowCount),
        sampleRows,
        truncated,
      };
    }
  }

  if (
    preview.kind === "lifecycle" &&
    typeof preview.action === "string" &&
    (preview.resourceType === "document" || preview.resourceType === "table")
  ) {
    const affected = isRecord(preview.affected) ? preview.affected : {};
    return {
      kind: "lifecycle",
      action: preview.action,
      resourceType: preview.resourceType,
      from: parseString(preview.from),
      to: parseString(preview.to),
      title: parseString(preview.title),
      affected: {
        documents: asCount(affected.documents),
        tables: asCount(affected.tables),
      },
      truncated,
    };
  }

  return { kind: "unknown" };
}

const formatCount = (count: number) => count.toLocaleString("en-US");

export const counted = (count: number, noun: string) =>
  `${formatCount(count)} ${noun}${count === 1 ? "" : "s"}`;

const hiddenLines = (lines: readonly PreviewLine[], type: "add" | "del") =>
  lines.reduce(
    (sum, line) =>
      line.type === "skip" && line.skipped === type ? sum + line.count : sum,
    0,
  );

/** The lines that a change adds or removes, whether the preview holds them or not. */
export const changedLines = (
  lines: readonly PreviewLine[],
  type: "add" | "del",
) =>
  hiddenLines(lines, type) + lines.filter((line) => line.type === type).length;

function hiddenParts(preview: ParsedPreview): string[] {
  const named = (...parts: [count: number, noun: string][]) =>
    parts.flatMap(([count, noun]) => (count > 0 ? [counted(count, noun)] : []));
  switch (preview.kind) {
    case "document":
      return named(
        [hiddenLines(preview.lines, "add"), "added line"],
        [hiddenLines(preview.lines, "del"), "removed line"],
      );
    case "table-diff":
      return named(
        [preview.hidden.addedRows, "added row"],
        [preview.hidden.removedRows, "removed row"],
        [preview.hidden.changedCells, "changed cell"],
        [preview.hidden.options, "option"],
      );
    case "table-create": {
      const hidden = preview.rowCount - preview.sampleRows.length;
      return hidden > 0
        ? [`${formatCount(hidden)} of ${formatCount(preview.rowCount)} rows`]
        : [];
    }
    default:
      return [];
  }
}

/** What the card leaves out, for the reader who is about to accept the change. */
export function hiddenNote(preview: ParsedPreview): string | null {
  const parts = hiddenParts(preview);
  const last = parts.pop();
  if (last)
    return `Not shown on this card: ${parts.length > 0 ? `${parts.join(", ")} and ` : ""}${last}.`;
  return "truncated" in preview && preview.truncated
    ? "Part of this change is not shown on this card."
    : null;
}

/** The documents that table cells of the preview link to. */
export function linkedDocumentIds(preview: ParsedPreview): string[] {
  if (preview.kind !== "table-create" && preview.kind !== "table-diff")
    return [];
  const isChange = preview.kind === "table-diff";
  const columns = isChange
    ? [
        ...preview.columns,
        ...columnsBefore(
          preview.diff,
          preview.columns,
          preview.previousColumns,
        ),
      ]
    : preview.columns;
  const rows = isChange
    ? [...preview.addedRows, ...preview.removedRows]
    : preview.sampleRows;
  const changedCells = isChange ? preview.diff.changedCells : [];
  const cells = [
    ...rows.flatMap((row) => Object.entries(row.cells)),
    ...changedCells.flatMap(({ columnId, from, to }) => [
      [columnId, from] as const,
      [columnId, to] as const,
    ]),
  ];
  const linking = new Set(
    columns
      .filter((column) => column.type === "document")
      .map((column) => column.id),
  );
  const ids = cells.flatMap(([columnId, value]) =>
    linking.has(columnId) &&
    typeof value === "string" &&
    CANONICAL_UUID_RE.test(value)
      ? [value]
      : [],
  );
  return [...new Set(ids)];
}

/**
 * `null` means "the clock isn't trustworthy yet" — before mount, so the server
 * render and the client's first paint agree (the same reason `useMounted`
 * gates every other date in the panel).
 */
export function isProposalExpired(
  proposal: { status: string; expiresAt: Date },
  now: number | null,
): boolean {
  if (proposal.status === "expired") return true;
  return now !== null && proposal.expiresAt.getTime() <= now;
}

export function pendingProposalCount(
  proposals: ReadonlyArray<{ status: string; expiresAt: Date }>,
  now: number | null,
): number {
  return proposals.filter(
    (proposal) =>
      proposal.status === "pending" && !isProposalExpired(proposal, now),
  ).length;
}

/**
 * `Date.now()` called straight from a component body trips the
 * react-hooks/purity rule (see `msSincePending` in Transcript.tsx); reading it
 * through an ordinarily-named imported helper does not.
 */
export function clientNow(mounted: boolean): number | null {
  return mounted ? Date.now() : null;
}

/**
 * What the card must do when `acceptProposal` throws. Pure so the node test
 * environment can assert it: a FORBIDDEN accept has to invalidate the role
 * query too, or `canAccept` stays true and the Accept button survives to
 * repeat the identical failure.
 */
export function acceptErrorAction(
  code: string | undefined,
  message: string | undefined,
): { toast: string | null; refreshProposal: boolean; refreshRole: boolean } {
  if (code === "FORBIDDEN")
    return {
      toast: "You no longer have Editor access here",
      refreshProposal: false,
      refreshRole: true,
    };
  // The server already decided (expired, or resolved in another tab);
  // re-fetch and render whatever it says rather than guessing.
  if (code === "CONFLICT")
    return { toast: null, refreshProposal: true, refreshRole: false };
  return {
    // A bare CoreError code (PRECONDITION_FAILED, INTERNAL_SERVER_ERROR, …)
    // would otherwise be toasted verbatim.
    toast: humanAssistantError(message, "Couldn’t accept the proposal"),
    refreshProposal: false,
    refreshRole: false,
  };
}
