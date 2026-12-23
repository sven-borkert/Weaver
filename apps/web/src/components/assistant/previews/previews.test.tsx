import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import {
  newTablePreview,
  tableChangePreview,
} from "@weaver/core/assistant/proposalPreview";
import type { TableColumn, TableData } from "@weaver/core/tables/types";
import { parsePreview } from "~/lib/assistant/proposalPreview";
import { DocumentDiffPreview } from "./DocumentDiffPreview";
import { LifecyclePreview } from "./LifecyclePreview";
import { TableCreatePreview } from "./TableCreatePreview";
import { TableDiffPreview } from "./TableDiffPreview";

const lines = Array.from({ length: 60 }, (_, i) => ({
  type:
    i % 3 === 0
      ? ("add" as const)
      : i % 3 === 1
        ? ("del" as const)
        : ("same" as const),
  text: `line ${i}`,
}));

const visibleText = (html: string) =>
  html
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ")
    .trim();

describe("DocumentDiffPreview", () => {
  it("collapses beyond 40 lines and offers the full count", () => {
    const html = renderToStaticMarkup(
      <DocumentDiffPreview lines={lines} truncated={false} />,
    );
    expect(html).toContain("line 39");
    expect(html).not.toContain("line 40");
    expect(html).toContain("Show all 60 lines");
  });

  it("does not offer expansion when everything already fits", () => {
    const html = renderToStaticMarkup(
      <DocumentDiffPreview lines={lines.slice(0, 3)} truncated={false} />,
    );
    expect(html).toContain("line 2");
    expect(html).not.toContain("Show all");
  });

  it("says what it leaves out, and where", () => {
    const text = visibleText(
      renderToStaticMarkup(
        <DocumentDiffPreview
          truncated
          lines={[
            {
              type: "skip",
              skipped: "same",
              count: 1_200,
              heading: "## Prices",
            },
            { type: "del", text: "10 €" },
            { type: "skip", skipped: "del", count: 1 },
            { type: "add", text: "1000 €" },
            { type: "skip", skipped: "add", count: 2_500 },
          ]}
        />,
      ),
    );
    // The box scrolls, so the counts tell that more follows below its edge.
    expect(text).toMatch(/^2,501 added lines · 2 removed lines /);
    expect(text).toContain("1,200 unchanged lines · ## Prices");
    expect(text).toContain("1 more removed line is not shown");
    expect(text).toContain("2,500 more added lines are not shown");
  });

  it("tints added and removed lines with the lifecycle tokens", () => {
    const html = renderToStaticMarkup(
      <DocumentDiffPreview lines={lines.slice(0, 3)} truncated={false} />,
    );
    expect(html).toMatch(/data-line-type="add" class="[^"]*bg-approved-bg/);
    expect(html).toMatch(/data-line-type="del" class="[^"]*bg-danger-bg/);
    const same = /data-line-type="same" class="([^"]*)"/.exec(html);
    expect(same?.[1]).not.toMatch(/bg-(approved|danger)-bg/);
  });

  it("renders an empty diff as a stated no-op rather than a blank box", () => {
    const empty = (truncated: boolean) =>
      renderToStaticMarkup(
        <DocumentDiffPreview lines={[]} truncated={truncated} />,
      );
    expect(empty(false)).toContain("No text changes");
    expect(empty(true)).not.toContain("No text changes");
  });
});

const COLUMNS: TableColumn[] = [
  { id: "c1", name: "Name", type: "text" },
  { id: "c2", name: "Price", type: "number" },
  {
    id: "c3",
    name: "Tags",
    type: "multiselect",
    options: [
      { id: "o1", label: "New" },
      { id: "o2", label: "Hot" },
    ],
  },
  { id: "c4", name: "Notes", type: "longtext" },
];
const table = (
  rows: TableData["rows"],
  change: Partial<TableData> = {},
): TableData => ({ title: "Products", columns: COLUMNS, rows, ...change });
const numberedRows = (count: number, price: number) =>
  Array.from({ length: count }, (_, index) => ({
    id: `r${index}`,
    cells: { c1: `Item ${index}`, c2: price },
  }));

function tableDiff(from: TableData, to: TableData) {
  const preview = parsePreview(tableChangePreview(from, to));
  if (preview.kind !== "table-diff") throw new Error("unreachable");
  return <TableDiffPreview preview={preview} />;
}

describe("TableDiffPreview", () => {
  it("shows every cell of added and removed rows", () => {
    const text = visibleText(
      renderToStaticMarkup(
        tableDiff(
          table([{ id: "r1", cells: { c1: "Desk", c3: ["o1", "o2"] } }]),
          table([
            {
              id: "r2",
              cells: { c1: "Chair", c2: 49, c4: "Oak\nSends itself" },
            },
          ]),
        ),
      ),
    );
    expect(text).toMatch(/1 added row .*Chair 49 Oak Sends itself/);
    expect(text).toMatch(/1 removed row .*Desk New, Hot/);
    expect(text).not.toContain("r1");
  });

  it("shows removed rows with the columns that they had", () => {
    const text = visibleText(
      renderToStaticMarkup(
        tableDiff(
          table([{ id: "r1", cells: { c1: "Desk", c3: ["o1"], c4: "Oak" } }]),
          table([], {
            columns: [
              COLUMNS[0]!,
              { id: "c5", name: "Owner", type: "text" },
              { ...COLUMNS[2]!, options: [{ id: "o2", label: "Hot" }] },
            ],
          }),
        ),
      ),
    );
    expect(text).toContain("Added Owner (text)");
    expect(text).toContain("Removed Notes (longtext)");
    expect(text).toContain("Options of Tags: removed New");
    const removed = text.slice(text.indexOf("1 removed row"));
    expect(removed).toMatch(/Desk New Oak/);
    expect(removed).not.toContain("Owner");
  });

  it("shows whole values of changed cells and names their row", () => {
    const longText = `First line\n${"a".repeat(300)} end`;
    const text = visibleText(
      renderToStaticMarkup(
        tableDiff(
          table([
            { id: "r1", cells: { c1: "Lamp", c2: 10, c4: "Oak" } },
            { id: "r2", cells: { c1: "Desk", c3: ["o1"] } },
          ]),
          table([
            { id: "r1", cells: { c1: "Lamp", c2: 1_000, c4: longText } },
            { id: "r2", cells: { c1: "Desk", c3: ["o2"] } },
          ]),
        ),
      ),
    );
    expect(text).toMatch(/Row 1 · Lamp · Price: +10 → 1000/);
    expect(text).toContain(`${"a".repeat(300)} end`);
    expect(text).toMatch(/Row 2 · Desk · Tags: +New → Hot/);
  });

  it("offers the rest of long sections instead of only counting it", () => {
    let mounted!: ReactTestRenderer;
    act(() => {
      mounted = create(
        tableDiff(
          table(numberedRows(55, 1)),
          table([
            ...numberedRows(55, 2),
            ...numberedRows(30, 3).map((row) => ({ ...row, id: `n${row.id}` })),
          ]),
        ),
      );
    });
    const content = () => JSON.stringify(mounted.toJSON());
    expect(content()).not.toContain("Row 55 · Item 54");
    for (const label of ["changed cells", "added rows"]) {
      const button = mounted.root.findAll(
        ({ type, children: [text] }) =>
          type === "button" &&
          typeof text === "string" &&
          text.startsWith("Show all") &&
          text.endsWith(label),
      );
      expect(button).toHaveLength(1);
      act(() => (button[0]!.props as { onClick: () => void }).onClick());
    }
    expect(content()).toContain("Row 55 · Item 54");
    expect(content().match(/"data-row-type":"add"/g)).toHaveLength(30);
    expect(content()).not.toContain("Show all");
    act(() => mounted.unmount());
  });

  it("states an empty diff, but not when it only lacks the details", () => {
    expect(renderToStaticMarkup(tableDiff(table([]), table([])))).toContain(
      "No table changes",
    );
    const old = parsePreview({
      kind: "table",
      diff: { addedRows: ["r1"] },
      columns: COLUMNS,
    });
    if (old.kind !== "table-diff") throw new Error("unreachable");
    expect(
      renderToStaticMarkup(<TableDiffPreview preview={old} />),
    ).not.toContain("No table changes");
  });
});

describe("TableCreatePreview", () => {
  const created = (data: TableData, folderPath: string[]) => {
    const preview = parsePreview(newTablePreview(data, folderPath));
    if (preview.kind !== "table-create") throw new Error("unreachable");
    return visibleText(
      renderToStaticMarkup(<TableCreatePreview preview={preview} />),
    );
  };

  it("shows title, folder, columns with their options, and every cell", () => {
    const text = created(
      table([{ id: "r1", cells: { c1: "Lamp", c3: ["o2"], c4: "a\nb" } }]),
      ["shop", "lighting"],
    );
    expect(text).toContain("Title Products Folder shop/lighting");
    expect(text).toContain("Tags (multiselect: New, Hot)");
    expect(text).toMatch(/Lamp +Hot a b/);
    expect(text).toContain("1 row");
    expect(created(table([]), [])).toContain("Folder project root");
  });

  it("names the options in use and marks the others of a table with very many", () => {
    const options = Array.from({ length: 5_000 }, (_, index) => ({
      id: `option-${index}`,
      label: `${index} ${"x".repeat(50)}`,
    }));
    const [name] = COLUMNS;
    const tags = { ...COLUMNS[2]!, options };
    const row = { id: "r1", cells: { c1: "Lamp", c3: ["option-7"] } };
    const text = created(table([row], { columns: [name!, tags] }), []);
    expect(text).toContain(`Tags (multiselect: ${options[7]!.label}, …)`);
    expect(text).toContain(`Lamp ${options[7]!.label}`);
  });

  it("starts with 20 rows and offers all of them", () => {
    const text = created(table(numberedRows(45, 1)), []);
    expect(text).toContain("Item 19");
    expect(text).not.toContain("Item 20");
    expect(text).toContain("Show all 45 rows");
  });

  it("says how many rows the stored preview left out", () => {
    const preview = parsePreview({
      kind: "table",
      columns: [{ id: "c1", name: "Name", type: "text" }],
      rowCount: 42,
      sampleRows: [{ id: "r1", cells: { c1: "Ada" } }],
    });
    if (preview.kind !== "table-create") throw new Error("unreachable");
    const text = visibleText(
      renderToStaticMarkup(<TableCreatePreview preview={preview} />),
    );
    expect(text).toContain("Showing 1 of 42 rows");
    expect(text).not.toContain("Folder");
  });
});

describe("LifecyclePreview", () => {
  it("distinguishes an empty-string root destination from a null one", () => {
    // `to: ""` (the scope root) and `to: null` (no destination, i.e. a
    // delete) must render differently — this is the pair Task 7's preview
    // shape is easiest to get backwards.
    const root = renderToStaticMarkup(
      <LifecyclePreview
        action="item_move"
        resourceType="document"
        from="archive"
        to=""
        title={null}
        affected={{ documents: 0, tables: 0 }}
        truncated={false}
      />,
    );
    expect(root).toContain("project root");

    const none = renderToStaticMarkup(
      <LifecyclePreview
        action="item_move"
        resourceType="document"
        from="archive"
        to={null}
        title={null}
        affected={{ documents: 0, tables: 0 }}
        truncated={false}
      />,
    );
    expect(none).not.toContain("project root");
  });

  it("omits the From row for a folder create, and the To row for a delete", () => {
    const create = renderToStaticMarkup(
      <LifecyclePreview
        action="folder_create"
        resourceType="document"
        from={null}
        to="archive/2026"
        title={null}
        affected={{ documents: 0, tables: 0 }}
        truncated={false}
      />,
    );
    expect(create).not.toContain(">From<");
    expect(create).toContain(">To<");
    expect(create).toContain("archive/2026");

    const del = renderToStaticMarkup(
      <LifecyclePreview
        action="item_delete"
        resourceType="table"
        from="tables/roster.table"
        to={null}
        title="Roster"
        affected={{ documents: 0, tables: 1 }}
        truncated={false}
      />,
    );
    expect(del).toContain(">From<");
    expect(del).toContain("tables/roster.table");
    expect(del).not.toContain(">To<");
  });

  it("pluralizes the carried count independently and joins documents with tables", () => {
    const singular = renderToStaticMarkup(
      <LifecyclePreview
        action="folder_move"
        resourceType="document"
        from="archive"
        to="store/archive"
        title={null}
        affected={{ documents: 1, tables: 0 }}
        truncated={false}
      />,
    );
    expect(singular).toContain("Moves 1 document");
    expect(singular).not.toContain("1 documents");

    const joined = renderToStaticMarkup(
      <LifecyclePreview
        action="folder_move"
        resourceType="document"
        from="archive"
        to="store/archive"
        title={null}
        affected={{ documents: 3, tables: 1 }}
        truncated={false}
      />,
    );
    expect(joined).toContain("Moves 3 documents and 1 table");
  });

  it("says nothing carried when nothing moves or is removed", () => {
    const html = renderToStaticMarkup(
      <LifecyclePreview
        action="folder_rename"
        resourceType="document"
        from="archive"
        to="archives"
        title={null}
        affected={{ documents: 0, tables: 0 }}
        truncated={false}
      />,
    );
    expect(html).not.toContain("Moves");
    expect(html).not.toContain("Removes");
  });

  it("says Removes rather than Moves for a delete", () => {
    const html = renderToStaticMarkup(
      <LifecyclePreview
        action="item_delete"
        resourceType="table"
        from="tables/roster.table"
        to={null}
        title="Roster"
        affected={{ documents: 0, tables: 3 }}
        truncated={false}
      />,
    );
    expect(html).toContain("Removes 3 tables");
    expect(html).not.toContain("Moves");
  });

  it("shows the folder-delete note only for that action", () => {
    const del = renderToStaticMarkup(
      <LifecyclePreview
        action="folder_delete"
        resourceType="document"
        from="archive"
        to={null}
        title={null}
        affected={{ documents: 0, tables: 0 }}
        truncated={false}
      />,
    );
    expect(del).toContain(
      "Folder deletion is never recursive; only an empty folder can be removed.",
    );
    expect(del).not.toContain("will be refused");

    const move = renderToStaticMarkup(
      <LifecyclePreview
        action="folder_move"
        resourceType="document"
        from="archive"
        to="store/archive"
        title={null}
        affected={{ documents: 0, tables: 0 }}
        truncated={false}
      />,
    );
    expect(move).not.toContain("Folder deletion is never recursive");
  });

  it("never claims a folder-delete removes what it counts, nor that it is empty", () => {
    // `prepare` counts everything under the folder for every non-create folder
    // action, folder_delete included, so a non-empty folder must not read as
    // "Removes 3 documents" above an assertion that the folder is empty.
    const html = renderToStaticMarkup(
      <LifecyclePreview
        action="folder_delete"
        resourceType="document"
        from="archive"
        to={null}
        title={null}
        affected={{ documents: 3, tables: 0 }}
        truncated={false}
      />,
    );
    expect(html).toContain("Still holds 3 documents");
    expect(html).not.toContain("Removes");
    expect(html).toContain(
      "This folder is not empty, so the change will be refused.",
    );
    expect(html).not.toContain("this folder is empty");
  });

  it("surfaces the truncation notice when the stored preview was shortened", () => {
    const html = renderToStaticMarkup(
      <LifecyclePreview
        action="folder_move"
        resourceType="document"
        from="archive"
        to="store/archive"
        title={null}
        affected={{ documents: 0, tables: 0 }}
        truncated
      />,
    );
    expect(html).toContain("Preview shortened");
  });
});
