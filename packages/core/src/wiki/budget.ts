import type { JSONContent } from "@tiptap/core";
import type { Edit, PatchAction } from "../documents/patch";
import { markdownBlocks, parseDocumentBody } from "../editor/markdown";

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

type Words = Map<string, number>;

const WORDS = new Intl.Segmenter("en", { granularity: "word" });

function countWord(words: Words, word: string) {
  words.set(word, (words.get(word) ?? 0) + 1);
}

/** The words a reader sees, grouped by the blocks around them and their formatting. */
function shownWords(markdown: string): Map<string, Words> {
  const groups = new Map<string, Words>();
  const add = (look: string, text: string) => {
    const words = groups.get(look) ?? new Map<string, number>();
    groups.set(look, words);
    for (const { segment } of WORDS.segment(text))
      if (segment.trim()) countWord(words, segment);
  };
  const visit = (node: JSONContent, around: string) => {
    if (node.text) add(around + JSON.stringify(node.marks ?? []), node.text);
    const within = `${around}/${node.type}${node.attrs?.level ?? ""}`;
    for (const child of node.content ?? []) visit(child, within);
    if (node.content) return;
    for (const [name, value] of Object.entries(node.attrs ?? {}))
      if (typeof value === "string") add(`${within} ${name}`, value);
  };
  visit(parseDocumentBody(markdown), "");
  return groups;
}

/** The words that edits replace or cut. */
function editedWords(markdown: string, edits: readonly Edit[]): Words {
  const words: Words = new Map();
  for (const { index, segment } of WORDS.segment(markdown))
    if (edits.some((it) => index < it.end && index + segment.length > it.start))
      countWord(words, segment);
  return words;
}

/** The source of the blocks that no edit touches and that are still no blocks of their own any more. */
function lostBlocks(
  before: string,
  after: string,
  edits: readonly Edit[],
): string {
  const left = new Map<string, number>();
  const lists: string[] = [];
  for (const { type, raw } of markdownBlocks(after)) {
    const block = `${type} ${raw.trim()}`;
    left.set(block, (left.get(block) ?? 0) + 1);
    if (/list$/i.test(type)) lists.push(raw);
  }
  const lost: string[] = [];
  let end = 0;
  for (const { type, raw } of markdownBlocks(before)) {
    const start = end;
    end += raw.length;
    const text = raw.trim();
    const count = left.get(`${type} ${text}`) ?? 0;
    left.set(`${type} ${text}`, count - 1);
    if (!text || count > 0) continue;
    if (edits.some((edit) => edit.start <= end && edit.end >= start)) continue;
    // A new item above a list continues it.
    if (/list$/i.test(type) && lists.some((list) => list.includes(text)))
      continue;
    lost.push(text);
  }
  return lost.join("\n\n");
}

/**
 * Counts what loses its formatting or its block outside the edits as replaced
 * too: a comment or code fence that never closes flattens the rest of the page.
 */
export function measurePagePatch(
  before: string,
  after: string,
  edits: readonly Edit[],
): BudgetDelta {
  const delta = measurePatch(edits);
  const edited = editedWords(before, edits);
  const shown = shownWords(after);
  const lost = shownWords(lostBlocks(before, after, edits));
  for (const [look, words] of shownWords(before))
    for (const [word, count] of words) {
      const joined = lost.get(look)?.get(word) ?? 0;
      const kept = shown.get(look)?.get(word) ?? 0;
      const gone = Math.max(0, count - joined - kept);
      const known = Math.min(gone, edited.get(word) ?? 0);
      if (known > 0) edited.set(word, edited.get(word)! - known);
      delta.grossCharsChanged += (joined + gone - known) * word.length;
    }
  return delta;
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
