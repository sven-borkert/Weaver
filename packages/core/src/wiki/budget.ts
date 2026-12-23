import type { JSONContent } from "@tiptap/core";
import { diffArrays } from "diff";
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

/** How often edits touch a word, and how often they replace all of it. */
type EditedWords = Map<string, { touched: number; whole: number }>;

const WORDS = new Intl.Segmenter("en", { granularity: "word" });

/** The words a reader sees, each behind the blocks around it and its formatting. */
function shownWords(markdown: string): string[] {
  const shown: string[] = [];
  const add = (look: string, text: string) => {
    for (const { segment } of WORDS.segment(text))
      if (segment.trim()) shown.push(`${look}\0${segment}`);
  };
  const visit = (node: JSONContent, around: string) => {
    if (node.text) add(around + JSON.stringify(node.marks ?? []), node.text);
    const within = `${around}/${node.type}${node.attrs?.level ?? ""}`;
    // A value says something else in another column.
    const isRow = node.type === "tableRow";
    node.content?.forEach((child, index) =>
      visit(child, isRow ? `${within}${index}` : within),
    );
    if (node.content) return;
    for (const [name, value] of Object.entries(node.attrs ?? {}))
      if (typeof value === "string") add(`${within} ${name}`, value);
  };
  visit(parseDocumentBody(markdown), "");
  return shown;
}

/** Bounds the comparison to about a second; a block with more changes counts in full. */
const MAX_COMPARED_CHANGES = 5_000;

/** Which words of `before` are in `after` too, in the same order. */
function keptInOrder(
  before: readonly string[],
  after: readonly string[],
): boolean[] {
  let found = 0;
  for (const word of after) if (word === before[found]) found++;
  if (found === before.length) return before.map(() => true);
  const kept = before.map(() => false);
  let start = 0;
  while (start < before.length && before[start] === after[start])
    kept[start++] = true;
  let end = before.length;
  let afterEnd = after.length;
  while (
    Math.min(end, afterEnd) > start &&
    before[end - 1] === after[afterEnd - 1]
  ) {
    kept[--end] = true;
    afterEnd--;
  }
  if (start === end) return kept;
  const rest = before.slice(start, end);
  const known = new Set(rest);
  const changes = diffArrays(
    rest,
    after.slice(start, afterEnd).filter((word) => known.has(word)),
    { maxEditLength: MAX_COMPARED_CHANGES },
  );
  let at = start;
  for (const { added, removed, count } of changes ?? []) {
    if (added) continue;
    if (!removed) kept.fill(true, at, at + count);
    at += count;
  }
  return kept;
}

/**
 * The length of the words shown before that are not shown the same way in the same order
 * any more, as far as the edits have not paid for it by replacing words.
 */
function lostLetters(
  before: readonly string[],
  after: readonly string[],
  edited: EditedWords,
): number {
  const kept = keptInOrder(before, after);
  let letters = 0;
  before.forEach((shown, index) => {
    if (kept[index]) return;
    const word = shown.slice(shown.indexOf("\0") + 1);
    const paid = edited.get(word);
    if (paid && paid.touched > 0) paid.touched--;
    else letters += word.length;
  });
  // A word that is written again, as in an item that moves, has been paid for as well.
  for (const [word, { touched, whole }] of edited)
    letters -= Math.min(touched, whole) * word.length;
  return Math.max(0, letters);
}

type Block = {
  type: string;
  raw: string;
  /** The source without the white space around it, and where that stands. */
  text: string;
  start: number;
  end: number;
};

/** The blocks of a page; each item of a list is one. */
function blocksOf(markdown: string): Block[] {
  const blocks: Block[] = [];
  let at = 0;
  for (const { type, raw, items = [raw] } of markdownBlocks(markdown)) {
    let itemAt = 0;
    for (const item of items) {
      // Blank lines between numbered items belong to none of them.
      itemAt = Math.max(itemAt, raw.indexOf(item, itemAt));
      const text = item.trim();
      const start = at + itemAt + item.length - item.trimStart().length;
      const end = start + text.length;
      if (text) blocks.push({ type, raw: item, text, start, end });
      itemAt += item.length;
    }
    at += raw.length;
  }
  return blocks;
}

/** The words of `block` that edits replace or cut. */
function editedWords(
  { text, start, end }: Block,
  edits: readonly Edit[],
): EditedWords {
  const words: EditedWords = new Map();
  const inside = edits.filter((edit) => edit.end > start && edit.start < end);
  if (inside.length === 0) return words;
  for (const { index, segment } of WORDS.segment(text)) {
    const from = start + index;
    const to = from + segment.length;
    const edit = inside.find((it) => from < it.end && to > it.start);
    if (!edit || !segment.trim()) continue;
    const { touched, whole } = words.get(segment) ?? { touched: 0, whole: 0 };
    const isWhole = edit.start <= from && edit.end >= to;
    words.set(segment, {
      touched: touched + 1,
      whole: whole + (isWhole ? 1 : 0),
    });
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
    after += before.slice(at, start) + text;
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
 * Counts what changes outside the edits as replaced too: words that lose their formatting
 * or their order, and all words of a block or list item that is joined with another one. A
 * comment or code fence that never closes does that to the rest of the page.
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
  const owners = newBlocks.map((): number[] => []);
  places.forEach((list, index) => {
    for (const place of list) owners[place]!.push(index);
  });
  /** Whether a list item goes on at `place`, with another one below its text. */
  const startsItem = (index: number, place: number) =>
    isList(blocks[index]!) &&
    isList(newBlocks[place]!) &&
    owners[place]![0] === index;
  const count = (block: Block, shown: string[]) => {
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
      (place) => owners[place]!.length > 1 && !startsItem(index, place),
    );
    if (isJoined) count(block, []);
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
