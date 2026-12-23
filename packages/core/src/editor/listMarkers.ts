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
  return { ...marker, indent, contentIndent, content };
}

/** Whether the item could as well be text: a list with letters that starts with neither `a` nor `i`. */
export const isLateStart = ({ type, number }: Marker): boolean =>
  !!type && number > 1;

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
