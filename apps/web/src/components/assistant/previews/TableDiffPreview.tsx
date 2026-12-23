"use client";

import type { ReactNode } from "react";
import {
  counted,
  hiddenNote,
  type ParsedPreview,
} from "~/lib/assistant/proposalPreview";
import {
  columnsBefore,
  presentCellChanges,
  presentTableDiff,
} from "~/lib/tables/presentation";
import { cn } from "~/lib/utils";
import { RowsPreview } from "./RowsPreview";
import { useShowAll } from "./ShowAll";

const COLLAPSED_CELLS = 50;
const MAX_INLINE_CHARS = 80;

function Section({
  heading,
  children,
}: {
  heading: string;
  children: ReactNode;
}) {
  return (
    <section>
      <h4 className="text-text-2 bg-surface-2 m-0 px-2 py-1 text-[11px] font-semibold">
        {heading}
      </h4>
      {children}
    </section>
  );
}

function CellChanges({
  changes,
}: {
  changes: ReturnType<typeof presentCellChanges>;
}) {
  const { shown, showAll } = useShowAll(
    changes,
    COLLAPSED_CELLS,
    "changed cells",
  );
  return (
    <>
      <ul className="scrollarea m-0 max-h-80 list-none overflow-auto p-0">
        {shown.map(({ label, from, to }, index) => {
          const isBlock = [from, to].some(
            (text) => text.length > MAX_INLINE_CHARS || text.includes("\n"),
          );
          const value = cn(
            "text-text rounded-sm px-1 wrap-anywhere whitespace-pre-wrap no-underline",
            isBlock && "mt-0.5 block",
          );
          return (
            <li key={index} className="text-text-2 px-2 py-0.5 wrap-anywhere">
              {label}: <del className={cn(value, "bg-danger-bg")}>{from}</del>
              {isBlock ? null : " → "}
              <ins className={cn(value, "bg-approved-bg")}>{to}</ins>
            </li>
          );
        })}
      </ul>
      {showAll}
    </>
  );
}

/**
 * Title, columns and order read in the same words as in the version comparison
 * (TableDiff.tsx). Rows and cells show everything that gets written.
 */
export function TableDiffPreview({
  preview,
  documentTitles,
}: {
  preview: Extract<ParsedPreview, { kind: "table-diff" }>;
  documentTitles?: ReadonlyMap<string, string>;
}) {
  const { diff, columns, previousColumns, addedRows, removedRows } = preview;
  const outline = presentTableDiff(
    { ...diff, addedRows: [], removedRows: [], changedCells: [] },
    columns,
    previousColumns,
  );
  const cells = presentCellChanges(
    diff,
    columns,
    previousColumns,
    documentTitles,
  );
  const isEmpty =
    outline.length + addedRows.length + removedRows.length + cells.length === 0;
  if (isEmpty && hiddenNote(preview)) return null;

  return (
    <div className="border-line bg-surface divide-line-faint divide-y overflow-hidden rounded-md border text-[12px]">
      {isEmpty ? (
        <p className="text-text-muted m-0 px-2 py-1.5">No table changes</p>
      ) : null}
      {outline.map((section) => (
        <Section key={section.kind} heading={section.heading}>
          <ul className="scrollarea m-0 max-h-80 list-none overflow-auto p-0">
            {section.items.map((item, index) => (
              <li key={index} className="text-text-2 px-2 py-0.5 wrap-anywhere">
                {item}
              </li>
            ))}
          </ul>
        </Section>
      ))}
      {addedRows.length > 0 ? (
        <Section heading={counted(addedRows.length, "added row")}>
          <RowsPreview
            change="add"
            columns={columns}
            rows={addedRows}
            documentTitles={documentTitles}
          />
        </Section>
      ) : null}
      {removedRows.length > 0 ? (
        <Section heading={counted(removedRows.length, "removed row")}>
          <RowsPreview
            change="del"
            columns={columnsBefore(diff, columns, previousColumns)}
            rows={removedRows}
            documentTitles={documentTitles}
          />
        </Section>
      ) : null}
      {cells.length > 0 ? (
        <Section heading={counted(cells.length, "changed cell")}>
          <CellChanges changes={cells} />
        </Section>
      ) : null}
    </div>
  );
}
