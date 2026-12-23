import { counted, type ParsedPreview } from "~/lib/assistant/proposalPreview";
import { RowsPreview } from "./RowsPreview";

/** A new or restored table with everything that gets written. */
export function TableCreatePreview({
  preview: { title, folder, columns, rowCount, sampleRows },
  documentTitles,
}: {
  preview: Extract<ParsedPreview, { kind: "table-create" }>;
  documentTitles?: ReadonlyMap<string, string>;
}) {
  return (
    <div className="border-line bg-surface overflow-hidden rounded-md border text-[12px]">
      {title === null || folder === null ? null : (
        <dl className="m-0 grid grid-cols-[auto_1fr] gap-x-2 gap-y-0.5 px-2 py-1.5">
          <dt className="text-text-muted">Title</dt>
          <dd className="m-0 font-medium wrap-anywhere">{title}</dd>
          <dt className="text-text-muted">Folder</dt>
          <dd className="m-0 font-mono break-all">
            {folder || "project root"}
          </dd>
        </dl>
      )}
      <RowsPreview
        columns={columns}
        rows={sampleRows}
        documentTitles={documentTitles}
      />
      <p className="text-text-muted border-line m-0 border-t px-2 py-1 text-[11px]">
        {sampleRows.length < rowCount
          ? `Showing ${sampleRows.length.toLocaleString("en-US")} of ${rowCount.toLocaleString("en-US")} rows`
          : counted(rowCount, "row")}
      </p>
    </div>
  );
}
