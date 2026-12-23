import { describe, expect, it } from "vitest";
import type { TableColumn, TableData, TableRow } from "../tables/types";
import {
  documentPreview,
  MAX_PREVIEW_CHARS,
  newTablePreview,
  tableChangePreview,
  type PreviewLine,
} from "./proposalPreview";

type DocumentPreview = {
  kind: string;
  lines: PreviewLine[];
  truncated: boolean;
};
const compare = (...args: Parameters<typeof documentPreview>) =>
  documentPreview(...args) as DocumentPreview;
const text = (lines: string[]) => lines.map((line) => `${line}\n`).join("");
const numbered = (count: number, name = "line") =>
  Array.from({ length: count }, (_, index) => `${name} ${index + 1}`);
const count = (lines: PreviewLine[], type: "add" | "del") =>
  lines.filter((line) => line.type === type).length;
const gaps = (lines: PreviewLine[]) =>
  lines.filter((line) => line.type === "skip");

describe("documentPreview", () => {
  it("shows a change near the end of a long document and skips what stays the same", () => {
    const before = numbered(5_000);
    const after = [...before];
    after[4_899] = "changed";
    expect(compare(text(before), text(after))).toEqual({
      kind: "document",
      lines: [
        { type: "skip", skipped: "same", count: 4_896 },
        { type: "same", text: "line 4897" },
        { type: "same", text: "line 4898" },
        { type: "same", text: "line 4899" },
        { type: "del", text: "line 4900" },
        { type: "add", text: "changed" },
        { type: "same", text: "line 4901" },
        { type: "same", text: "line 4902" },
        { type: "same", text: "line 4903" },
        { type: "skip", skipped: "same", count: 97 },
      ],
      truncated: false,
    });
  });

  it("keeps a short unchanged stretch between two changes", () => {
    const lines = (unchanged: number, value: string) =>
      text([`first ${value}`, ...numbered(unchanged), `last ${value}`]);
    expect(gaps(compare(lines(7, "old"), lines(7, "new")).lines)).toEqual([]);
    expect(gaps(compare(lines(8, "old"), lines(8, "new")).lines)).toEqual([
      { type: "skip", skipped: "same", count: 2 },
    ]);
  });

  it("names the section that a change is in", () => {
    const lines = (value: string) =>
      text(["# Start", "## Prices", ...numbered(20), value, ...numbered(20)]);
    expect(gaps(compare(lines("old"), lines("new")).lines)).toEqual([
      { type: "skip", skipped: "same", count: 19, heading: "## Prices" },
      { type: "skip", skipped: "same", count: 17 },
    ]);
    const exam = (value: string) =>
      text(["Question 7 · weight 1", ...numbered(9), value]);
    expect(
      gaps(compare(exam("a"), exam("b"), [], /^Question \d/).lines),
    ).toMatchObject([{ heading: "Question 7 · weight 1" }]);
  });

  it("shows a whole new document below the lines about it", () => {
    const { lines, truncated } = compare("", text(numbered(3_000)), [
      { type: "add", text: "Title: Handbook" },
    ]);
    expect(lines).toHaveLength(3_001);
    expect(lines[0]).toEqual({ type: "add", text: "Title: Handbook" });
    expect(lines.at(-1)).toEqual({ type: "add", text: "line 3000" });
    expect(truncated).toBe(false);
  });

  it("does not report a missing line break at the end as a change", () => {
    expect(compare("a\nb", "a\nb\n").lines).toEqual([
      { type: "skip", skipped: "same", count: 2 },
    ]);
  });

  it("shows every added line when a change is too large, and counts the removed lines it leaves out", () => {
    const { lines, truncated } = compare(
      text(numbered(9_000, "old")),
      text(numbered(9_000, "new")),
    );
    expect(count(lines, "add")).toBe(9_000);
    expect(count(lines, "del")).toBeGreaterThan(500);
    expect(gaps(lines)).toEqual([
      { type: "skip", skipped: "del", count: 9_000 - count(lines, "del") },
    ]);
    expect(truncated).toBe(true);
  });

  it("counts the added lines that no longer fit", () => {
    const preview = compare("", text(numbered(30_000)));
    const shown = count(preview.lines, "add");
    expect(shown).toBeGreaterThan(5_000);
    expect(preview.lines.at(-1)).toEqual({
      type: "skip",
      skipped: "add",
      count: 30_000 - shown,
    });
    expect(preview.truncated).toBe(true);
    expect(JSON.stringify(preview).length).toBeLessThanOrEqual(
      MAX_PREVIEW_CHARS,
    );
  });

  // Comparing these line by line takes half a minute.
  it("compares two long texts without a common line quickly", () => {
    const { lines } = compare(
      text(numbered(20_000, "old")),
      text(["same start", ...numbered(20_000, "new")]),
    );
    const total = (type: "add" | "del") =>
      count(lines, type) +
      gaps(lines).reduce(
        (sum, gap) => sum + (gap.skipped === type ? gap.count : 0),
        0,
      );
    expect(total("add")).toBe(20_001);
    expect(total("del")).toBe(20_000);
  });
});

const NAME: TableColumn = { id: "name", name: "Name", type: "text" };
const PRICE: TableColumn = { id: "price", name: "Price", type: "number" };
const STAGE: TableColumn = {
  id: "stage",
  name: "Stage",
  type: "select",
  options: [
    { id: "open", label: "Open" },
    { id: "done", label: "Done" },
  ],
};
const row = (id: string, cells: TableRow["cells"]): TableRow => ({ id, cells });

type ChangePreview = {
  kind: string;
  columns: TableColumn[];
  previousColumns: TableColumn[];
  diff: {
    addedRows: string[];
    removedRows: string[];
    changedCells: Array<{ rowId: string; columnId: string; row: string }>;
  };
  addedRows: TableRow[];
  removedRows: TableRow[];
  hidden: { addedRows: number; removedRows: number; changedCells: number };
  truncated: boolean;
};
const change = (from: TableData, to: TableData) =>
  tableChangePreview(from, to) as ChangePreview;

describe("tableChangePreview", () => {
  const table: TableData = {
    title: "Products",
    columns: [STAGE, NAME, PRICE],
    rows: [
      row("r1", { name: "Lamp", price: 10 }),
      row("r2", { stage: "open", name: "Desk\nmade of oak", price: 200 }),
      row("r3", { price: 5 }),
    ],
  };

  it("holds the cells of added and removed rows", () => {
    const added = row("r4", { stage: "done", name: "Chair", price: 80 });
    expect(
      change(table, {
        ...table,
        rows: [table.rows[0]!, table.rows[2]!, added],
      }),
    ).toMatchObject({
      kind: "table",
      addedRows: [added],
      removedRows: [table.rows[1]],
      diff: { addedRows: ["r4"], removedRows: ["r2"], changedCells: [] },
      hidden: { addedRows: 0, removedRows: 0, changedCells: 0 },
      truncated: false,
    });
  });

  it("names a changed row by its number and first value, as they are now", () => {
    const { diff } = change(table, {
      ...table,
      rows: [
        table.rows[0]!,
        row("r2", { stage: "done", name: "Table", price: 200 }),
        row("r3", { price: 6 }),
      ],
    });
    expect(diff.changedCells).toEqual([
      {
        rowId: "r2",
        columnId: "stage",
        from: "open",
        to: "done",
        row: "2 · Desk",
      },
      {
        rowId: "r2",
        columnId: "name",
        from: "Desk\nmade of oak",
        to: "Table",
        row: "2 · Desk",
      },
      { rowId: "r3", columnId: "price", from: 5, to: 6, row: "3 · 5" },
    ]);
  });

  it("keeps the old definition of a column whose options or type change", () => {
    const stage = {
      ...STAGE,
      options: [{ id: "open", label: "Rejected" }, STAGE.options![1]!],
    };
    const preview = change(table, {
      ...table,
      columns: [
        stage,
        { ...NAME, name: "Product" },
        { ...PRICE, type: "text" },
      ],
      rows: [],
    });
    expect(preview.columns).toEqual([
      stage,
      { ...NAME, name: "Product" },
      { ...PRICE, type: "text" },
    ]);
    expect(preview.previousColumns).toEqual([STAGE, PRICE]);
  });

  it("lists the cells of a removed column after the edited ones", () => {
    const { diff } = change(table, {
      ...table,
      columns: [STAGE, NAME],
      rows: [
        row("r1", { name: "Lamp" }),
        row("r2", { stage: "open", name: "Desk" }),
        row("r3", {}),
      ],
    });
    expect(diff.changedCells.map((cell) => cell.columnId)).toEqual([
      "name",
      "price",
      "price",
      "price",
    ]);
  });

  it("cuts only the lists that do not fit, and counts what is missing", () => {
    const rows = Array.from({ length: 2_000 }, (_, index) =>
      row(`old-${index}`, { name: `${index} ${"x".repeat(1_000)}` }),
    );
    const kept = row("kept", { name: "Lamp", price: 1 });
    const added = row("added", { name: "Chair" });
    const preview = change(
      { ...table, rows: [kept, ...rows] },
      {
        ...table,
        rows: [{ ...kept, cells: { name: "Lamp", price: 2 } }, added],
      },
    );
    expect(preview.addedRows).toEqual([added]);
    expect(preview.diff.changedCells).toHaveLength(1);
    const shown = preview.removedRows.length;
    expect(shown).toBeGreaterThan(300);
    expect(preview.removedRows).toEqual(rows.slice(0, shown));
    expect(preview.diff.removedRows).toHaveLength(shown);
    expect(preview.hidden).toEqual({
      addedRows: 0,
      removedRows: 2_000 - shown,
      changedCells: 0,
    });
    expect(preview.truncated).toBe(true);
    expect(JSON.stringify(preview).length).toBeLessThanOrEqual(
      MAX_PREVIEW_CHARS,
    );
  });
});

describe("newTablePreview", () => {
  it("holds title, folder and every row", () => {
    const rows = Array.from({ length: 900 }, (_, index) =>
      row(`r${index}`, { name: `Item ${index}` }),
    );
    expect(
      newTablePreview({ title: "Products", columns: [NAME], rows }, ["shop"]),
    ).toEqual({
      kind: "table",
      title: "Products",
      folder: "shop",
      columns: [NAME],
      rowCount: 900,
      sampleRows: rows,
      truncated: false,
    });
    expect(
      newTablePreview({ title: "Empty", columns: [NAME], rows: [] }, []),
    ).toMatchObject({ folder: "", rowCount: 0, sampleRows: [] });
  });

  it("holds whole rows only, up to the size limit", () => {
    const rows = Array.from({ length: 1_000 }, (_, index) =>
      row(`r${index}`, { name: "x".repeat(2_000) }),
    );
    const preview = newTablePreview(
      { title: "Large", columns: [NAME], rows },
      [],
    ) as { rowCount: number; sampleRows: TableRow[]; truncated: boolean };
    expect(preview.rowCount).toBe(1_000);
    expect(preview.sampleRows.length).toBeGreaterThan(200);
    expect(preview.sampleRows).toEqual(
      rows.slice(0, preview.sampleRows.length),
    );
    expect(preview.truncated).toBe(true);
    expect(JSON.stringify(preview).length).toBeLessThanOrEqual(
      MAX_PREVIEW_CHARS,
    );
  });
});
