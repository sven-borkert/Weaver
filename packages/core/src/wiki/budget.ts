import type { JSONContent } from "@tiptap/core";
import type { Edit, PatchAction } from "../documents/patch";
import { withLineFeeds } from "../documents/text";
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

/** How many characters of the words shown before are not shown the same way any more, without edited words. */
function lostLetters(
  before: Map<string, Words>,
  after: Map<string, Words>,
  edited: Words,
): number {
  let letters = 0;
  for (const [look, words] of before)
    for (const [word, count] of words) {
      const gone = Math.max(0, count - (after.get(look)?.get(word) ?? 0));
      const known = Math.min(gone, edited.get(word) ?? 0);
      if (known > 0) edited.set(word, edited.get(word)! - known);
      letters += (gone - known) * word.length;
    }
  return letters;
}

type Block = {
  type: string;
  raw: string;
  /** The source without the white space around it, and where that stands. */
  text: string;
  start: number;
  end: number;
};

function blocksOf(markdown: string): Block[] {
  const blocks: Block[] = [];
  let at = 0;
  for (const { type, raw } of markdownBlocks(markdown)) {
    const text = raw.trim();
    const start = at + raw.length - raw.trimStart().length;
    if (text) blocks.push({ type, raw, text, start, end: start + text.length });
    at += raw.length;
  }
  return blocks;
}

/** The words of `block` that edits replace or cut. */
function editedWords(
  { text, start, end }: Block,
  edits: readonly Edit[],
): Words {
  const words: Words = new Map();
  const inside = edits.filter((edit) => edit.end > start && edit.start < end);
  if (inside.length === 0) return words;
  for (const { index, segment } of WORDS.segment(text)) {
    const at = start + index;
    if (inside.some((it) => at < it.end && at + segment.length > it.start))
      countWord(words, segment);
  }
  return words;
}

/** A part of the text that no edit touches, and how far the edits move it. */
type KeptPart = { start: number; end: number; shift: number };

function applyEdits(
  before: string,
  edits: readonly Edit[],
): { after: string; kept: KeptPart[] } {
  const kept: KeptPart[] = [];
  let after = "";
  let at = 0;
  for (const { start, end, text } of edits) {
    kept.push({ start: at, end: start, shift: after.length - at });
    // The reader takes other line ends for one character, which would move all that follows.
    const added =
      before[end] === "\n" && text.endsWith("\r") ? text.slice(0, -1) : text;
    after += before.slice(at, start) + withLineFeeds(added);
    at = end;
  }
  kept.push({ start: at, end: before.length, shift: after.length - at });
  return { after: after + before.slice(at), kept };
}

/** The blocks of `after`, by index, that hold what is left of each of `blocks`. */
function placesOf(
  before: string,
  blocks: readonly Block[],
  kept: readonly KeptPart[],
  after: readonly Block[],
): number[][] {
  let part = 0;
  let place = 0;
  return blocks.map((block) => {
    const places = new Set<number>();
    while (kept[part]!.end <= block.start && part < kept.length - 1) part++;
    for (let index = part; index < kept.length; index++) {
      const { shift, ...range } = kept[index]!;
      if (range.start >= block.end) break;
      const start = Math.max(range.start, block.start);
      const end = Math.min(range.end, block.end);
      if (!before.slice(start, end).trim()) continue;
      while (after[place] && after[place]!.end <= start + shift) place++;
      for (let at = place; after[at] && after[at]!.start < end + shift; at++)
        places.add(at);
    }
    return [...places];
  });
}

const isList = ({ type }: Block) => /list$/i.test(type);

/** The source of `blocks` without link definitions, which the page does not show. */
const visible = (blocks: readonly Block[]) =>
  blocks.map(({ type, raw }) => (type === "def" ? "" : raw)).join("\n\n");

/**
 * Counts what changes outside the edits as replaced too: words that lose their formatting,
 * and all words of a block that is joined with another one. A comment or code fence that
 * never closes does that to the rest of the page.
 */
export function measurePagePatch(
  before: string,
  edits: readonly Edit[],
): BudgetDelta {
  const delta = measurePatch(edits);
  const { after, kept } = applyEdits(before, edits);
  const blocks = blocksOf(before);
  const newBlocks = blocksOf(after);
  const places = placesOf(before, blocks, kept, newBlocks);
  const owners = newBlocks.map(() => 0);
  for (const place of places.flat()) owners[place]!++;
  const count = (block: Block, shown: Map<string, Words>) => {
    const edited = editedWords(block, edits);
    delta.grossCharsChanged += lostLetters(
      shownWords(block.raw),
      shown,
      edited,
    );
  };
  blocks.forEach((block, index) => {
    const here = places[index]!.map((place) => newBlocks[place]!);
    if (here.length === 0) return;
    const isJoined = places[index]!.some(
      (place) =>
        owners[place]! > 1 && !(isList(block) && isList(newBlocks[place]!)),
    );
    if (isJoined) count(block, new Map());
    else if (
      here.length > 1 ||
      here[0]!.type !== block.type ||
      here[0]!.text !== block.text
    )
      count(block, shownWords(visible(here)));
  });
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
