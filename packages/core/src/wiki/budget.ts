import type { JSONContent } from "@tiptap/core";
import type { Edit, PatchAction } from "../documents/patch";
import { parseDocumentBody } from "../editor/markdown";

export type BudgetDelta = { grossCharsChanged: number; charsAdded: number };

export type BudgetDecision =
  { allowed: true } | { allowed: false; code: string; message: string };

export const WIKI_NON_OWNED_LIMITS = {
  findChars: 500,
  grossPerPage: 2_000,
  addedPerPage: 10_000,
  grossPerRun: 20_000,
  addedPerRun: 50_000,
} as const;

export const WIKI_BUDGET_REFUSALS_STOP_RUN = 3;
export const MAX_WIKI_OPERATION_N = 9_999;

/** Gross is what an edit replaces or removes, so a same-length rewrite counts in full. */
export function measurePatch(edits: readonly Edit[]): BudgetDelta {
  let grossCharsChanged = 0;
  let charsAdded = 0;
  for (const edit of edits) {
    grossCharsChanged += edit.end - edit.start;
    charsAdded += edit.text.length;
  }
  return { grossCharsChanged, charsAdded };
}

type Line = { key: string; chars: number };

const TEXT_BLOCKS = new Set(["paragraph", "heading", "codeBlock"]);

/** The lines a reader sees, each keyed by the blocks around it and its formatting. */
function shownLines(content: JSONContent): Line[] {
  const lines: Line[] = [];
  let parts: unknown[] = [];
  let chars = 0;
  const endLine = (around: string) => {
    if (chars > 0) lines.push({ key: around + JSON.stringify(parts), chars });
    parts = [];
    chars = 0;
  };
  const visit = (node: JSONContent, around: string, inText: boolean) => {
    if (node.content) {
      // Only the kind of a block counts: its other attributes sit on lines of their own.
      const within = `${around}/${node.type}${node.attrs?.level ?? ""}`;
      for (const child of node.content)
        visit(child, within, TEXT_BLOCKS.has(node.type!));
      endLine(within);
      return;
    }
    const { source, ...attrs } = node.attrs ?? {};
    const text = node.text ?? (typeof source === "string" ? source : "");
    for (const [index, piece] of text.split("\n").entries()) {
      if (index > 0 || node.type === "hardBreak") endLine(around);
      const words = Object.values(attrs).filter((it) => typeof it === "string");
      chars += piece.length + words.join("").length;
      if (piece || words.length)
        parts.push([node.type, piece, node.marks, attrs]);
    }
    if (!inText) endLine(around);
  };
  visit(content, "", false);
  return lines;
}

function missingChars(before: Line[], after: Line[]): number {
  const left = new Map<string, number>();
  for (const { key } of after) left.set(key, (left.get(key) ?? 0) + 1);
  let chars = 0;
  for (const line of before) {
    const count = left.get(line.key) ?? 0;
    if (count > 0) left.set(line.key, count - 1);
    else chars += line.chars;
  }
  return chars;
}

/**
 * The characters whose formatting a patch changes outside the lines it edits,
 * as a comment or code fence does that never closes.
 */
export function measureReformatted(before: string, after: string): number {
  const written = (markdown: string) =>
    markdown.split("\n").map((line) => ({ key: line, chars: line.length }));
  const shown = (markdown: string) => shownLines(parseDocumentBody(markdown));
  return Math.max(
    0,
    missingChars(shown(before), shown(after)) -
      missingChars(written(before), written(after)),
  );
}

export function measureCreate(markdown: string): BudgetDelta {
  return { grossCharsChanged: 0, charsAdded: markdown.length };
}

function refuse(code: string, message: string): BudgetDecision {
  return { allowed: false, code, message };
}

/** Shape limits on a page the agent does not own, before any counting. */
export function checkNonOwnedActions(
  actions: readonly PatchAction[],
): BudgetDecision {
  for (const action of actions) {
    if (
      action.action === "remove_section" ||
      action.action === "replace_section_body"
    )
      return refuse(
        "SECTION_ACTION_NOT_OWNED",
        `${action.action} is only available on pages the agent owns; patch this page with replace_text or an insert`,
      );
    if (action.action !== "replace_text") continue;
    if (action.find.length > WIKI_NON_OWNED_LIMITS.findChars)
      return refuse(
        "FIND_TOO_LONG",
        `find may be at most ${WIKI_NON_OWNED_LIMITS.findChars} characters on a page the agent does not own`,
      );
    if ((action.expectedMatches ?? 1) !== 1)
      return refuse(
        "EXPECTED_MATCHES",
        "expectedMatches must be 1 on a page the agent does not own",
      );
  }
  return { allowed: true };
}

/** Owned pages are unlimited here; the page and run counters hold non-owned writes only. */
export function checkBudget(input: {
  owned: boolean;
  page: BudgetDelta;
  run: BudgetDelta;
  delta: BudgetDelta;
}): BudgetDecision {
  if (input.owned) return { allowed: true };
  const { page, run, delta } = input;
  const limits = WIKI_NON_OWNED_LIMITS;
  if (page.grossCharsChanged + delta.grossCharsChanged > limits.grossPerPage)
    return refuse(
      "PAGE_GROSS_BUDGET",
      `This would replace more than ${limits.grossPerPage} existing characters on a page the agent does not own in this run`,
    );
  if (page.charsAdded + delta.charsAdded > limits.addedPerPage)
    return refuse(
      "PAGE_ADDED_BUDGET",
      `This would add more than ${limits.addedPerPage} characters to a page the agent does not own in this run`,
    );
  if (run.grossCharsChanged + delta.grossCharsChanged > limits.grossPerRun)
    return refuse(
      "RUN_GROSS_BUDGET",
      `This would replace more than ${limits.grossPerRun} existing characters across pages the agent does not own in this run`,
    );
  if (run.charsAdded + delta.charsAdded > limits.addedPerRun)
    return refuse(
      "RUN_ADDED_BUDGET",
      `This would add more than ${limits.addedPerRun} characters across pages the agent does not own in this run`,
    );
  return { allowed: true };
}

export function formatWikiOperationId(
  prefix: "wiki-run" | "wiki-revert",
  runId: string,
  n: number,
): string {
  if (!Number.isInteger(n) || n < 1 || n > MAX_WIKI_OPERATION_N)
    throw new RangeError("wiki operation number out of range");
  return `${prefix}:${runId}:${String(n).padStart(4, "0")}`;
}
