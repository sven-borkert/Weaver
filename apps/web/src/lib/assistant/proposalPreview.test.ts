import { describe, expect, it } from "vitest";
import {
  documentPreview,
  newTablePreview,
  tableChangePreview,
} from "@weaver/core/assistant/proposalPreview";
import type { TableData } from "@weaver/core/tables/types";
import {
  acceptErrorAction,
  hiddenNote,
  isProposalExpired,
  linkedDocumentIds,
  parsePreview,
  pendingProposalCount,
  proposalKindLabel,
} from "./proposalPreview";

describe("parsePreview", () => {
  it("recognises a document preview and says when it cannot read a line", () => {
    const lines = [
      { type: "add", text: "Rollback" },
      { type: "skip", skipped: "same", count: 12, heading: "## Deploy" },
      { type: "same", text: "" },
    ];
    expect(parsePreview({ kind: "document", lines, truncated: false })).toEqual(
      { kind: "document", lines, truncated: false },
    );
    expect(
      parsePreview({
        kind: "document",
        lines: [
          ...lines,
          { type: "bogus", text: "dropped" },
          { type: "del", text: 7 },
          { type: "skip", skipped: "all", count: 1 },
        ],
        truncated: false,
      }),
    ).toEqual({ kind: "document", lines, truncated: true });
  });

  const COLUMNS: TableData["columns"] = [
    { id: "c1", name: "Name", type: "text" },
    {
      id: "c2",
      name: "Tags",
      type: "multiselect",
      options: [
        { id: "o1", label: "New" },
        { id: "o2", label: "Hot" },
      ],
    },
  ];
  const table = (rows: TableData["rows"]): TableData => ({
    title: "Products",
    columns: COLUMNS,
    rows,
  });

  it("reads everything that core puts into a table change", () => {
    const added = { id: "r3", cells: { c1: "Chair", c2: ["o1"] } };
    const removed = { id: "r2", cells: { c1: "Desk", c2: ["o1", "o2"] } };
    const parsed = parsePreview(
      tableChangePreview(
        table([{ id: "r1", cells: { c1: "Lamp", c2: ["o1"] } }, removed]),
        {
          ...table([{ id: "r1", cells: { c1: "Lamp", c2: ["o2"] } }, added]),
          columns: [
            COLUMNS[0]!,
            { ...COLUMNS[1]!, options: [{ id: "o2", label: "Hot" }] },
          ],
        },
      ),
    );
    expect(parsed).toMatchObject({
      kind: "table-diff",
      addedRows: [added],
      removedRows: [removed],
      previousColumns: [COLUMNS[1]],
      diff: {
        columnChanges: [{ kind: "options", columnId: "c2" }],
        changedCells: [
          {
            rowId: "r1",
            columnId: "c2",
            from: ["o1"],
            to: ["o2"],
            row: "1 · Lamp",
          },
        ],
      },
      hidden: { addedRows: 0, removedRows: 0, changedCells: 0, options: 0 },
      truncated: false,
    });
  });

  it("reads everything that core puts into a new table", () => {
    const rows = [{ id: "r1", cells: { c1: "Lamp", c2: ["o1"] } }];
    expect(parsePreview(newTablePreview(table(rows), ["shop"]))).toEqual({
      kind: "table-create",
      title: "Products",
      folder: "shop",
      columns: COLUMNS,
      rowCount: 1,
      sampleRows: rows,
      truncated: false,
    });
  });

  it("recognises a table change stored without the cells of its rows", () => {
    const parsed = parsePreview({
      kind: "table",
      diff: {
        titleChange: null,
        columnChanges: [
          { kind: "added", column: { id: "c1", name: "Owner", type: "text" } },
          { kind: "renamed", columnId: "c2", from: "Cost", to: "Budget" },
        ],
        addedRows: ["r1"],
        removedRows: [],
        changedCells: [{ rowId: "r2", columnId: "c1", from: null, to: "Ada" }],
      },
    });
    expect(parsed.kind).toBe("table-diff");
    if (parsed.kind !== "table-diff") throw new Error("unreachable");
    expect(parsed.diff.columnChanges).toHaveLength(2);
    expect(parsed.diff.changedCells).toEqual([
      { rowId: "r2", columnId: "c1", from: null, to: "Ada" },
    ]);
    expect(parsed.addedRows).toEqual([]);
    expect(parsed.hidden).toEqual({
      addedRows: 1,
      removedRows: 0,
      changedCells: 0,
      options: 0,
    });
    expect(parsed.truncated).toBe(false);
  });

  it("drops column and cell changes it cannot narrow, so presentTableDiff never meets an unknown kind", () => {
    const parsed = parsePreview({
      kind: "table",
      diff: {
        titleChange: { from: 1, to: "New" },
        columnChanges: [
          { kind: "moved", columnId: "c1" },
          { kind: "added", column: { id: "c2", name: "Owner", type: "wat" } },
          { kind: "retyped", columnId: "c3", from: "text", to: "number" },
        ],
        addedRows: ["r1", 5],
        removedRows: "nope",
        changedCells: [{ rowId: "r1", columnId: "c1", from: {}, to: "b" }],
      },
    });
    if (parsed.kind !== "table-diff") throw new Error("unreachable");
    expect(parsed.diff.titleChange).toBeNull();
    expect(parsed.diff.columnChanges).toEqual([
      { kind: "retyped", columnId: "c3", from: "text", to: "number" },
    ]);
    expect(parsed.diff.addedRows).toEqual(["r1"]);
    expect(parsed.diff.removedRows).toEqual([]);
    expect(parsed.diff.changedCells).toEqual([]);
    expect(parsed.hidden.changedCells).toBe(1);
    expect(parsed.truncated).toBe(true);
  });

  it("recognises the table.create sample preview", () => {
    const parsed = parsePreview({
      kind: "table",
      columns: [
        { id: "c1", name: "Name", type: "text" },
        { id: "c2", name: "Broken", type: "nope" },
      ],
      rowCount: 42,
      sampleRows: [
        { id: "r1", cells: { c1: "Ada" } },
        { id: "r2", cells: { c1: { bad: true } } },
        "junk",
      ],
    });
    expect(parsed).toEqual({
      kind: "table-create",
      title: null,
      folder: null,
      columns: [{ id: "c1", name: "Name", type: "text" }],
      rowCount: 42,
      sampleRows: [
        { id: "r1", cells: { c1: "Ada" } },
        { id: "r2", cells: {} },
      ],
      // A column and a cell could not be read.
      truncated: true,
    });
  });

  it("carries boundedJson's truncation marker through a recognised shape", () => {
    const parsed = parsePreview({
      kind: "table",
      columns: [],
      rowCount: 0,
      sampleRows: [],
      truncated: true,
    });
    if (parsed.kind !== "table-create") throw new Error("unreachable");
    expect(parsed.truncated).toBe(true);
  });

  it("recognises the lifecycle preview", () => {
    expect(
      parsePreview({
        kind: "lifecycle",
        action: "folder_move",
        resourceType: "document",
        from: "archive",
        to: "store/archive",
        title: null,
        affected: { documents: 3, tables: 0 },
      }),
    ).toEqual({
      kind: "lifecycle",
      action: "folder_move",
      resourceType: "document",
      from: "archive",
      to: "store/archive",
      title: null,
      affected: { documents: 3, tables: 0 },
      truncated: false,
    });
  });

  it("degrades a lifecycle preview with unusable counts rather than rendering NaN", () => {
    expect(
      parsePreview({
        kind: "lifecycle",
        action: "item_delete",
        resourceType: "table",
        from: "tables/roster.table",
        to: null,
        title: "Roster",
        affected: { documents: "many", tables: null },
      }),
    ).toMatchObject({
      kind: "lifecycle",
      affected: { documents: 0, tables: 0 },
    });
  });

  it("degrades to unknown for boundedJson's bare fallback and for anything else", () => {
    expect(parsePreview({ truncated: true }).kind).toBe("unknown");
    expect(parsePreview({ kind: "table" }).kind).toBe("unknown");
    expect(parsePreview({ kind: "create", title: "New" }).kind).toBe("unknown");
    expect(parsePreview(null).kind).toBe("unknown");
    expect(parsePreview("nope").kind).toBe("unknown");
    expect(parsePreview([]).kind).toBe("unknown");
  });
});

describe("proposalKindLabel", () => {
  it("names every operation kind the backend can propose", () => {
    expect(
      [
        "document.create",
        "document.edit",
        "table.create",
        "table.schema",
        "table.rows",
        "content.restore.document",
        "content.restore.table",
        "content.lifecycle.folder_create",
        "content.lifecycle.folder_rename",
        "content.lifecycle.folder_move",
        "content.lifecycle.folder_delete",
        "content.lifecycle.item_move.document",
        "content.lifecycle.item_move.table",
        "content.lifecycle.item_delete.document",
        "content.lifecycle.item_delete.table",
      ].map(proposalKindLabel),
    ).toEqual([
      "New document",
      "Document edit",
      "New table",
      "Table schema change",
      "Table rows",
      "Restore document",
      "Restore table",
      "New folder",
      "Rename folder",
      "Move folder",
      "Delete folder",
      "Move document",
      "Move table",
      "Delete document",
      "Delete table",
    ]);
  });

  it("falls back to the raw kind rather than rendering nothing", () => {
    expect(proposalKindLabel("chart.create")).toBe("chart.create");
  });
});

describe("isProposalExpired", () => {
  const soon = new Date(1_000);
  it("is true for the stored expired status regardless of the clock", () => {
    expect(
      isProposalExpired({ status: "expired", expiresAt: soon }, null),
    ).toBe(true);
  });
  it("is true once the client clock passes expiresAt", () => {
    expect(
      isProposalExpired({ status: "pending", expiresAt: soon }, 2_000),
    ).toBe(true);
  });
  it("is false before expiry", () => {
    expect(isProposalExpired({ status: "pending", expiresAt: soon }, 500)).toBe(
      false,
    );
  });
  it("never guesses before mount, so the server render matches the client's first paint", () => {
    expect(
      isProposalExpired({ status: "pending", expiresAt: soon }, null),
    ).toBe(false);
  });
});

describe("pendingProposalCount", () => {
  const rows = [
    { status: "pending", expiresAt: new Date(5_000) },
    { status: "pending", expiresAt: new Date(500) },
    { status: "accepted", expiresAt: new Date(5_000) },
  ];
  it("counts only proposals still awaiting a decision", () => {
    expect(pendingProposalCount(rows, 1_000)).toBe(1);
  });
  it("counts every pending row before mount", () => {
    expect(pendingProposalCount(rows, null)).toBe(2);
  });
});

describe("hiddenNote", () => {
  const note = (preview: unknown) => hiddenNote(parsePreview(preview));
  const lines = (count: number, name: string) =>
    Array.from({ length: count }, (_, index) => `${name} ${index}\n`).join("");
  const rows = (count: number) =>
    Array.from({ length: count }, (_, index) => ({
      id: `r${index}`,
      cells: { c1: "x".repeat(1_000) },
    }));
  const table = (count: number): TableData => ({
    title: "Products",
    columns: [{ id: "c1", name: "Name", type: "text" }],
    rows: rows(count),
  });

  it("says nothing when the card shows the whole change", () => {
    expect(note(documentPreview(lines(3_000, "old"), "new\n"))).toBeNull();
    expect(note(newTablePreview(table(20), []))).toBeNull();
    expect(note(tableChangePreview(table(20), table(0)))).toBeNull();
    expect(note({ truncated: true })).toBeNull();
  });

  it("names what is missing and how much", () => {
    expect(
      note(documentPreview(lines(9_000, "old"), lines(9_000, "new"))),
    ).toMatch(/^Not shown on this card: [\d,]+ removed lines\.$/);
    expect(note(newTablePreview(table(1_000), []))).toMatch(
      /^Not shown on this card: [\d,]+ of 1,000 rows\.$/,
    );
    expect(
      note({
        kind: "table",
        diff: {
          titleChange: null,
          columnChanges: [],
          addedRows: ["r1"],
          removedRows: ["r2", "r3"],
          changedCells: [],
        },
        hidden: { addedRows: 0, removedRows: 1_200, changedCells: 1 },
      }),
    ).toBe(
      "Not shown on this card: 1 added row, 1,202 removed rows and 1 changed cell.",
    );
  });

  it("counts the options of changed columns that did not fit", () => {
    const products = (type: "select" | "multiselect"): TableData => ({
      title: "Products",
      columns: Array.from({ length: 40 }, (_, column) => ({
        id: `c${column}`,
        name: `Column ${column}`,
        type,
        options: Array.from({ length: 200 }, (_, option) => ({
          id: `${column}-${option}`,
          label: `Option ${option} `.repeat(5),
        })),
      })),
      rows: [],
    });
    expect(
      note(tableChangePreview(products("select"), products("multiselect"))),
    ).toBe("Not shown on this card: 8,000 options.");
  });

  it("warns about a shortened preview that does not say what is missing", () => {
    expect(
      note({
        kind: "document",
        lines: [{ type: "add", text: "start" }],
        truncated: true,
      }),
    ).toBe("Part of this change is not shown on this card.");
  });
});

describe("linkedDocumentIds", () => {
  it("finds the documents that cells link to before or after the change", () => {
    const id = (digit: number) =>
      `${String(digit).repeat(8)}-0000-4000-8000-000000000000`;
    const source = { id: "c1", name: "Source", type: "document" as const };
    const table = (
      columns: TableData["columns"],
      rows: TableData["rows"],
    ): TableData => ({ title: "Products", columns, rows });
    const row = (rowId: string, c1: string) => ({
      id: rowId,
      cells: { c1, c2: id(9) },
    });
    const note = { id: "c2", name: "Note", type: "text" as const };
    expect(
      linkedDocumentIds(
        parsePreview(
          tableChangePreview(
            table([source, note], [row("r1", id(1)), row("r2", id(2))]),
            table([source, note], [row("r1", id(3)), row("r3", id(4))]),
          ),
        ),
      ).sort(),
    ).toEqual([1, 2, 3, 4].map(id));
    // The server accepts only IDs, and a retyped column also holds other text.
    expect(
      linkedDocumentIds(
        parsePreview(
          tableChangePreview(
            table([source], [{ id: "r1", cells: { c1: id(1) } }]),
            table(
              [{ ...source, type: "text" }],
              [{ id: "r1", cells: { c1: "none" } }],
            ),
          ),
        ),
      ),
    ).toEqual([id(1)]);
    expect(
      linkedDocumentIds(
        parsePreview(newTablePreview(table([source], [row("r1", id(5))]), [])),
      ),
    ).toEqual([id(5)]);
    expect(linkedDocumentIds(parsePreview(null))).toEqual([]);
  });
});

describe("acceptErrorAction", () => {
  it("refreshes the role on FORBIDDEN so Accept cannot survive to fail again", () => {
    expect(acceptErrorAction("FORBIDDEN", "nope")).toEqual({
      toast: "You no longer have Editor access here",
      refreshProposal: false,
      refreshRole: true,
    });
  });
  it("re-fetches silently on CONFLICT and lets the server's decision render", () => {
    expect(acceptErrorAction("CONFLICT", "proposal is expired")).toEqual({
      toast: null,
      refreshProposal: true,
      refreshRole: false,
    });
  });
  it("surfaces any other message, falling back to its own copy", () => {
    expect(acceptErrorAction("INTERNAL_SERVER_ERROR", "boom").toast).toBe(
      "boom",
    );
    expect(acceptErrorAction(undefined, undefined).toast).toBe(
      "Couldn’t accept the proposal",
    );
  });
  it("never toasts a bare CoreError code", () => {
    // CoreError's message defaults to its own code, so a stale precondition
    // would otherwise show the literal string "PRECONDITION_FAILED".
    expect(
      acceptErrorAction("PRECONDITION_FAILED", "PRECONDITION_FAILED").toast,
    ).toBe("Couldn’t accept the proposal");
  });
});
