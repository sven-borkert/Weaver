import {
  Lexer,
  Marked,
  Tokenizer,
  type MarkedOptions,
  type Token,
  type Tokens,
  type TokensList,
} from "marked";
import { withoutEnd } from "../documents/textEnds";
import { isInTagText } from "./addresses";
import {
  BLOCK_RULES,
  INLINE_RULES,
  LINK_START_RE,
  SURPLUS_SIGNS_RE,
  TAG_START_RE,
} from "./boundedRules";
import { decodeEntities, decodeText, unescapeText } from "./entities";
import {
  continuesParagraph,
  EMPTY_PARAGRAPH_RE,
  isItemBlocks,
  itemParagraph,
  PICTURE_START_RE,
  readBullets,
  startsNestedList,
} from "./listItems";
import { MarkRuns } from "./markRuns";
import { MARK_TAGS, matchUnderline } from "./markSigns";
import { matchMathBlock } from "./math";
import { SourceLines } from "./sourceLines";

type Links = TokensList["links"];
type InlineRules = Tokenizer["rules"]["inline"];

/** What the lexers of one parse share. */
type Run = {
  /** Link definitions the text may resolve and that disappear from it. */
  links: Links;
  /** Labels the text used. */
  used: Set<string>;
  /** Characters that openers without an end were searched through so far. */
  scanned: number;
  /** Characters of quotes and lists that were read again so far; see `MAX_REREAD`. */
  reread: number;
  /** Cells added so far to rows that are shorter than the head of their table. */
  addedCells: number;
};
const newRun = (links: Links = noLinks(), scanned = 0): Run => ({
  links,
  used: new Set(),
  scanned,
  reread: 0,
  addedCells: 0,
});
let currentRun: Run | undefined;

function noLinks(): Links {
  return Object.create(null) as Links;
}

// `[build]: failed` has the form of a definition, so a mere `[build]` links only to such a target.
const LINK_TARGET_RE =
  /^(?:[a-z][a-z\d+.-]*:\/\/|mailto:|tel:|www\.|#|\.{0,2}\/)|\.(?:[a-z][a-z\d]{1,4}|markdown)(?:[?#].*)?$/i;
/** `[text][label]` or `[label][]`, which can only be a link. */
const NAMED_LABEL_RE =
  /\]\[((?:\\[^]|[^[\]\\]){1,999})\]|\[((?:\\[^]|[^[\]\\]){1,999})\]\[\]/g;
const MAX_NARROWING_ROUNDS = 3;

const LABEL_RE = /\[((?:\\[\s\S]|[^[\]\\]){1,999})\]/g;

const MAX_BLOCK_DEPTH = 100;
const MAX_INLINE_DEPTH = 30;
const MAX_TEXT_PART = 2_000;
/** How often unmarked lines may continue one quote; marked copies its paragraph each time. */
const MAX_LAZY_RUNS = 5_000;
/** How many characters of quotes and lists may be read again for unmarked lines below them;
 *  with each level of quotes in quotes, the work would double. */
const MAX_REREAD = 1_000_000;
const REREAD_COST = 100;
/** How many cells may fill up short rows; a valid document cannot hold more. */
const MAX_ADDED_CELLS = 12_500;
const TEXT_PART = "textPart";

/** How far one inline construct may reach. An opener without an end reads all text
 *  after it, so a text full of them gets a shorter reach instead of quadratic time. */
function reachOf({ scanned }: Run): number {
  if (scanned < 20_000_000) return Infinity;
  if (scanned < 40_000_000) return 5_000;
  return scanned < 60_000_000 ? 500 : 50;
}

const tagOf = (label: string): string =>
  label.replace(/\s+/g, " ").toLowerCase();

/** The links `text` can use; marked goes through all of them for every piece of text. */
function linksFor(text: string, { links }: Run): Links {
  const found = noLinks();
  for (const [, label] of text.matchAll(LABEL_RE)) {
    const tag = tagOf(label!);
    const link = links[tag];
    if (link) found[tag] = link;
  }
  return found;
}

const inParentheses = (content: string) => String.raw`\((?:${content})*\)`;
const TARGET_PART = String.raw`\\[^ \t\n]|[^\\() \t\n]`;
const NESTED = inParentheses(`${TARGET_PART}|${inParentheses(TARGET_PART)}`);
const TITLE =
  String.raw`"(?:\\[^]|[^"\\])*"|'(?:\\[^]|[^'\\])*'|` +
  inParentheses(String.raw`\\[^]|[^\\()]`);
/** What stands behind the text of a link; parentheses may nest twice in its target. */
const LINK_END =
  String.raw`\(\s{0,99}(?:<(?:\\.|[^<>\\\n])+>|(?![\s<])(?:${TARGET_PART}|${NESTED})*)` +
  String.raw`(?:(?<!\s)\s+(?:${TITLE}))?(?:(?<!\s)\s*)?\)`;
const COVERED_RE = new RegExp(
  [
    "\\\\[\\p{P}\\p{S}]",
    "(?<ticks>`+)",
    // What stands in the brackets is what the rule for links accepts there.
    "\\[(?:\\\\[^]|[^[\\]`\\\\]|\\[(?:\\\\[^]|[^[\\]\\\\])*\\]|" +
      "``+(?=\\])|`+(?!`)[^`]*`+(?!`))*\\]" +
      LINK_END,
    // Not every `<` opens a tag: `**<5** and >3`.
    "<(?=[a-z/!?])[^<>]*>",
  ].join("|"),
  "giu",
);

/** `text` with links, code, tags and escapes covered, so the marks inside them count for nothing. */
function coverMarks(text: string, links: Links, rules: InlineRules): string {
  const cover = (match: string) => `[${"a".repeat(match.length - 2)}]`;
  let source = text;
  if (Object.keys(links).length > 0)
    source = source.replace(rules.reflinkSearch, (match) =>
      match.slice(match.lastIndexOf("[") + 1, -1) in links
        ? cover(match)
        : match,
    );
  const endOfCode = codeEnds(source);
  let covered = "";
  let at = 0;
  COVERED_RE.lastIndex = 0;
  for (let match; (match = COVERED_RE.exec(source));) {
    const start = match.index;
    const ticks = match.groups!.ticks;
    const end = ticks
      ? endOfCode(start, ticks.length)
      : start + match[0].length;
    if (end === undefined) continue;
    const part = source.slice(start, end);
    covered += source.slice(at, start);
    covered += part.startsWith("\\") ? ".".repeat(part.length) : cover(part);
    COVERED_RE.lastIndex = at = end;
  }
  return covered + source.slice(at);
}

/** Finds the end of the code that a run of backticks starts; the starts asked for must ascend. */
export function codeEnds(
  text: string,
): (start: number, length: number) => number | undefined {
  const runs = new Map<number, number[]>();
  for (const { 0: run, index } of text.matchAll(/`+/g)) {
    const starts = runs.get(run.length);
    if (starts) starts.push(index);
    else runs.set(run.length, [index]);
  }
  for (const starts of runs.values()) starts.reverse();
  return (start, length) => {
    const starts = runs.get(length) ?? [];
    while (starts.length > 0 && starts.at(-1)! <= start) starts.pop();
    return starts.length > 0 ? starts.at(-1)! + length : undefined;
  };
}

/** Where the last plus signs start that can end underlined text: some behind a non-space. */
function lastPlusSigns(text: string): number {
  let at = text.lastIndexOf("++");
  while (at > 0 && /[+\s]/.test(text[at - 1]!))
    at = text.lastIndexOf("++", at - 1);
  return at;
}

const BLANK_LINE_RE = /\n.*\n/;
const BLANK_END_RE = /\n[ \t]*\n[ \t]*$/;

const TWO_LINES_RE = /^[^\n]*\n?[^\n]*/;
/** Line breaks before a line that may start a formula block or a table. */
const BLOCK_LINE_RE = /\n(?= {0,3}\$\$|[^\n]*\n {0,3}[|:-])/g;
/** The same in an item, where a list may start there as well. */
const ITEM_LINE_RE =
  /\n(?= {0,3}\$\$|[^\n]*\n {0,3}[|:-]|[ \t]*[a-z\d]{1,9}[.)]\s)/gi;
/** An escaped character, a run of backticks with the code span it opens, or a formula. */
const CELL_SPAN_RE =
  /\\[^\n]|(`+)(?:[^\n]*?[^`\n]\1(?!`))?|(\${1,2})(?!\s)(?:[^$\n\\|]|\\[^\n]|(?<=\\)\|)+\2/g;
/** Stands for a pipe in code or a formula while a row is split into its cells. */
const CELL_PIPE = "\0";

const columnsOf = (delimiters = ""): number =>
  delimiters.match(/-+/g)?.length ?? 0;

function countCells(row: string): number {
  const cells = row.replace(/\\[^]/g, "").split("|");
  const isEmpty = (cell: string | undefined) => !cell?.trim();
  return cells.length - +isEmpty(cells[0]) - +isEmpty(cells.at(-1));
}

/** A pipe in a code span belongs to the cell, although GFM would split there; but not where
 *  the row only gets its cells when the backticks belong to different ones. In a formula, as in
 *  code, any backslash before it is enough; the stock rule counts them in pairs. */
function hidePipes(table: string): string {
  const rows = table.split("\n");
  const columns = columnsOf(rows[1]);
  const distance = (row: string) => Math.abs(countCells(row) - columns);
  return rows
    .map((row) => {
      const hidden = row.replace(CELL_SPAN_RE, (span) =>
        span.startsWith("\\") ? span : span.replace(/\\?\|/g, CELL_PIPE),
      );
      return hidden !== row && distance(row) < distance(hidden) ? row : hidden;
    })
    .join("\n");
}

/** How many cells the rows of the table `raw` have less than its head. */
function missingCells(raw: string): number {
  const [, delimiters, ...rows] = raw.split("\n");
  const columns = columnsOf(delimiters);
  return rows.reduce(
    (sum, row) => sum + Math.max(0, columns - row.split("|").length),
    0,
  );
}

/** Text as it is to be shown; the editor library decodes only the text of `text` tokens, and in part. */
const literal = (raw: string, text = decodeText(raw)): Tokens.Escape => ({
  type: "escape",
  raw,
  text,
});

/** `token` with the character references in its target, title and description decoded. */
function withDecodedTarget<T extends Tokens.Link | Tokens.Image>(token: T): T {
  const { href, title } = token;
  if (token.type === "image") token.text = unescapeText(token.text);
  return {
    ...token,
    href: decodeEntities(href),
    title: title && decodeEntities(title),
  };
}

/** The link of a plain address, whose text is the address itself. */
function withPlainText(
  token: Tokens.Link | undefined,
): Tokens.Link | undefined {
  return (
    token && { ...withDecodedTarget(token), tokens: [literal(token.text)] }
  );
}

const LINE_END_RE = /[ \t]*\n/y;

/** Whether nothing in the link can carry its target, as in `[](target)`: such a link stays text. */
const isEmptyLink = (token: Tokens.Link | Tokens.Image) =>
  token.type === "link" &&
  (token.tokens ?? []).every(
    ({ type, raw }) =>
      type === "br" || type === "inlineMath" || !decodeText(raw).trim(),
  );

class DocumentTokenizer extends Tokenizer {
  private get document(): DocumentLexer {
    return this.lexer as DocumentLexer;
  }

  // The schema has no HTML, and a browser would drop what it does not know: other tags stay text.
  override tag(src: string): Tokens.Tag | undefined {
    const { run } = this.document;
    const raw = this.rules.inline.tag.exec(src)?.[0];
    if (!raw) {
      if (TAG_START_RE.test(src)) run.scanned += src.length;
      return undefined;
    }
    const type = MARK_TAGS.get(raw);
    const end = type ? src.indexOf(raw.replace("<", "</")) : -1;
    if (type && end < 0) run.scanned += src.length;
    if (!type || end < 0) return literal(raw, raw) as unknown as Tokens.Tag;
    const text = src.slice(raw.length, end);
    const tokens = this.lexer.inlineTokens(text);
    const whole = src.slice(0, end + raw.length + 1);
    return { type, raw: whole, text, tokens } as unknown as Tokens.Tag;
  }

  override def(src: string): Tokens.Def | undefined {
    const token = super.def(src);
    if (!token || !this.document.acceptsDefinition(token)) return undefined;
    // marked leaves out a label it knows, and with it a part of the source.
    const isRepeated = token.tag in this.lexer.tokens.links;
    return isRepeated
      ? { ...token, tag: `${token.tag}\0${src.length}` }
      : token;
  }

  private bulletList(src: string): Tokens.List | undefined {
    const { isInItem } = this.document;
    const bullets = readBullets(new SourceLines(src), isInItem);
    if (bullets.length === 0) return undefined;
    const last = bullets.at(-1)!;
    last.raw = last.raw.trimEnd();
    const raw = bullets.map((item) => item.raw).join("");
    let loose = bullets
      .slice(0, -1)
      .some((item) => BLANK_END_RE.test(item.raw));
    const items = bullets.map((item): Tokens.ListItem => {
      this.lexer.state.top = false;
      const tokens: Token[] = [];
      const text = item.text.replace(/^\n/, "");
      this.lexer.blockTokens(text, tokens);
      const isText =
        /^(?:text|paragraph)$/.test(tokens[0]?.type ?? "") &&
        !PICTURE_START_RE.test(text);
      // Below an empty first line, only text is the paragraph the item starts with.
      if (text !== item.text && !isText)
        tokens.unshift(itemParagraph() as Token);
      loose ||= tokens.some(
        ({ type, raw }) => type === "space" && BLANK_LINE_RE.test(raw),
      );
      return { type: "list_item", ...item, task: false, loose: false, tokens };
    });
    return { type: "list", raw, ordered: false, start: "", loose, items };
  }

  override list(src: string): Tokens.List | undefined {
    const list = this.bulletList(src) ?? super.list(src);
    for (const { tokens } of list?.items ?? []) {
      const texts = tokens.filter(({ type }) => type === "text");
      // In a compact list, text beside other blocks would lose its formatting.
      const hasMore = tokens
        .slice(1)
        .some(({ type }) => /^(?:text|paragraph)$/.test(type));
      if (list!.loose || hasMore)
        for (const token of texts) token.type = "paragraph";
    }
    return list;
  }

  private startsTable(src: string): boolean {
    const { inlineQueue } = this.lexer;
    const queued = inlineQueue.length;
    const table = super.table(hidePipes(TWO_LINES_RE.exec(src)![0]));
    inlineQueue.length = queued;
    return !!table;
  }

  override table(src: string): Tokens.Table | undefined {
    if (!this.startsTable(src)) return undefined;
    const [raw] = this.rules.block.table.exec(src)!;
    const { run } = this.document;
    const added = missingCells(raw);
    if (run.addedCells + added > MAX_ADDED_CELLS)
      return this.document.textBlock(raw) as unknown as Tokens.Table;
    run.addedCells += added;
    const { inlineQueue } = this.lexer;
    const queued = inlineQueue.length;
    const table = super.table(hidePipes(raw));
    for (const cell of inlineQueue.slice(queued))
      cell.src = cell.src.replaceAll(CELL_PIPE, "|");
    return table && { ...table, raw };
  }

  // The stock rule reads the rest of the quote again at each unmarked line.
  override blockquote(src: string): Tokens.Blockquote | undefined {
    const { other } = this.rules;
    const lines = new SourceLines(src);
    const isQuoted = (at: number) =>
      other.blockquoteStart.test(lines.at(at) ?? "");
    if (!isQuoted(0)) return undefined;
    const { state } = this.lexer;
    const { top } = state;
    const tokens: Token[] = [];
    const read = (text: string) => {
      state.top = true;
      this.lexer.blockTokens(text, tokens, true);
      state.top = top;
    };
    const unquote = (text: string) =>
      text
        .replace(other.blockquoteSetextReplace, "\n    $1")
        .replace(other.blockquoteSetextReplace2, "");
    const { isInItem } = this.document;
    const continues = (at: number) =>
      !!lines.at(at) &&
      !(isInItem && startsNestedList(lines, at)) &&
      continuesParagraph(
        lines.at(at)!,
        lines.at(at + 1) === undefined ? "" : "\n",
      );
    let first = 0;
    let end = 0;
    for (let runs = 1; ; runs++) {
      while (isQuoted(end)) end++;
      if (end > first) read(unquote(lines.between(first, end)));
      first = end;
      if (/^ {0,3}>\s*$/.test(lines.at(end - 1)!)) break;
      const last = tokens.at(-1);
      if (!last || !/^(?:paragraph|text|list|blockquote)$/.test(last.type))
        break;
      const isReread = last.type === "list" || last.type === "blockquote";
      const { run } = this.document;
      if (isReread && run.reread > MAX_REREAD) break;
      while (continues(end)) end++;
      if (end === first) break;
      if (isReread) {
        run.reread += last.raw.length + REREAD_COST;
        tokens.pop();
        read(`${last.raw}\n${lines.between(first, end)}`);
        first = end;
      }
      if (!isQuoted(end) || runs === MAX_LAZY_RUNS) {
        if (end > first) read(unquote(lines.between(first, end)));
        first = end;
        break;
      }
    }
    const raw = lines.between(0, first);
    return { type: "blockquote", raw, tokens, text: unquote(raw) };
  }

  override lheading(src: string): Tokens.Heading | undefined {
    if (!this.document.isUnderlined(src)) return undefined;
    const token = super.lheading(src);
    if (!token || !/\n {0,3}- +\n*$/.test(token.raw)) return token;
    // A dash with a space behind it is a bullet without text, as the writer puts it.
    this.lexer.inlineQueue.pop();
    return undefined;
  }

  override paragraph(src: string): Tokens.Paragraph | undefined {
    return super.paragraph(src.slice(0, this.document.nextBlock(src)));
  }

  /** Whether `src` starts with a block that marked's rule for paragraphs does not know. */
  startsBlock(src: string, isInItem: boolean): boolean {
    return (
      (isInItem && startsNestedList(new SourceLines(src))) ||
      !!matchMathBlock(src) ||
      this.startsTable(src)
    );
  }

  override text(src: string): Tokens.Text | undefined {
    this.document.cutText();
    return super.text(src);
  }

  /** The underlined text `src` starts with; in `masked`, no signs are left in links, code and tags. */
  underline(src: string, masked: string, previous: string): Token | undefined {
    const match = matchUnderline(masked, previous);
    if (!match) return undefined;
    const raw = src.slice(0, match.length);
    const text = raw.slice(2, -2);
    const tokens = this.lexer.inlineTokens(text);
    return { type: "underline", raw, text, tokens };
  }

  override link(src: string): Tokens.Link | Tokens.Image | undefined {
    const token = this.readLink(src, () => super.link(src));
    if (!token && LINK_START_RE.test(src))
      this.document.run.scanned += src.length;
    return token;
  }

  override reflink(src: string, links: Links) {
    const sign = src.slice(0, 1);
    const text: Tokens.Text = { type: "text", raw: sign, text: sign };
    // A definition line that stayed visible must not turn its own label into a link.
    if (this.document.startsLine && this.rules.block.def.test(src)) return text;
    let label = "";
    const recorded = new Proxy(links, {
      get: (target, name) => target[(label = name as string)],
    });
    let isReference = false;
    const token = this.readLink(src, () => {
      const read = super.reflink(src, recorded);
      isReference = !!read;
      if (!read || read.type === "text") return undefined;
      const isNamed = read.raw.includes("][");
      if (!isNamed && !LINK_TARGET_RE.test(links[label]!.href ?? ""))
        return undefined;
      this.document.run.used.add(label);
      return read;
    });
    return token ?? (isReference ? text : undefined);
  }

  /** The link or picture `read` finds, unless the text cannot hold it. */
  private readLink(
    src: string,
    read: () => Tokens.Link | Tokens.Image | undefined,
  ): Tokens.Link | Tokens.Image | undefined {
    const { state } = this.lexer;
    const { inLink } = state;
    // A link inside another one would be two links on the same text.
    if (inLink && !src.startsWith("!")) return undefined;
    const token = read();
    state.inLink = inLink;
    return token && !isEmptyLink(token) ? withDecodedTarget(token) : undefined;
  }

  override autolink(src: string): Tokens.Link | undefined {
    return withPlainText(super.autolink(src));
  }

  override url(src: string): Tokens.Link | undefined {
    return withPlainText(super.url(src));
  }
}

type Reading = {
  source: string;
  underline: number;
  block: number;
  tokens: Token[];
  isCut: boolean;
  isInItem: boolean;
};
const newReading = (
  source: string,
  tokens: Token[],
  isInItem = false,
): Reading => ({
  source,
  underline: -1,
  block: -1,
  tokens,
  isCut: false,
  isInItem,
});

/** marked's lexer with a bound on its work and Weaver's rules for link definitions. */
class DocumentLexer extends Lexer {
  readonly run: Run;
  /** Whether the inline text at hand starts a line. */
  startsLine = false;
  private readonly blocksOnly: boolean;
  private blockDepth: number;
  private inlineDepth = 0;
  /** The blocks being read: their source, the next line of `=` or `-` in it, the next block of
   *  `startsBlock` below a line, the tokens so far and whether a text among them was cut. */
  private reading: Reading = newReading("", []);

  constructor(
    options: MarkedOptions = {},
    mode: { nested?: boolean; blocksOnly?: boolean } = {},
  ) {
    super({
      ...options,
      // Every `start` hook searches the rest of the text for each paragraph and each word;
      // `paragraph` and `readInline` look for the few constructs that need one.
      extensions: options.extensions && {
        ...options.extensions,
        startBlock: undefined,
        startInline: undefined,
      },
      tokenizer: new DocumentTokenizer(),
    });
    const { rules } = this.tools;
    this.tools.rules = {
      ...rules,
      block: { ...rules.block, ...BLOCK_RULES },
      inline: { ...rules.inline, ...INLINE_RULES },
      // The text of a link is read with its escapes, or `\[` in it would start another link.
      other: { ...rules.other, outputLinkReplace: /(?!)/ },
    };
    this.run = currentRun ?? newRun();
    this.blockDepth = mode.nested ? 1 : 0;
    this.blocksOnly = mode.blocksOnly ?? false;
  }

  /** Whether the blocks being read stand in a numbered item or a task. */
  get isInItem(): boolean {
    return this.reading.isInItem;
  }

  private get tools(): DocumentTokenizer {
    return this.options.tokenizer as DocumentTokenizer;
  }

  acceptsDefinition({ tag, href, title }: Tokens.Def): boolean {
    if (this.blocksOnly) return true;
    const link = this.run.links[tag];
    // Inside a list item or quote the line would leave an empty bullet behind.
    return this.blockDepth === 1 && link?.href === href && link.title === title;
  }

  /** Whether a line of `=` or `-` follows in the text before a blank line. */
  isUnderlined(rest: string): boolean {
    const { reading } = this;
    const at = reading.source.length - rest.length;
    if (reading.underline < at) {
      const next = /\n(?: {0,3}(?:=+|-+) *(?=\n|$)|[ \t]*(?=\n))/g;
      next.lastIndex = at;
      reading.underline = next.exec(reading.source)?.index ?? Infinity;
    }
    const { underline } = reading;
    return /^\n {0,3}[=-]/.test(reading.source.slice(underline, underline + 5));
  }

  /** All of `raw` as one paragraph. */
  textBlock(raw: string): Tokens.Paragraph {
    const text = raw.trimEnd();
    return { type: "paragraph", raw, text, tokens: this.inline(text) };
  }

  /** Where the next block of `startsBlock` below the first line of `rest` starts in it. */
  nextBlock(rest: string): number {
    const { reading } = this;
    const { source, isInItem } = reading;
    const at = source.length - rest.length;
    if (reading.block <= at) {
      const lines = new RegExp(isInItem ? ITEM_LINE_RE : BLOCK_LINE_RE);
      lines.lastIndex = at;
      reading.block = source.length;
      for (let line; (line = lines.exec(source));) {
        const start = line.index + 1;
        if (!this.tools.startsBlock(source.slice(start), isInItem)) continue;
        reading.block = start;
        break;
      }
    }
    return reading.block - at;
  }

  /** marked copies a text for every line it adds to it, so a long one is read in parts. */
  cutText(): void {
    const last = this.reading.tokens.at(-1);
    if (last?.type !== "text" || last.raw.length <= MAX_TEXT_PART) return;
    last.type = TEXT_PART;
    this.reading.isCut = true;
  }

  /** Joins the parts of each text in `tokens`; what they queued since `queued` is replaced as well. */
  private joinText(tokens: Token[], queued: number): void {
    const joined: Token[] = [];
    const read = new Set<Token[] | undefined>();
    let parts: Tokens.Text[] = [];
    for (const token of tokens) {
      const isPart = token.type === TEXT_PART;
      if (isPart || parts.length > 0) parts.push(token as Tokens.Text);
      else joined.push(token);
      if (isPart || parts.length === 0) continue;
      const raw = parts.map((part) => part.raw).join("");
      const text = parts.map((part) => part.text).join("\n");
      for (const part of parts) read.add(part.tokens);
      joined.push({ type: "text", raw, text, tokens: this.inline(text) });
      parts = [];
    }
    for (const entry of this.inlineQueue.splice(queued))
      if (!read.has(entry.tokens)) this.inlineQueue.push(entry);
    tokens.length = 0;
    for (const token of joined) tokens.push(token);
  }

  override blockTokens(
    src: string,
    tokens?: Token[],
    lastParagraphClipped?: boolean,
  ): Token[];
  override blockTokens(
    src: string,
    tokens?: TokensList,
    lastParagraphClipped?: boolean,
  ): TokensList;
  override blockTokens(
    src: string,
    given?: Token[],
    lastParagraphClipped = false,
  ): Token[] {
    const tokens = given ?? [];
    // Only marked's own lists, which hand over an array, read bare text; the editor's blocks need paragraphs.
    if (!given) this.state.top = true;
    if (this.blockDepth >= MAX_BLOCK_DEPTH) {
      tokens.push(this.textBlock(src));
      this.state.top = true;
      return tokens;
    }
    const { reading } = this;
    const queued = this.inlineQueue.length;
    this.reading = newReading(src, tokens, !given && isItemBlocks(src));
    this.blockDepth++;
    try {
      super.blockTokens(src, tokens, lastParagraphClipped);
      if (this.reading.isCut) this.joinText(tokens, queued);
      return tokens;
    } finally {
      this.blockDepth--;
      this.reading = reading;
    }
  }

  override inlineTokens(src: string, tokens: Token[] = []): Token[] {
    if (this.blocksOnly) return tokens;
    // The stock reader finds it by a `text` token.
    if (EMPTY_PARAGRAPH_RE.test(src)) {
      tokens.push({ type: "text", raw: src, text: decodeText(src) });
      return tokens;
    }
    if (this.inlineDepth >= MAX_INLINE_DEPTH) {
      if (src) tokens.push(literal(src));
      return tokens;
    }
    const { startsLine } = this;
    this.inlineDepth++;
    try {
      this.readInline(src, tokens);
      return tokens;
    } finally {
      this.inlineDepth--;
      this.startsLine = startsLine;
    }
  }

  /** marked's own loop, but its scans are bounded and its preparations take linear time. */
  private readInline(source: string, tokens: Token[]): void {
    const { tools, run } = this;
    const links = linksFor(source, run);
    const covered = /[*_~]|\+\+/.test(source)
      ? coverMarks(source, links, tools.rules.inline)
      : source;
    const marks = new MarkRuns(covered);
    let lastPlus: number | undefined;
    const mark = (at: number, end: number, before: string) => {
      if (source.startsWith("++", at)) {
        lastPlus ??= lastPlusSigns(covered);
        if (lastPlus <= at) return undefined;
        const masked = covered.slice(at, end);
        return tools.underline(source.slice(at, end), masked, before);
      }
      if (!/[*_~]/.test(source[at]!)) return undefined;
      const { visited } = marks;
      const found = marks.markAt(source, at, before, end);
      run.scanned += marks.visited - visited;
      if (!found) return undefined;
      const { type, length, signs } = found;
      const raw = source.slice(at, at + length);
      const text = raw.slice(signs, -signs);
      return { type, raw, text, tokens: this.inlineTokens(text) } as Token;
    };
    let endOfCode: ReturnType<typeof codeEnds> | undefined;
    const codeSpan = (rest: string, at: number) => {
      const ticks = /^`+/.exec(rest)?.[0].length;
      if (!ticks) return undefined;
      endOfCode ??= codeEnds(source);
      const end = endOfCode(at, ticks);
      return end === undefined
        ? undefined
        : tools.codespan(rest.slice(0, end - at));
    };
    const visibleEnd = source.trimEnd().length;
    const spaces = /[ \t\n]|$/g;
    let space = -1;
    const nextSpace = (at: number): number => {
      spaces.lastIndex = at;
      if (space < at) space = spaces.exec(source)!.index;
      return space;
    };
    const openers = /\$|\+\+/g;
    let opener = -1;
    let before = "";
    for (let at = 0; at < source.length;) {
      const end = at + reachOf(run);
      const rest = source.slice(at, end);
      this.startsLine = at === 0 || source[at - 1] === "\n";
      const previous = before;
      before = "";
      const surplus = SURPLUS_SIGNS_RE.exec(rest)?.[0];
      const token: Token | undefined = surplus
        ? undefined
        : (this.extensionToken(rest, tokens) ??
          tools.escape(rest) ??
          tools.tag(rest) ??
          tools.link(rest) ??
          tools.reflink(rest, links) ??
          mark(at, end, previous) ??
          codeSpan(rest, at) ??
          (at + 1 < visibleEnd ? tools.br(rest) : undefined) ??
          tools.autolink(rest) ??
          (this.state.inLink || isInTagText(source, at)
            ? undefined
            : tools.url(rest)));
      // An address is read up to the next space before what is no part of it is cut off.
      if (/^(?:link|image)$/.test(token?.type ?? "") && !rest.startsWith("<"))
        run.scanned += Math.max(0, nextSpace(at) - at - token!.raw.length);
      if (token?.type === "br") {
        // Where a tag ends its line, both are one line break.
        LINE_END_RE.lastIndex = at + token.raw.length;
        if (!token.raw.endsWith("\n"))
          token.raw += LINE_END_RE.exec(source)?.[0] ?? "";
        dropSpacesAtEnd(tokens);
      }
      if (token) {
        at += token.raw.length;
        // A bracket that opens nothing may come back as text.
        pushToken(tokens, token.type === "text" ? literal(token.raw) : token);
        continue;
      }
      if (opener <= at) {
        openers.lastIndex = at + 1;
        opener = openers.exec(source)?.index ?? Infinity;
      }
      const raw =
        surplus ??
        tools.inlineText(source.slice(at, Math.min(end, opener)))!.raw;
      at += raw.length;
      before = raw.endsWith("_") ? previous : raw.slice(-1);
      pushToken(tokens, literal(raw));
    }
  }

  private extensionToken(src: string, tokens: Token[]): Token | undefined {
    for (const read of this.options.extensions?.inline ?? []) {
      const token = read.call({ lexer: this }, src, tokens);
      if (token) return token;
    }
    return undefined;
  }
}

/** Adds `token`; text joins the text before it. */
function pushToken(tokens: Token[], token: Token): void {
  const last = tokens.at(-1);
  if (token.type === "escape" && last?.type === "escape") {
    last.raw += token.raw;
    (last as Tokens.Escape).text += (token as Tokens.Escape).text;
  } else tokens.push(token);
}

function dropSpacesAtEnd(tokens: Token[]): void {
  const last = tokens.at(-1);
  if (last?.type !== "escape") return;
  last.text = withoutEnd((last as Tokens.Escape).text, " \t\r\n");
  if (last.text === "") tokens.pop();
}

/** A marked instance of its own, so extensions registered elsewhere never reach it. */
export function documentMarked(): Marked {
  const instance = new Marked();
  instance.Lexer = DocumentLexer as unknown as Marked["Lexer"];
  // The Markdown manager lexes the content below a task item this way.
  instance.lexer = (src, options) =>
    new DocumentLexer(options ?? instance.defaults, { nested: true }).lex(src);
  return instance;
}

function linkDefinitions(markdown: string, defaults: MarkedOptions): Links {
  const links = noLinks();
  if (!markdown.includes("]:")) return links;
  // Without the editor's own blocks, which never call `def` for some list items.
  const options = { ...defaults, extensions: null };
  const lexer = new DocumentLexer(options, { blocksOnly: true });
  lexer.lex(markdown);
  const named = new Set(
    [...markdown.matchAll(NAMED_LABEL_RE)].map(([, full, short]) =>
      tagOf(full ?? short!),
    ),
  );
  for (const [label, link] of Object.entries(lexer.tokens.links)) {
    // Footnotes (`[^1]: note`) share the form but are no links.
    if (label.startsWith("^")) continue;
    if (named.has(label) || LINK_TARGET_RE.test(link.href ?? ""))
      links[label] = link;
  }
  return links;
}

/** Runs `parse` so that a definition is hidden only when the text links to it. */
export function withLinkDefinitions<T>(
  markdown: string,
  { defaults }: Marked,
  parse: () => T,
): T {
  const outer = currentRun;
  try {
    let run = newRun(linkDefinitions(markdown, defaults));
    for (let round = 0; ; round++) {
      currentRun = run;
      const result = parse();
      const labels = Object.keys(run.links);
      const used = labels.filter((label) => run.used.has(label));
      if (used.length === labels.length) return result;
      const links = noLinks();
      if (round < MAX_NARROWING_ROUNDS)
        for (const label of used) links[label] = run.links[label]!;
      run = newRun(links, run.scanned);
    }
  } finally {
    currentRun = outer;
  }
}
