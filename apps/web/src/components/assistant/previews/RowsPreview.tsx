"use client";

import type { TableColumn, TableRow } from "@weaver/core/tables/types";
import { columnTypeText, formatCellValue } from "~/lib/tables/presentation";
import { cn } from "~/lib/utils";
import { useShowAll } from "./ShowAll";

const COLLAPSED_ROWS = 20;
// A wide cell wraps instead of pushing the other columns out of sight.
const CELL = "w-max max-w-72 wrap-anywhere whitespace-pre-wrap";

/** Rows with all their cells. One element scrolls both ways, so that its bars stay in view. */
export function RowsPreview({
  columns,
  rows,
  change,
  documentTitles,
}: {
  columns: readonly TableColumn[];
  rows: readonly TableRow[];
  change?: "add" | "del";
  documentTitles?: ReadonlyMap<string, string>;
}) {
  const { shown, showAll } = useShowAll(
    rows,
    COLLAPSED_ROWS,
    `${change === "add" ? "added " : change === "del" ? "removed " : ""}rows`,
  );

  return (
    <>
      <div className="scrollarea max-h-80 overflow-auto">
        <table className="min-w-full border-collapse text-left text-[12px]">
          <thead className="bg-surface-2 sticky top-0">
            <tr>
              {columns.map((column) => (
                <th
                  key={column.id}
                  scope="col"
                  className="text-text px-2 py-1 align-top font-medium"
                >
                  <div className={CELL}>
                    {column.name}{" "}
                    <span className="text-text-muted font-normal">
                      ({columnTypeText(column)})
                    </span>
                  </div>
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {shown.map((row) => (
              <tr
                key={row.id}
                data-row-type={change}
                className={cn(
                  "border-line-faint border-t",
                  change === "add" && "bg-approved-bg",
                  change === "del" && "bg-danger-bg",
                )}
              >
                {columns.map((column) => {
                  const value = row.cells[column.id];
                  return (
                    <td
                      key={column.id}
                      className="text-text px-2 py-1 align-top"
                    >
                      {value === undefined ? null : (
                        <div className={CELL}>
                          {formatCellValue(value, column, documentTitles)}
                        </div>
                      )}
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {showAll}
    </>
  );
}
