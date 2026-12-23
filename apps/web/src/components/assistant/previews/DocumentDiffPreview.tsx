"use client";

import type { PreviewLine } from "@weaver/core/assistant/proposalPreview";
import { changedLines, counted } from "~/lib/assistant/proposalPreview";
import { cn } from "~/lib/utils";
import { useShowAll } from "./ShowAll";

const COLLAPSED_LINES = 40;

function gapText(gap: Extract<PreviewLine, { type: "skip" }>): string {
  if (gap.skipped === "same")
    return [counted(gap.count, "unchanged line"), gap.heading]
      .filter(Boolean)
      .join(" · ");
  const kind = gap.skipped === "add" ? "added" : "removed";
  return `${counted(gap.count, `more ${kind} line`)} ${gap.count === 1 ? "is" : "are"} not shown`;
}

/** A panel-width echo of DocumentDiff.tsx's InlineDiff, bounded for a card. */
export function DocumentDiffPreview({
  lines,
  truncated,
}: {
  lines: readonly PreviewLine[];
  truncated: boolean;
}) {
  const { shown, showAll } = useShowAll(lines, COLLAPSED_LINES, "lines");
  const added = changedLines(lines, "add");
  const removed = changedLines(lines, "del");

  return (
    <div className="border-line bg-surface overflow-hidden rounded-md border">
      {added + removed > 0 ? (
        <p className="text-text-2 bg-surface-2 m-0 px-2 py-1 text-[11px] font-semibold">
          {[
            added > 0 && counted(added, "added line"),
            removed > 0 && counted(removed, "removed line"),
          ]
            .filter(Boolean)
            .join(" · ")}
        </p>
      ) : null}
      {lines.length === 0 && !truncated ? (
        <p className="text-text-muted m-0 px-2 py-1.5 text-[12px]">
          No text changes
        </p>
      ) : (
        <div className="scrollarea max-h-80 overflow-auto font-mono text-[12px]">
          {shown.map((line, index) =>
            line.type === "skip" ? (
              <p
                key={`${index}:${line.type}`}
                data-line-type={line.type}
                className={cn(
                  "bg-surface-2 text-text-muted m-0 px-2 py-0.5 wrap-anywhere",
                  line.skipped !== "same" && "bg-review-bg text-review",
                )}
              >
                {gapText(line)}
              </p>
            ) : (
              <div
                key={`${index}:${line.type}`}
                data-line-type={line.type}
                className={cn(
                  "grid grid-cols-[1.25rem_minmax(0,1fr)]",
                  line.type === "add" && "bg-approved-bg",
                  line.type === "del" && "bg-danger-bg",
                )}
              >
                <span
                  aria-hidden="true"
                  className={cn(
                    "border-line-faint text-text-muted border-r px-1 text-center select-none",
                    line.type === "add" && "text-approved",
                    line.type === "del" && "text-danger",
                  )}
                >
                  {line.type === "add" ? "+" : line.type === "del" ? "−" : " "}
                </span>
                <span className="text-text min-w-0 px-2 break-words whitespace-pre-wrap">
                  {line.text || " "}
                </span>
              </div>
            ),
          )}
        </div>
      )}
      {showAll}
    </div>
  );
}
