import {
  Extension,
  flattenExtensions,
  InputRule,
  mergeAttributes,
  type AnyExtension,
  type Mark,
  type Node as TiptapNode,
} from "@tiptap/core";
import Code from "@tiptap/extension-code";
import CodeBlockLowlight from "@tiptap/extension-code-block-lowlight";
import Image from "@tiptap/extension-image";
import Link from "@tiptap/extension-link";
import {
  Table,
  TableCell,
  TableHeader,
  TableKit,
} from "@tiptap/extension-table";
import TaskItem from "@tiptap/extension-task-item";
import { Markdown } from "@tiptap/markdown";
import StarterKit from "@tiptap/starter-kit";
import { common, createLowlight } from "lowlight";
import { Callout } from "./callout";
import { Crossref } from "./crossref";
import { imageLink, withImageLink } from "./imageLink";
import {
  ImageTagBlock,
  ImageTagInline,
  imageWidth,
  parseImageWidth,
  renderImageTag,
  TAG_LEAD_ATTR,
  TAG_TRAIL_ATTR,
} from "./imageTag";
import {
  codeFence,
  codeSpan,
  escapeBlockStarts,
  escapeCellPipes,
  headingLine,
  insideLink,
  labelText,
  lineBelowNested,
  linkDestination,
  quotedTitle,
} from "./markdownEscapes";
import { InlineMath, MathBlock } from "./math";
import { MathPlot } from "./math-plot";
import { Mermaid } from "./mermaid";
import { MarkdownOrderedList } from "./orderedList";
import { inTableCell } from "./tableCells";
import { tableMarkdown } from "./tableMarkdown";
import { MarkdownTaskList } from "./taskList";

export const codeBlockLowlight = createLowlight(common);

const text = (value: unknown): string =>
  typeof value === "string" ? value : "";

const LINK_ATTRIBUTES = { target: "_blank", rel: "noopener noreferrer" };

const MarkdownCode = Code.extend({
  excludes: "",
  renderMarkdown: (node, helpers) => {
    if (!node.content) return "";
    const { fence, pad } = node.attrs ?? {};
    const text = helpers.renderChildren(node.content);
    return codeSpan(text, Number(fence) || 1, !!pad);
  },
});

// marked keeps up to three spaces of fence indentation in `raw`; the stock handler rejects them.
const FENCE_START = /^ {0,3}(?:```|~~~)/;

export const MarkdownCodeBlock = CodeBlockLowlight.extend({
  parseMarkdown: (token, helpers) => {
    if (
      !FENCE_START.test(text(token.raw)) &&
      token.codeBlockStyle !== "indented"
    )
      return [];
    const body = text(token.text);
    return helpers.createNode(
      "codeBlock",
      { language: text(token.lang) || null },
      body ? [helpers.createTextNode(body)] : [],
    );
  },
  renderMarkdown: (node, helpers) => {
    const body = node.content ? helpers.renderChildren(node.content) : "";
    const fence = codeFence(body);
    const language = text(node.attrs?.language).replaceAll("`", "");
    return `${fence}${language}\n${body}\n${fence}`;
  },
});

export const MarkdownImage = Image.extend({
  addAttributes() {
    return {
      ...this.parent?.(),
      width: {
        default: null,
        // Only an image copied out of a document carries a width worth keeping.
        parseHTML: (element: HTMLElement) =>
          element.hasAttribute("data-weaver-src")
            ? parseImageWidth(element.getAttribute("width"))
            : null,
      },
      href: {
        default: null,
        rendered: false,
        parseHTML: (element: HTMLElement) =>
          imageLink(element.closest("a")?.getAttribute("href")),
      },
    };
  },
  renderHTML({ node, HTMLAttributes }) {
    const image = [
      "img",
      mergeAttributes(this.options.HTMLAttributes, HTMLAttributes),
    ] as const;
    const href = imageLink(node.attrs.href);
    return href ? ["a", { href, ...LINK_ATTRIBUTES }, image] : image;
  },
  renderMarkdown: (node, _helpers, context) => {
    const src = text(node.attrs?.src);
    const alt = text(node.attrs?.alt);
    const title = text(node.attrs?.title);
    const href = text(node.attrs?.href);
    const width = imageWidth(node.attrs?.width);
    const linked = (label: string, rest: string) =>
      href
        ? `[${label}${insideLink(rest)}](${linkDestination(href)})`
        : label + rest;
    if (width !== null) {
      const tag = linked("", renderImageTag({ src, alt, title, width }));
      // List items join their blocks with one line break; see withTagSpacing.
      return `${node.attrs?.[TAG_LEAD_ATTR] ? "\n" : ""}${tag}${
        node.attrs?.[TAG_TRAIL_ATTR] ? "\n" : ""
      }`;
    }
    const target = `${linkDestination(src)}${title ? quotedTitle(title) : ""}`;
    return (
      lineBelowNested(context) + linked(`![${labelText(alt)}]`, `(${target})`)
    );
  },
});

const MarkdownLink = Link.extend({
  parseMarkdown: (token, helpers) => {
    const link = { href: text(token.href), title: text(token.title) || null };
    const content = helpers
      .parseInline(token.tokens ?? [])
      .map((node) =>
        node.type === "image" ? withImageLink(node, link) : node,
      );
    return helpers.applyMark("link", content, link);
  },
  renderMarkdown: (node, helpers) => {
    const title = text(node.attrs?.title);
    return `[${helpers.renderChildren(node)}](${linkDestination(
      text(node.attrs?.href),
    )}${title ? quotedTitle(title) : ""})`;
  },
});

const stockExtension = (name: string) =>
  flattenExtensions([StarterKit]).find((extension) => extension.name === name)!;
const stockNode = (name: string) => stockExtension(name) as TiptapNode;

/** A tokenizer that reads nothing, for what the document lexer reads itself. */
const readByLexer = (name: string, level: "block" | "inline") => ({
  name,
  level,
  start: () => -1,
  tokenize: () => undefined,
});

const MarkdownUnderline = (stockExtension("underline") as Mark).extend({
  // The stock tokenizer takes `C++ and C++` for underlined text.
  markdownTokenizer: readByLexer("underline", "inline"),
});
const StockParagraph = stockNode("paragraph");
const stockParagraphMarkdown = StockParagraph.config.renderMarkdown!;

const MarkdownParagraph = StockParagraph.extend({
  renderMarkdown: (node, helpers, context) => {
    const lines = escapeBlockStarts(
      stockParagraphMarkdown(node, helpers, context),
    );
    const { parentType = "", previousNode } = context;
    // Leading spaces would move it into the list above, or what follows out of its item.
    const text =
      previousNode?.type?.endsWith("List") || parentType?.endsWith("Item")
        ? lines.trimStart()
        : lines;
    // Behind the dash of a bullet, two more make a rule, and a pipe the line below a table's head.
    return parentType === "listItem"
      ? text.replace(
          /^(?:--(?=[ \t]*(?:\n|$))|\|(?=[-|: \t]*(?:\n|$)))/,
          "\\$&",
        )
      : text;
  },
});

const StockHeading = stockNode("heading");
const stockHeadingMarkdown = StockHeading.config.renderMarkdown!;

const MarkdownHeading = StockHeading.extend({
  renderMarkdown: (node, helpers, context) =>
    headingLine(stockHeadingMarkdown(node, helpers, context)),
});

const StockBlockquote = stockNode("blockquote");
const stockQuoteMarkdown = StockBlockquote.config.renderMarkdown!;

const MarkdownBlockquote = StockBlockquote.extend({
  renderMarkdown: (node, helpers, context) =>
    lineBelowNested(context) + stockQuoteMarkdown(node, helpers, context),
});

// A cell has no form for a rule: a pasted one is left out, typed dashes stay text.
const MarkdownHorizontalRule = stockNode("horizontalRule").extend({
  // Dashes directly below the text of a list item would make it a heading.
  renderMarkdown: (_node, _helpers, { parentType }) =>
    parentType === "listItem" || parentType === "taskItem" ? "***" : "---",
  parseHTML: () => [
    {
      tag: "hr",
      getAttrs: (element) => (element.closest("td, th") ? false : null),
    },
  ],
  addInputRules() {
    return (this.parent?.() ?? []).map(
      (rule) =>
        new InputRule({
          ...rule,
          handler: (props) =>
            inTableCell(props.state.selection.$from)
              ? null
              : rule.handler(props),
        }),
    );
  },
});

const MarkdownTable = Table.extend({
  // The stock tokenizer loses a line directly below a table.
  markdownTokenizer: readByLexer("table", "block"),
  renderMarkdown: (node, helpers) =>
    tableMarkdown(node, (child) =>
      escapeCellPipes(helpers.renderChildren([child])),
    ),
});

// Pasted merged cells collapse to single cells; the server validator stays as backstop.
const unmergedSpans = {
  colspan: { default: 1, parseHTML: () => 1 },
  rowspan: { default: 1, parseHTML: () => 1 },
};

const UnmergedTableCell = TableCell.extend({
  addAttributes() {
    return { ...this.parent?.(), ...unmergedSpans };
  },
});

const UnmergedTableHeader = TableHeader.extend({
  addAttributes() {
    return { ...this.parent?.(), ...unmergedSpans };
  },
});

/** The schema has no HTML, and a browser would drop what it does not know: a block of it stays text. */
const LiteralHtml = Extension.create({
  name: "literalHtml",
  markdownTokenName: "html",
  parseMarkdown: ({ raw = "" }, helpers) => {
    // Spaces at the end of a line would come back as a line break.
    const lines = raw.split("\n").map((line) => line.trimEnd());
    return helpers.createNode("paragraph", {}, [
      helpers.createTextNode(lines.join("\n").trimEnd()),
    ]);
  },
});

// Cells emit `<br>` for hard breaks; the server has no DOMParser to read it back.
const HtmlLineBreak = Extension.create({
  name: "htmlLineBreak",
  markdownTokenizer: {
    name: "htmlLineBreak",
    level: "inline",
    start: () => -1,
    tokenize: (src) => {
      const match = /^<br\s*\/?>/i.exec(src);
      return match ? { type: "br", raw: match[0] } : undefined;
    },
  },
});

// Server serialization and the editor must use the same extensions.
// A MarkdownManager built from these leaves transient image-tag markers in its
// output; only parseDocumentBody removes them, so never call its parse directly.
export function documentExtensions(
  overrides: {
    mermaid?: AnyExtension;
    image?: AnyExtension;
    crossref?: AnyExtension;
    codeBlock?: AnyExtension;
    inlineMath?: AnyExtension;
    mathBlock?: AnyExtension;
    mathPlot?: AnyExtension;
  } = {},
): AnyExtension[] {
  return [
    StarterKit.configure({
      blockquote: false,
      code: false,
      codeBlock: false,
      heading: false,
      horizontalRule: false,
      link: false,
      orderedList: false,
      paragraph: false,
      underline: false,
    }),
    MarkdownUnderline,
    MarkdownParagraph,
    MarkdownHeading,
    MarkdownBlockquote,
    MarkdownHorizontalRule,
    MarkdownOrderedList,
    MarkdownLink.configure({ HTMLAttributes: LINK_ATTRIBUTES }),
    // Markdown permits emphasis and links around inline code.
    MarkdownCode,
    overrides.mermaid ?? Mermaid,
    overrides.mathBlock ?? MathBlock,
    overrides.inlineMath ?? InlineMath,
    overrides.mathPlot ?? MathPlot,
    (overrides.codeBlock ?? MarkdownCodeBlock).configure({
      lowlight: codeBlockLowlight,
    }),
    TableKit.configure({ table: false, tableCell: false, tableHeader: false }),
    MarkdownTable,
    UnmergedTableCell,
    UnmergedTableHeader,
    HtmlLineBreak,
    LiteralHtml,
    overrides.image ?? MarkdownImage,
    ImageTagBlock,
    ImageTagInline,
    MarkdownTaskList,
    TaskItem.configure({ nested: true }),
    Markdown,
    overrides.crossref ?? Crossref,
    Callout,
  ];
}
