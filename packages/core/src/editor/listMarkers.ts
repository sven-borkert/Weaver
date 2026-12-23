import type { JSONContent } from "@tiptap/core";
import {
  detectMarkerType,
  getListMarker,
  markerToStart,
  ORDERED_LIST_MARKER_PATTERN,
} from "@tiptap/extension-list";
import { indentOf } from "./sourceLines";

// The reader of @tiptap/extension-list takes any short word before a dot for a marker, which a save then drops.

const ITEM_RE = new RegExp(
  `^([ \\t]*)(${ORDERED_LIST_MARKER_PATTERN})[.)](?:(\\s+)(\\S[^]*)?)?$`,
);
const MAX_FIRST_ROMAN = 39;

type Marker = { number: number; type: ReturnType<typeof detectMarkerType> };
export type OrderedItemHead = Marker & {
  indent: number;
  contentIndent: number;
  content: string;
  /** Whether the item could as well be text such as `B. Franklin`. */
  couldBeText: boolean;
};

/** What `marker` counts as at the start of a list: a number, one letter or a small roman numeral. */
function firstMarker(marker: string): Marker | undefined {
  // Roman numerals too, but no list starts at 50 or 100.
  if (/^[cdlm]$/i.test(marker))
    return { number: parseInt(marker, 36) - 9, type: marker < "a" ? "A" : "a" };
  const type = detectMarkerType(marker);
  const number = markerToStart(marker);
  if (/^(?:\d+|[a-z])$/i.test(marker)) return { number, type };
  return /^i$/i.test(type ?? "") && number <= MAX_FIRST_ROMAN
    ? { number, type }
    : undefined;
}

/** What `marker` counts as below `previous`, whose list it can only continue in order. */
function nextMarker(marker: string, previous: Marker): Marker | undefined {
  const { number, type } = previous;
  if (!type) return /^\d/.test(marker) ? firstMarker(marker) : undefined;
  return getListMarker(type, number) === `${marker}. `
    ? { number: number + 1, type }
    : undefined;
}

const isNext = (marker: Marker, previous: Marker): boolean =>
  !!marker.type || marker.number === previous.number + 1;

/** The item `line` starts, as the first one of a list or below `previous`. */
export function orderedItemHead(
  line: string,
  previous?: Marker,
): OrderedItemHead | undefined {
  const match = ITEM_RE.exec(line);
  if (!match) return undefined;
  const [, space = "", text = "", gap = "", content = ""] = match;
  const marker = previous ? nextMarker(text, previous) : firstMarker(text);
  if (!marker) return undefined;
  // Without a space behind it, only the next number of a list is no text: `in\n2024.`
  if (!gap && !(previous && isNext(marker, previous))) return undefined;
  const indent = indentOf(space);
  const gapWidth = content && gap.length <= 4 ? gap.length : 1;
  const contentIndent = indent + text.length + 1 + gapWidth;
  const couldBeText = isLateStart(marker) && gap.length < 2;
  return { ...marker, indent, contentIndent, content, couldBeText };
}

/** The places of the letters `i`, `v` and `x`, which `firstMarker` takes for numerals. */
const NUMERAL_LETTERS = new Map([
  [1, 9],
  [5, 22],
  [10, 24],
]);

/** `head` with its numeral read as the letter it is as well, if there is one. */
export function asLetter(head: OrderedItemHead): OrderedItemHead | undefined {
  const { number, type } = head;
  const place = /^i$/i.test(type ?? "") && NUMERAL_LETTERS.get(number);
  return place
    ? { ...head, number: place, type: type === "i" ? "a" : "A" }
    : undefined;
}

/** The start and type of a list as its first marker can tell them; `aa.` or `xl.` could be words. */
export function readableStart(attrs: JSONContent["attrs"]) {
  const { start = 1, type }: { start?: number; type?: string | null } =
    attrs ?? {};
  if (start < 1) return { ...attrs, start: 1 };
  const last = /^a$/i.test(type ?? "") ? 26 : MAX_FIRST_ROMAN;
  return start > last ? { ...attrs, type: null } : attrs;
}

/** Whether a list has letters but starts with neither `a` nor `i`. The writer puts two spaces
 *  behind its first marker, which tell it from text. */
export const isLateStart = ({ type, number }: Marker): boolean =>
  /^[ai]$/i.test(type ?? "") && number > 1;

/** Whether a line of text starts like the first item of a list with letters. */
export const startsLetteredList = (line: string): boolean =>
  !!orderedItemHead(line)?.type;

const TASK_ITEM_RE = /^([ \t]*)[-+*]\s+\[([ xX])\](?:\s+(\S[^]*)?)?$/;

/** The item of a checklist `line` starts. */
export function taskItemHead(line: string) {
  const match = TASK_ITEM_RE.exec(line);
  if (!match) return undefined;
  const [, space = "", mark = "", content = ""] = match;
  const indent = indentOf(space);
  const checked = mark !== " ";
  return { indent, contentIndent: indent + 2, content, checked };
}
