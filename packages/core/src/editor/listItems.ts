import type { MarkdownToken } from "@tiptap/core";
import { BLOCK_RULES } from "./boundedRules";
import { orderedItemHead, taskItemHead } from "./listMarkers";
import {
  dedent,
  indentOf,
  withoutBlankEnd,
  type SourceLines,
} from "./sourceLines";

/** What the paragraph writer puts for an empty paragraph. */
export const EMPTY_PARAGRAPH_RE = /^(?:&nbsp;|\u00a0)$/;

/** The first line of a list item: where it starts, where its content starts, and that content. */
type ItemHead = { indent: number; contentIndent: number; content: string };

type Item<Head> = {
  head: Head;
  raw: string;
  /** The paragraph it starts with. */
  text: string;
  /** The blocks below that paragraph, without the indentation of the item. */
  blocks: string;
};

const BLOCK_START_RE =
  /^\s*(?:#{1,6}(?:\s|$)|>|[-+*]\s|`{3,}[^`]*$|~~~|\$\$|(?:(?:_[ \t]*){3,}|(?:\*[ \t]*){3,})$)/;
const LIST_END_RE = /^\s*(?:(?:-[ \t]*){3,}$|\d+[.)]\s)/;
/** A picture; below an empty first line, Weaver writes one only below an empty paragraph. */
export const PICTURE_START_RE = /^\s*\[?!\[/;

/** Whether the indented `line` starts a block below `text`, the text of its item so far. */
function startsBlock(line: string, text: string[]): boolean {
  const item = orderedItemHead(line);
  return (
    BLOCK_START_RE.test(line) ||
    (!!item && !item.couldBeText) ||
    (PICTURE_START_RE.test(line) && text.length === 1 && !text[0])
  );
}

const endsList = (line: string): boolean =>
  BLOCK_START_RE.test(line) || LIST_END_RE.test(line);

/** The items of the list that starts with `first`, the head of the first of `lines`, and their source. */
export function readListItems<Head extends ItemHead>(
  lines: SourceLines,
  first: Head,
  readHead: (line: string, previous: Head) => Head | undefined,
  maxLinesToSecond = Infinity,
): { items: Item<Head>[]; raw: string } {
  const items: Item<Head>[] = [];
  let next: Head | undefined = first;
  let end = 0;
  for (let at = 1; next; at++) {
    const head: Head = next;
    const start = at - 1;
    const text = [head.content];
    const blocks: string[] = [];
    let blockIndent: number | undefined;
    next = undefined;
    end = at;
    for (; ; at++) {
      const line = lines.at(at);
      if (line === undefined) break;
      if (items.length === 0 && at > maxLinesToSecond) break;
      if (line.trim() === "") {
        blocks.push("");
        continue;
      }
      const indent = indentOf(line);
      const isIndented = indent > head.indent;
      if (!isIndented) {
        next = readHead(line, head);
        const isBelowBlank = end < at;
        if (next || isBelowBlank || endsList(line)) break;
      }
      if (blocks.length > 0 || (isIndented && startsBlock(line, text))) {
        // Weaver indents them by two columns, others by the width of the marker.
        blockIndent ??= Math.min(indent, head.contentIndent);
        blocks.push(dedent(line, blockIndent));
      } else text.push(dedent(line, head.contentIndent));
      end = at + 1;
    }
    const paragraph = text.join("\n").trim();
    items.push({
      head,
      raw: lines.between(start, end),
      text: EMPTY_PARAGRAPH_RE.test(paragraph) ? "" : paragraph,
      blocks: withoutBlankEnd(blocks.join("\n")).replace(/^\n+/, ""),
    });
  }
  return { items, raw: lines.between(0, end) };
}

/** The paragraph a list item starts with, even if its first line has no text. */
export const itemParagraph = (raw = "", tokens: MarkdownToken[] = []) => ({
  type: "paragraph",
  raw,
  tokens,
});

/** Whether `line`, with `end` behind it, continues a paragraph right above it. */
export const continuesParagraph = (line: string, end = "\n"): boolean =>
  BLOCK_RULES.paragraph.exec(`a\n${line}${end}`)![0].length > 2;

const BULLET_RE = /^ {0,3}([-+*])(?=[ \t]|$)/;
const FENCE_HEADING_OR_RULE =
  "`{3,}[^`]*$|~~~|#|(?:(?:-[ \\t]*){3,}|(?:_[ \\t]*){3,}|(?:\\*[ \\t]*){3,})$";
const NO_TEXT_RE = new RegExp(`^ {0,3}(?:${FENCE_HEADING_OR_RULE})`);
const RULE_RE = /^ {0,3}(?:(?:-[ \t]*){3,}|(?:_[ \t]*){3,}|(?:\*[ \t]*){3,})$/;
const NEW_BLOCK_RE = new RegExp(
  `^ {0,3}(?:>|(?:[-+*]|\\d{1,9}[.)])(?:[ \\t]|$)|${FENCE_HEADING_OR_RULE})`,
);

/** Whether the unindented `line` starts a block of its own instead of continuing the text above it. */
const startsNewBlock = (line: string): boolean =>
  NEW_BLOCK_RE.test(line) ||
  (/^ {0,3}</.test(line) && !continuesParagraph(line));

const CODE_INDENT = 4;

/** The bullets `lines` start with, as marked reads them; but tabs stay in their text,
 *  and a task starts a list of its own. */
export function readBullets(
  lines: SourceLines,
): { raw: string; text: string }[] {
  const items: { raw: string; text: string }[] = [];
  const sign = BULLET_RE.exec(lines.at(0) ?? "")?.[1];
  for (let at = 0; ;) {
    const line = lines.at(at) ?? "";
    const head = BULLET_RE.exec(line);
    if (!head || head[1] !== sign || RULE_RE.test(line)) return items;
    if (items.length > 0 && taskItemHead(line)) return items;
    const width = head[0].length;
    const content = line.slice(width);
    const gap = indentOf(content, width);
    let isBlank = content.trim() === "";
    const indent = width + (isBlank || gap > CODE_INDENT ? 1 : gap);
    let last = isBlank ? "" : dedent(content, indent - width, width);
    const text = [last];
    const start = at++;
    // An item starts with at most one blank line.
    const isEmpty = isBlank && (lines.at(at) ?? "").trim() === "";
    if (isEmpty) at++;
    for (; !isEmpty; at++) {
      const next = lines.at(at);
      if (next === undefined) break;
      const isInside = indentOf(next) >= indent;
      const isNextBlank = next.trim() === "";
      if (!isInside && startsNewBlock(next)) break;
      if (isInside || isNextBlank) {
        last = dedent(next, indent);
        text.push(last);
      } else {
        const isText = indentOf(last) < CODE_INDENT && !NO_TEXT_RE.test(last);
        if (isBlank || !isText) break;
        last = next.trimStart();
        text.push(next);
      }
      isBlank = isNextBlank;
    }
    items.push({
      raw: `${lines.between(start, at)}\n`,
      text: withoutBlankEnd(text.join("\n")),
    });
  }
}
