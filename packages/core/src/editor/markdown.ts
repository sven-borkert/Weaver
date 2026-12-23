import { getSchema, type JSONContent } from "@tiptap/core";
import type { MarkdownToken } from "@tiptap/core";
import type { Tokens } from "marked";
import { MarkdownManager } from "@tiptap/markdown";
import { classifyImageSrc } from "../documents/images";
import { replaceNull } from "../documents/text";
import { withoutEnd } from "../documents/textEnds";
import { CANONICAL_UUID_RE } from "../tables/validation";
import { withAddressLinks } from "./addresses";
import { documentExtensions } from "./extensions";
import { withImageLink } from "./imageLink";
import {
  imageWidth,
  parseImageTag,
  TAG_BLOCK_ATTR,
  TAG_MARK,
  withTagSpacing,
} from "./imageTag";
import {
  flattenTableCells,
  isCodeText,
  literalAmpersands,
  literalAngleBrackets,
  literalFootnotes,
  withInlineCodeFences,
  withItemStarts,
  withPlainEdges,
  withReadableLines,
} from "./markdownEscapes";
import { documentMarked, withLinkDefinitions } from "./markdownLexer";
import { escapePlusSigns, writeInline } from "./markSigns";
import { escapeMathInText, MAX_MATH_CHARS } from "./math";
import { OUTSIDE_TABLE_CELLS } from "./tableCells";
import { isTableTooLarge } from "./tableMarkdown";

let schema: ReturnType<typeof getSchema> | undefined;

function getDocumentSchema(): ReturnType<typeof getSchema> {
  schema ??= getSchema(documentExtensions());
  return schema;
}

const isInlineType = (type: string): boolean =>
  getDocumentSchema().nodes[type]?.isInline ?? false;

const MAX_CONTENT_BYTES = 2_000_000;
const MAX_CONTENT_VALUES = 200_000;
const MAX_DOCUMENT_NODES = 25_000;
const encoder = new TextEncoder();

function validateContentBounds(json: unknown): void {
  const pending = [{ value: json, depth: 0, inTableCell: false }];
  let values = 0;
  let nodes = 0;
  let bytes = 0;
  while (pending.length) {
    const { value, depth, inTableCell } = pending.pop()!;
    if (++values > MAX_CONTENT_VALUES) throw new Error("document too large");
    if (depth > 100) throw new Error("document too deeply nested");
    if (typeof value === "string") {
      if (value.length > MAX_CONTENT_BYTES)
        throw new Error("document too large");
      if (value.includes("\0"))
        throw new Error(
          "The text contains a null character. Remove it and try again.",
        );
      bytes += encoder.encode(value).byteLength;
      if (bytes > MAX_CONTENT_BYTES) throw new Error("document too large");
    } else if (value && typeof value === "object") {
      const object = value as Record<string, unknown>;
      if (typeof object.type === "string" && ++nodes > MAX_DOCUMENT_NODES)
        throw new Error("too many document nodes");
      if (object.type === "crossref") {
        const attrs = object.attrs as Record<string, unknown> | undefined;
        if (
          !attrs ||
          typeof attrs.targetId !== "string" ||
          !CANONICAL_UUID_RE.test(attrs.targetId) ||
          (attrs.targetType !== undefined &&
            attrs.targetType !== "document" &&
            attrs.targetType !== "table") ||
          (attrs.label != null && typeof attrs.label !== "string")
        )
          throw new Error("invalid crossref attributes");
      }
      if (object.type === "image") {
        const attrs = object.attrs as Record<string, unknown> | undefined;
        if (
          !attrs ||
          classifyImageSrc(attrs.src) === null ||
          (attrs.alt != null && typeof attrs.alt !== "string") ||
          (attrs.title != null && typeof attrs.title !== "string") ||
          (attrs.href != null && typeof attrs.href !== "string") ||
          (attrs.width != null && imageWidth(attrs.width) === null)
        )
          throw new Error("invalid image attributes");
      }
      if (object.type === "inlineMath" || object.type === "mathBlock") {
        const attrs = object.attrs as Record<string, unknown> | undefined;
        if (typeof attrs?.source !== "string")
          throw new Error("invalid math attributes");
        // Longer sources would read back from Markdown as plain text.
        if (attrs.source.length > MAX_MATH_CHARS)
          throw new Error("formula too long");
      }
      if (object.type === "mathPlot") {
        const attrs = object.attrs as Record<string, unknown> | undefined;
        if (typeof attrs?.source !== "string")
          throw new Error("invalid math plot attributes");
      }
      if (inTableCell && typeof object.type === "string") {
        const refused = OUTSIDE_TABLE_CELLS.get(object.type);
        if (refused) throw new Error(`${refused} must be outside table cells`);
      }
      if (object.type === "table" && isTableTooLarge(object))
        throw new Error("table too large");
      const tableCell =
        object.type === "tableCell" || object.type === "tableHeader";
      if (tableCell) {
        const attrs = object.attrs as Record<string, unknown> | undefined;
        if (Number(attrs?.colspan ?? 1) > 1 || Number(attrs?.rowspan ?? 1) > 1)
          throw new Error("merged table cells are not supported");
      }
      const entries = Object.entries(object);
      if (entries.length + pending.length + values > MAX_CONTENT_VALUES)
        throw new Error("document too large");
      for (const [key, child] of entries) {
        bytes += key.length;
        if (bytes > MAX_CONTENT_BYTES) throw new Error("document too large");
        pending.push({
          value: child,
          depth: depth + 1,
          inTableCell: inTableCell || tableCell,
        });
      }
    }
  }
  const serialized = JSON.stringify(json);
  if (
    serialized === undefined ||
    encoder.encode(serialized).byteLength > MAX_CONTENT_BYTES
  )
    throw new Error("document too large");
}

export function validateDocumentContent(
  json: unknown,
): asserts json is JSONContent {
  if (
    !json ||
    typeof json !== "object" ||
    !("type" in json) ||
    json.type !== "doc"
  )
    throw new Error("content must be a document tree");
  validateContentBounds(json);
  const schema = getDocumentSchema();
  const content = json as JSONContent;
  const normalized =
    content.content === undefined || content.content.length === 0
      ? { ...content, content: [{ type: "paragraph" }] }
      : content;
  schema.nodeFromJSON(normalized).check();
}

const marked = documentMarked();
let manager: MarkdownManager | undefined;

type ManagerHooks = {
  parseTokens: (tokens: MarkdownToken[], isTopLevel?: boolean) => JSONContent[];
  encodeTextForMarkdown: (
    text: string,
    node: JSONContent,
    parent?: JSONContent,
  ) => string;
  renderNodesWithMarkBoundaries: (
    nodes: JSONContent[],
    parent?: JSONContent,
    separator?: string,
    level?: number,
  ) => string;
  renderNodeToMarkdown: (
    node: JSONContent,
    parent?: JSONContent,
    index?: number,
    level?: number,
  ) => string;
  getMarkOpening: (type: string, mark: unknown) => string;
  getMarkClosing: (type: string, mark: unknown) => string;
};

/** Whether `token` is a table or the last block in it is one. */
function endsWithTable(token?: MarkdownToken): boolean {
  if (!token || token.type === "table") return !!token;
  const nested = token.nestedTokens as MarkdownToken[] | undefined;
  return endsWithTable((nested ?? token.items ?? token.tokens)?.at(-1));
}

/** `tokens` with a `space` token behind each for the blank lines it ends with, which stand for
 *  empty paragraphs; the manager looks for them in quadratic time. */
function withBlankLines(tokens: MarkdownToken[]): MarkdownToken[] {
  const split = tokens.flatMap((token, at) => {
    if (token.type === "space" || tokens[at + 1]?.type === "space")
      return [token];
    const raw = token.raw ?? "";
    const start = raw.indexOf("\n", raw.trimEnd().length);
    const isBlank = start >= 0 && raw.includes("\n", start + 1);
    const end = isBlank ? start : raw.length;
    return [
      { ...token, raw: raw.slice(0, end) },
      { type: "space", raw: raw.slice(end) },
    ];
  });
  // Two tables each bring a blank line of their own, which would make an empty paragraph.
  return split.map((token, at) =>
    token.type === "space" &&
    split[at + 1]?.type === "table" &&
    endsWithTable(split[at - 1])
      ? { ...token, raw: token.raw?.replace("\n", "") }
      : token,
  );
}

const positions = new WeakMap<JSONContent[], Map<JSONContent, number>>();

/** Where `node` stands in `content`; searching it for every text would take quadratic time. */
function positionOf(node: JSONContent, content: JSONContent[]): number {
  let known = positions.get(content);
  if (!known) {
    known = new Map(content.map((child, at) => [child, at]));
    positions.set(content, known);
  }
  return known.get(node) ?? -1;
}

/** `written`, which stands for the text of `node`, so that its neighbours do not change what it means. */
function escapeAtNeighbours(
  written: string,
  node: JSONContent,
  { content = [] }: JSONContent = {},
): string {
  const at = positionOf(node, content);
  const next = content[at + 1];
  const isLink =
    next?.type === "crossref" ||
    !!next?.marks?.some(({ type }) => type === "link");
  let result = written;
  // `!` would turn the link behind it into a picture.
  if (isLink && result.endsWith("!")) result = result.replace(/!$/, "\\!");
  // A closing dollar sign before a digit is a price.
  if (content[at - 1]?.type === "inlineMath")
    result = result.replace(/^\d/, (digit) => `&#${digit.charCodeAt(0)};`);
  if (result.includes("+")) {
    const isUnderlined = (text?: JSONContent) =>
      !!text?.marks?.some(({ type }) => type === "underline");
    const goesOn =
      result.includes("++") && isBehind(content, at, /\+\+|"underline"/);
    result = escapePlusSigns(
      result,
      isUnderlined(node),
      goesOn,
      isUnderlined(next),
    );
  }
  return result.includes("$")
    ? escapeMathInText(result, isBehind(content, at, /\$|"inlineMath"/))
    : result;
}

/** Whether an inline node behind the one at `at` holds what `pattern` finds. */
function isBehind(content: JSONContent[], at: number, pattern: RegExp) {
  for (let index = at + 1; index < content.length; index++)
    if (pattern.test(JSON.stringify(content[index]))) return true;
  return false;
}

function getManager(): MarkdownManager {
  if (!manager) {
    manager = new MarkdownManager({
      extensions: documentExtensions(),
      marked: marked as unknown as MarkdownManager["instance"],
    });
    // No public hooks exist for this; code text bypasses the encoder untouched.
    const hooks = manager as unknown as ManagerHooks;
    const parseTokens = hooks.parseTokens.bind(manager);
    hooks.parseTokens = (tokens, isTopLevel) =>
      parseTokens(isTopLevel ? withBlankLines(tokens) : tokens, isTopLevel);
    const writeBlocks = hooks.renderNodesWithMarkBoundaries.bind(manager);
    hooks.renderNodesWithMarkBoundaries = (nodes, parent, separator, level) =>
      nodes.some(({ type }) => type === "text")
        ? writeInline(
            nodes,
            (mark) => [
              hooks.getMarkOpening(mark.type, mark),
              hooks.getMarkClosing(mark.type, mark),
            ],
            (node, index) =>
              hooks.renderNodeToMarkdown(node, parent, index, level),
            (markdown) =>
              new marked.Lexer(marked.defaults).inlineTokens(markdown),
          )
        : writeBlocks(nodes, parent, separator, level);
    const encode = hooks.encodeTextForMarkdown.bind(manager);
    hooks.encodeTextForMarkdown = (text, node, parent) => {
      if (parent?.type === "codeBlock" || isCodeText(node)) return text;
      const written = literalFootnotes(
        literalAmpersands(literalAngleBrackets(encode(text, node, parent))),
      );
      return escapeAtNeighbours(written, node, parent);
    };
  }
  return manager;
}

const isBlankInline = (node: JSONContent) =>
  node.type === "hardBreak" ||
  (node.type === "text" && (node.text ?? "").trim() === "");

function trimBlankInline(nodes: JSONContent[]): JSONContent[] {
  let start = 0;
  let end = nodes.length;
  while (start < end && isBlankInline(nodes[start]!)) start++;
  while (end > start && isBlankInline(nodes[end - 1]!)) end--;
  const trimmed = nodes.slice(start, end);
  const edge = (index: number, trim: (text: string) => string) => {
    const node = trimmed[index];
    if (node?.type === "text")
      trimmed[index] = { ...node, text: trim(node.text ?? "") };
  };
  edge(0, (text) => text.trimStart());
  edge(trimmed.length - 1, (text) => text.trimEnd());
  return trimmed;
}

/** Splits a paragraph around its images, keeping the text on either side. */
function splitAroundImages(paragraph: JSONContent): JSONContent[] {
  const inline = paragraph.content ?? [];
  if (!inline.some((node) => node.type === "image")) return [paragraph];
  const blocks: JSONContent[] = [];
  let run: JSONContent[] = [];
  const flush = () => {
    const content = trimBlankInline(run);
    if (content.length) blocks.push({ ...paragraph, content });
    run = [];
  };
  for (const node of inline) {
    if (node.type === "image") {
      flush();
      blocks.push(node);
    } else {
      run.push(node);
    }
  }
  flush();
  return blocks;
}

const isTagText = (node: JSONContent): boolean =>
  node.type === "text" &&
  (node.marks ?? []).some((mark) => mark.type === TAG_MARK);

const sameMarks = (a: JSONContent, b: JSONContent) =>
  JSON.stringify(a.marks ?? []) === JSON.stringify(b.marks ?? []);

/** Inline content with every tag the plain text it was, joined to its neighbours. */
function literalTags(inline: JSONContent[]): JSONContent[] {
  if (!inline.some(isTagText)) return inline;
  const result: JSONContent[] = [];
  for (const node of inline) {
    let next = node;
    if (isTagText(node)) {
      const { marks, ...rest } = node;
      const kept = marks!.filter((mark) => mark.type !== TAG_MARK);
      next = kept.length ? { ...rest, marks: kept } : rest;
    }
    const last = result.at(-1);
    if (last?.type === "text" && next.type === "text" && sameMarks(last, next))
      result[result.length - 1] = {
        ...last,
        text: `${last.text ?? ""}${next.text ?? ""}`,
      };
    else result.push(next);
  }
  return result;
}

/** A node whose tags stay text: what the parser produced before tags were read. */
function withLiteralTags(node: JSONContent): JSONContent {
  const source: unknown = node.attrs?.[TAG_BLOCK_ATTR];
  if (node.type === "paragraph" && typeof source === "string")
    return { type: "paragraph", content: [{ type: "text", text: source }] };
  if (!node.content) return node;
  const content = literalTags(node.content);
  return content === node.content ? node : { ...node, content };
}

/** The paragraph with its tags as image nodes, ready to be lifted. */
function withTagImages(paragraph: JSONContent): JSONContent {
  if (!paragraph.content?.some(isTagText)) return paragraph;
  const content = paragraph.content.map((node) => {
    const attrs = isTagText(node) ? parseImageTag(node.text ?? "") : null;
    if (!attrs) return node;
    const { width, ...rest } = attrs;
    const image = {
      type: "image",
      attrs: width === null ? rest : { ...rest, width },
    };
    const link = node.marks!.find((mark) => mark.type === "link");
    return withImageLink(image, link?.attrs);
  });
  return { type: "paragraph", content };
}

/** Images are blocks here, but Markdown puts an image that shares a line or
 *  paragraph with text or another image inline. Lift such images into their
 *  own blocks wherever the parent allows it; elsewhere (a list item's first
 *  paragraph) leave the content for validation to reject. An `<img>` tag
 *  becomes an image only where it can be lifted, and stays text otherwise. */
function liftInlineImages(node: JSONContent): JSONContent {
  // A paragraph is settled by its parent, which knows whether images fit.
  if (!node.content || node.type === "paragraph") return node;
  const children = node.content.map(liftInlineImages);
  const literal = (): JSONContent => {
    const content = children.map(withLiteralTags);
    return withLiteralTags({ ...node, content });
  };
  const prepared = children.map((child) =>
    child.type === "paragraph" ? withTagImages(child) : child,
  );
  const lifted = prepared.flatMap((child) =>
    child.type === "paragraph" ? splitAroundImages(child) : [child],
  );
  const start = node.type?.endsWith("Item") ? prepared[0]?.content?.[0] : null;
  // In front of a picture, `&nbsp;` is the empty paragraph an item then starts with.
  if (start?.type === "text" && lifted[0]?.type === "image")
    lifted.unshift({ type: "paragraph", content: [] });
  if (
    lifted.length === children.length &&
    lifted.every((child, index) => child === children[index])
  )
    return literal();
  const candidate = { ...node, content: lifted };
  try {
    getDocumentSchema().nodeFromJSON(candidate).check();
    return candidate;
  } catch {
    return literal();
  }
}

/** `node` with each kind of mark once: bold text inside bold text gets two of them. */
function withSingleMarks(node: JSONContent): JSONContent {
  const { marks = [] } = node;
  const byType = new Map(marks.map((mark) => [mark.type, mark]));
  return byType.size < marks.length
    ? { ...node, marks: [...byType.values()] }
    : node;
}

/** Adds the paragraph every item starts with and a quote is never without,
 *  which the parser leaves out when there is no text. */
function withItemParagraphs(node: JSONContent): JSONContent {
  if (!node.content) return withSingleMarks(node);
  const content = node.content.map(withItemParagraphs);
  const isItem = node.type === "listItem" || node.type === "taskItem";
  const [first] = content;
  // A leading formula stays in the line.
  if (isItem && first?.type === "mathBlock")
    content[0] = {
      type: "paragraph",
      content: [{ type: "inlineMath", attrs: first.attrs }],
    };
  else if (
    isItem ? first?.type !== "paragraph" : node.type === "blockquote" && !first
  )
    content.unshift({ type: "paragraph", content: [] });
  return { ...node, content };
}

/** A line with the form of a link definition stays text unless something links to it. */
export function parseDocumentBody(source: string): JSONContent {
  const markdown = replaceNull(source);
  const manager = getManager();
  return liftInlineImages(
    withItemParagraphs(
      withLinkDefinitions(markdown, marked, () => manager.parse(markdown)),
    ),
  );
}

/** `body` with `blocks` added below it and its own text untouched, or null when
 *  Markdown would read the joined text as anything but the two parts. */
export function appendDocumentBlocks(
  body: string,
  blocks: JSONContent[],
): string | null {
  const base = withoutEnd(body, " \t\r\n");
  if (!base) return null;
  const added = serializeDocumentBody({ type: "doc", content: blocks });
  const joined = `${base}\n\n${added}`;
  const parts = [base, added].flatMap(
    (part) => parseDocumentBody(part).content ?? [],
  );
  return JSON.stringify(parseDocumentBody(joined).content) ===
    JSON.stringify(parts)
    ? joined
    : null;
}

/** The top-level blocks `parseDocumentBody` reads, with the source text of each and of its list items. */
export function markdownBlocks(
  markdown: string,
): { type: string; raw: string; items?: string[] }[] {
  getManager();
  return withLinkDefinitions(markdown, marked, () =>
    new marked.Lexer(marked.defaults).lex(markdown),
  ).map((token) => ({
    type: token.type,
    raw: token.raw,
    ...("items" in token && {
      items: (token as Tokens.List).items.map(({ raw }) => raw),
    }),
  }));
}

export function serializeDocumentBody(json: JSONContent): string {
  const markdown = getManager().serialize(
    withTagSpacing(
      withInlineCodeFences(
        withPlainEdges(
          withAddressLinks(
            withItemStarts(
              withReadableLines(flattenTableCells(json, isInlineType)),
            ),
          ),
        ),
      ),
    ),
  );
  return markdown.endsWith("\n") ? markdown : `${markdown}\n`;
}

export function crossrefTargetKey(
  targetType: "document" | "table",
  targetId: string,
): string {
  return `${targetType}:${targetId}`;
}

export function applyCrossrefLabels(
  json: JSONContent,
  titles: ReadonlyMap<string, string>,
): JSONContent {
  const walk = (node: JSONContent): JSONContent => {
    const next: JSONContent = { ...node };

    if (node.type === "crossref") {
      const targetId = node.attrs?.targetId as string | undefined;
      const targetType =
        node.attrs?.targetType === "table" ? "table" : "document";
      const title = targetId
        ? titles.get(crossrefTargetKey(targetType, targetId))
        : undefined;
      next.attrs = {
        ...node.attrs,
        label: title ?? (node.attrs?.label as string | null) ?? null,
      };
    }

    if (node.content) next.content = node.content.map(walk);
    return next;
  };

  return walk(json);
}
