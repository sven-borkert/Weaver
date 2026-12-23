import type { JSONContent, RenderContext } from "@tiptap/core";
import { withoutEnd } from "../documents/textEnds";
import { INLINE_RULES } from "./boundedRules";
import { escapeEntities, REFERENCE } from "./entities";
import { readableStart, startsLetteredList } from "./listMarkers";

export function longestBacktickRun(text: string): number {
  let longest = 0;
  for (const match of text.matchAll(/`+/g)) {
    longest = Math.max(longest, match[0].length);
  }
  return longest;
}

export function codeFence(source: string): string {
  return "`".repeat(Math.max(3, longestBacktickRun(source) + 1));
}

const asReference = (sign: string) => `&#${sign.charCodeAt(0)};`;

/** `text` for a title or description, which may go over several lines but not over a blank one. */
const withoutBlankLines = (text: string): string =>
  text.replace(/\r|\n(?=[ \t]*[\r\n])/g, asReference);

/** `written` whose backticks open no code with one behind it: unless they come in pairs, they
 *  become character references. */
function withClosedTicks(written: string): string {
  const rest = written.replace(/(?<!`)(`+)(?!`)[^`]*(?<!`)\1(?!`)/g, "");
  return rest.includes("`") ? written.replace(/`/g, asReference) : written;
}

// CommonMark link destination: bare when unambiguous, otherwise <bracketed>.
export function linkDestination(url: string): string {
  // A backslash counts for itself unless it stands before punctuation or at the end.
  const target = escapeEntities(url.replace(/\\(?=[\p{P}\p{S}]|$)/gu, "\\\\"));
  let depth = 0;
  let bare = url !== "" && !/[\s<>\x00-\x1f]/.test(url);
  for (let index = 0; bare && index < target.length; index++) {
    const char = target[index];
    if (char === "\\") index++;
    else if (char === "(") depth++;
    else if (char === ")" && --depth < 0) bare = false;
  }
  if (bare && depth === 0) return withClosedTicks(target);
  const inBrackets = escapeEntities(url.replace(/[\\<>]/g, "\\$&"));
  return withClosedTicks(`<${inBrackets.replace(/[\r\n]/g, asReference)}>`);
}

/** What stands inside the brackets of a link, where neither a bracket nor a backtick may stay open. */
export function insideLink(written: string): string {
  const closed = withClosedTicks(written);
  const rest = closed.replace(/\[[^[\]]*\]/g, "");
  return /[[\]]/.test(rest) ? closed.replace(/[[\]]/g, asReference) : closed;
}

export function quotedTitle(title: string): string {
  const written = escapeEntities(title.replace(/[\\"]/g, "\\$&"));
  return ` "${withClosedTicks(withoutBlankLines(written))}"`;
}

/** `text` for the square brackets of a link or picture. */
export function labelText(text: string): string {
  const written = escapeEntities(text.replace(/[\\[\]]/g, "\\$&"));
  return withClosedTicks(withoutBlankLines(written));
}

type CodeAttrs = { fence: number; pad: boolean; segment?: number };

export const isCodeText = (node: JSONContent): boolean =>
  node.type === "text" &&
  (node.marks ?? []).some((mark) => mark.type === "code");

const otherMarks = (node: JSONContent): string =>
  JSON.stringify((node.marks ?? []).filter((mark) => mark.type !== "code"));

function stampCode(node: JSONContent, attrs: CodeAttrs): JSONContent {
  return {
    ...node,
    marks: node.marks!.map((mark) =>
      mark.type === "code"
        ? { ...mark, attrs: { ...mark.attrs, ...attrs } }
        : mark,
    ),
  };
}

function withoutCode(node: JSONContent): JSONContent {
  const { marks = [], ...rest } = node;
  const kept = marks.filter((mark) => mark.type !== "code");
  return kept.length ? { ...rest, marks: kept } : rest;
}

/** `content` without the marks named `type` on the white space at the ends of each run of text that has them. */
function trimMark(content: JSONContent[], type: string): JSONContent[] {
  const markOf = (node: JSONContent | undefined): string | undefined => {
    if (node?.type !== "text") return undefined;
    const mark = node.marks?.find((mark) => mark.type === type);
    return mark && JSON.stringify(mark);
  };
  const trimmed: JSONContent[] = [];
  for (let start = 0; start < content.length;) {
    const mark = markOf(content[start]);
    let end = start + 1;
    while (mark && markOf(content[end]) === mark) end++;
    if (!mark) trimmed.push(content[start]!);
    else trimmed.push(...trimRun(content.slice(start, end), type));
    start = end;
  }
  return trimmed;
}

function trimRun(run: JSONContent[], type: string): JSONContent[] {
  const plain = (node: JSONContent, text: string): JSONContent => {
    const marks = node.marks!.filter((mark) => mark.type !== type);
    const { marks: _marks, ...rest } = node;
    return { ...rest, ...(marks.length > 0 ? { marks } : {}), text };
  };
  let first = 0;
  let last = run.length - 1;
  while (first <= last && isBlank(run[first]!)) first++;
  while (last > first && isBlank(run[last]!)) last--;
  return run.flatMap((node, index) => {
    const { text = "" } = node;
    if (index < first || index > last) return [plain(node, text)];
    const from = index === first ? text.length - text.trimStart().length : 0;
    const to = index === last ? text.trimEnd().length : text.length;
    return [
      ...(from > 0 ? [plain(node, text.slice(0, from))] : []),
      { ...node, text: text.slice(from, to) },
      ...(to < text.length ? [plain(node, text.slice(to))] : []),
    ];
  });
}

const isBlank = ({ type, text }: JSONContent): boolean =>
  type === "hardBreak" || (type === "text" && !text?.trim());

/** Whether a blank line is written above `block` in a list item. */
const isSetApart = ({ type, attrs }: JSONContent): boolean =>
  type === "paragraph" ||
  type === "table" ||
  (type === "image" && attrs?.width != null);

/** `node` with lists that start with a marker the reader knows, and with a sign in each blank
 *  paragraph an item starts with above a blank line, which would end the item otherwise. */
export function withItemStarts(node: JSONContent): JSONContent {
  if (!node.content) return node;
  const content = node.content.map(withItemStarts);
  if (node.type === "orderedList")
    return { ...node, attrs: readableStart(node.attrs), content };
  const [first, second] = content;
  if (
    /^(?:list|task)Item$/.test(node.type ?? "") &&
    first?.type === "paragraph" &&
    (first.content ?? []).every(isBlank) &&
    second &&
    isSetApart(second)
  )
    content[0] = { ...first, content: [{ type: "text", text: "\u00a0" }] };
  return { ...node, content };
}

/** `node` without marks where Markdown cannot write them: on line breaks and on
 *  white space beside anything that does not have the same mark. */
export function withPlainEdges(node: JSONContent): JSONContent {
  if (!node.content) return node;
  let content = node.content.map((child): JSONContent => {
    if (child.type !== "hardBreak" || !child.marks)
      return withPlainEdges(child);
    const { marks: _marks, ...rest } = child;
    return rest;
  });
  const types = new Set<string>();
  for (const { marks = [] } of content)
    for (const { type } of marks) types.add(type);
  // Where code ends depends on the other marks; see `withInlineCodeFences`.
  types.delete("code");
  for (const type of types) content = trimMark(content, type);
  return { ...node, content };
}

const linkOf = (node: JSONContent | undefined): string | undefined =>
  JSON.stringify(node?.marks?.find(({ type }) => type === "link"));

/** `text` as code between runs of `fence` backticks; `pad` keeps them apart from its own. */
export function codeSpan(text: string, fence: number, pad: boolean): string {
  const ticks = "`".repeat(fence);
  return pad ? `${ticks} ${text} ${ticks}` : `${ticks}${text}${ticks}`;
}

/** Whether the reader finds the end of a link that holds `code` with `next` behind it. */
function isReadableInLink(code: string, next: string): boolean {
  const link = `[${code}${next}](a)`;
  return INLINE_RULES.link.exec(link)?.[0] === link;
}

// Mark renderers never see their text, so the fence travels on transient attrs.
export function withInlineCodeFences(node: JSONContent): JSONContent {
  if (!node.content) return node;
  const content = node.content.map((child): JSONContent =>
    isCodeText(child)
      ? // Code in a line has no line breaks; a line of it could start a block.
        { ...child, text: child.text?.replace(/\n/g, " ") }
      : withInlineCodeFences(child),
  );
  let segment = 0;
  for (let start = 0; start < content.length; start++) {
    if (!isCodeText(content[start]!)) {
      segment = 0;
      continue;
    }
    const marks = otherMarks(content[start]!);
    let end = start;
    while (
      end + 1 < content.length &&
      isCodeText(content[end + 1]!) &&
      otherMarks(content[end + 1]!) === marks
    )
      end++;
    const text = content
      .slice(start, end + 1)
      .map((child) => child.text ?? "")
      .join("");
    const run = longestBacktickRun(text);
    const inner = text.trim();
    const pad = inner.startsWith("`") || inner.endsWith("`");
    const link = linkOf(content[start]);
    const isLastInLink =
      content[start]!.marks!.length === 2 && linkOf(content[end + 1]) !== link;
    const isUnreadable =
      run > 0 &&
      !!link &&
      !isReadableInLink(codeSpan(inner, run + 1, pad), isLastInLink ? "" : ".");
    if (inner === "" || isUnreadable) {
      // An all-whitespace span would serialize as literal backticks.
      for (let index = start; index <= end; index++)
        content[index] = withoutCode(content[index]!);
      start = end;
      continue;
    }
    // A span cannot contain other marks' delimiters, so each mark change starts a new span.
    const adjoinsCode =
      segment > 0 ||
      (end + 1 < content.length && isCodeText(content[end + 1]!));
    if (run > 0 || pad || adjoinsCode) {
      const attrs: CodeAttrs = { fence: run + 1, pad };
      if (adjoinsCode) attrs.segment = segment;
      for (let index = start; index <= end; index++)
        content[index] = stampCode(content[index]!, attrs);
    }
    segment++;
    start = end;
  }
  return { ...node, content: trimMark(content, "code") };
}

// GFM splits table rows on unescaped pipes; the parser restores `\|` in cells.
export function escapeCellPipes(rendered: string): string {
  return rendered.replace(/\|/g, "\\|");
}

function escapeLineStart(line: string, continuation: boolean): string {
  // The first line of a paragraph never gets indented-code whitespace.
  const value = continuation
    ? line
    : line.replace(/^[ \t]+/, (ws) =>
        ws.includes("\t") || ws.length > 3 ? "   " : ws,
      );
  if (/^ {0,3}#{1,6}(?:\s|$)/.test(value))
    return value.replace(/^( {0,3})#/, "$1\\#");
  // A `#` line ends a list item's lazy continuation even without a space.
  if (continuation && /^ {0,3}#/.test(value))
    return value.replace(/^( {0,3})#/, "$1\\#");
  if (/^ {0,3}(?:-[ \t]*){3,}$/.test(value))
    return value.replace(/^( {0,3})-/, "$1\\-");
  if (/^ {0,3}[-+](?:\s|$)/.test(value))
    return value.replace(/^( {0,3})([-+])/, "$1\\$2");
  if (/^ {0,3}\d{1,9}[.)](?:\s|$)/.test(value) || startsLetteredList(value))
    return value.replace(/[.)]/, "\\$&");
  // Below another line, `=` or `-` would make it a heading and `-|-` the head of a table.
  if (
    continuation &&
    /^ {0,3}(?:=+[ \t]*|(?=[^-]*-)[|:-][-|: \t]*)$/.test(value)
  )
    return value.replace(/[=:-]/, "\\$&");
  if (/^ {0,3}>/.test(value)) return value.replace(/^( {0,3})>/, "$1\\>");
  // Two of them would start a formula block that ends lines below.
  if (/^ {0,3}\$\$/.test(value)) return value.replace("$", () => "\\$");
  return value;
}

/** `rendered` in the one line a heading has; number signs at its end would not count as text. */
export function headingLine(rendered: string): string {
  return rendered
    .replace(/ {2}\n/g, "<br>")
    .replace(/\n/g, " ")
    .replace(/(\s)(#+\s*)$/, "$1\\$2");
}

// The manager entity-encodes `<`/`>`; keep them literal unless `<` could open a tag or autolink.
// GFM autolinks would swallow a literal `>`, so URL-like words stay encoded.
export function literalAngleBrackets(encoded: string): string {
  return encoded.replace(/\S+/g, (word) =>
    /:\/\/|www\.|@/i.test(word)
      ? word
      : word.replace(/&gt;/g, ">").replace(/&lt;(?![A-Za-z/!?]|$)/g, "<"),
  );
}

const LITERAL_AMPERSAND_RE = new RegExp(`&amp;(?!${REFERENCE})`, "g");

// The manager entity-encodes every `&`; only one that would start an entity
// reference (`&name;`, `&#123;`, `&#x1F;`) needs it, so keep the rest literal.
export function literalAmpersands(encoded: string): string {
  return encoded.replace(LITERAL_AMPERSAND_RE, "&");
}

// Weaver reads a footnote as text; escaping it would break it for other Markdown readers.
export function literalFootnotes(encoded: string): string {
  return encoded.replace(
    /\\\[\^([\p{L}\p{N}]+(?:(?:[-.]|\\_)[\p{L}\p{N}]+)*)\\\](?![([])/gu,
    (_match, label: string) => `[^${label.replace(/\\_/g, "_")}]`,
  );
}

/** `line` with the no-break spaces at its edges written out; readers drop them like plain ones. */
function keepEdgeSpaces(line: string): string {
  if (!line.includes("\u00a0")) return line;
  const start = line.length - line.trimStart().length;
  const end = Math.max(start, line.trimEnd().length);
  const written = (space: string) => space.replaceAll("\u00a0", "&nbsp;");
  return (
    written(line.slice(0, start)) +
    line.slice(start, end) +
    written(line.slice(end))
  );
}

const isBlankLine = (line: string | undefined) => /^[ \t]*$/.test(line ?? "");

// Rendered paragraph text whose line start would open a block construct on re-parse.
export function escapeBlockStarts(rendered: string): string {
  const lines = rendered.split("\n");
  let last = lines.length - 1;
  while (last > 0 && isBlankLine(lines[last])) last--;
  return lines
    .map((line, index) => {
      const isBlank = isBlankLine(line);
      const text = isBlank
        ? line
        : escapeLineStart(keepEdgeSpaces(line), index > 0);
      if (index === lines.length - 1) return text;
      // A blank line would end the paragraph, so line breaks in a row are tags.
      return index < last && (isBlank || isBlankLine(lines[index + 1]))
        ? `${text.replace(/ {2}$/, "")}<br>`
        : `${text}\n`;
    })
    .join("");
}

// A line break here would reach the cell as `<br>` in the middle of the picture's Markdown.
const oneLine = (value: unknown): unknown =>
  typeof value === "string" ? value.replace(/\s+/g, " ") : value;

function inlineRuns(
  block: JSONContent,
  isInline: (type: string) => boolean,
): JSONContent[][] {
  if (block.type === "mathBlock")
    return [[{ type: "inlineMath", attrs: block.attrs }]];
  if (block.type === "image") {
    const { alt, title } = block.attrs ?? {};
    const attrs = { ...block.attrs, alt: oneLine(alt), title: oneLine(title) };
    return [[{ ...block, attrs }]];
  }
  if (!block.content) return block.type === "paragraph" ? [[]] : [];
  if (block.content.every((child) => isInline(child.type ?? "")))
    return [block.content];
  return block.content.flatMap((child) =>
    isInline(child.type ?? "") ? [[child]] : inlineRuns(child, isInline),
  );
}

/** `run` with a hard break for each `lineBreak` in its texts. */
const withHardBreaks = (run: JSONContent[], lineBreak: RegExp): JSONContent[] =>
  run.flatMap((node) =>
    node.type === "text" && node.text?.includes("\n")
      ? node.text
          .split(lineBreak)
          .flatMap((text, index) => [
            ...(index > 0 ? [{ type: "hardBreak" }] : []),
            ...(text ? [{ ...node, text }] : []),
          ])
      : [node],
  );

/** `content` without the spaces beside its line breaks, which a cell drops; signs next to them
 *  must be escaped as they will stand there. */
function withoutSpacesAtBreaks(content: JSONContent[]): JSONContent[] {
  const kept: JSONContent[] = [];
  for (const node of content) {
    if (node.type === "hardBreak")
      while (kept.at(-1)?.type === "text") {
        const last = kept.pop()!;
        const text = withoutEnd(last.text!, " \t");
        if (!text) continue;
        kept.push({ ...last, text });
        break;
      }
    const isBelow = kept.at(-1)?.type === "hardBreak";
    const text = isBelow ? node.text?.replace(/^[ \t]+/, "") : node.text;
    if (node.type !== "text") kept.push(node);
    else if (text) kept.push({ ...node, text });
  }
  return kept;
}

// Markdown cells hold one line of inline content; blocks become hard breaks.
export function flattenTableCells(
  node: JSONContent,
  isInline: (type: string) => boolean,
): JSONContent {
  if (!node.content) return node;
  if (node.type === "tableCell" || node.type === "tableHeader") {
    const [only, ...rest] = node.content;
    const isParagraph = rest.length === 0 && only?.type === "paragraph";
    const content = isParagraph
      ? (only.content ?? [])
      : inlineRuns(node, isInline).flatMap((run, index) =>
          index === 0 ? run : [{ type: "hardBreak" }, ...run],
        );
    const paragraph = isParagraph ? only : { type: "paragraph" };
    return {
      ...node,
      content: [
        {
          ...paragraph,
          content: withoutSpacesAtBreaks(withHardBreaks(content, /\n/)),
        },
      ],
    };
  }
  return {
    ...node,
    content: node.content.map((child) => flattenTableCells(child, isInline)),
  };
}

const BLANK_LINE_BREAK_RE = /\n(?=[ \t]*\n)|\n(?<=\n[ \t]*\n)/;

/** `node` with the line breaks in its texts as they come back from a save: blank lines in a
 *  paragraph as hard breaks, and a heading in one line. */
export function withReadableLines(node: JSONContent): JSONContent {
  const { type, content } = node;
  if (!content || type === "codeBlock") return node;
  if (type === "paragraph")
    return { ...node, content: withHardBreaks(content, BLANK_LINE_BREAK_RE) };
  if (type !== "heading")
    return { ...node, content: content.map(withReadableLines) };
  const line = content.map((child) =>
    child.text ? { ...child, text: child.text.replace(/\n/g, " ") } : child,
  );
  return { ...node, content: line };
}

/** The blank line that keeps a block in a list item out of the list or quote right above it. */
export const lineBelowNested = ({
  parentType,
  previousNode,
}: RenderContext): string =>
  /^(?:list|task)Item$/.test(parentType ?? "") &&
  /^(?:\w+List|blockquote|callout)$/.test(previousNode?.type ?? "")
    ? "\n"
    : "";
