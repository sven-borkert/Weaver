import {
  Lexer,
  Marked,
  Tokenizer,
  type MarkedOptions,
  type Token,
  type Tokens,
  type TokensList,
} from "marked";

type Links = TokensList["links"];

/** Link definitions the current parse may resolve and hide, and the labels its text used. */
type Definitions = { links: Links; used: Set<string> };
let definitions: Definitions | undefined;

const LABEL_RE = /\[((?:\\[\s\S]|[^[\]\\])+)\]/g;

/** The links `text` can use; marked goes through all of them for every piece of text. */
function linksFor(text: string): Links {
  const links = Object.create(null) as Links;
  for (const [, label] of text.matchAll(LABEL_RE)) {
    const tag = label!.replace(/\s+/g, " ").toLowerCase();
    const link = definitions?.links[tag];
    if (link) links[tag] = link;
  }
  return links;
}

// `[build]: failed` has the form of a definition, so only a target that looks like one counts.
const LINK_TARGET_RE =
  /^(?:[a-z][a-z\d+.-]*:\/\/|mailto:|www\.|#|\.{0,2}\/)|\.[a-z][a-z\d]{1,4}(?:#.*)?$/i;
const MAX_NARROWING_ROUNDS = 3;

class DocumentTokenizer extends Tokenizer {
  private get document(): DocumentLexer {
    return this.lexer as DocumentLexer;
  }

  override def(src: string): Tokens.Def | undefined {
    const token = super.def(src);
    if (!token || !definitions) return token;
    const link = definitions.links[token.tag];
    // Inside a list item or quote the line would leave an empty bullet behind.
    const accepted =
      this.document.atTopLevel &&
      link?.href === token.href &&
      link.title === token.title;
    return accepted ? token : undefined;
  }

  override reflink(src: string, links: Links) {
    // A definition line that stayed visible must not turn its own label into a link.
    if (this.document.startsLine(src) && this.rules.block.def.test(src)) {
      const text: Tokens.Text = { type: "text", raw: "[", text: "[" };
      return text;
    }
    const recorded = new Proxy(links, {
      get(target, label) {
        const link = target[label as string];
        if (link) definitions?.used.add(label as string);
        return link;
      },
    });
    return super.reflink(src, recorded);
  }
}

/** marked's lexer with the context its tokenizer needs but does not get. */
class DocumentLexer extends Lexer {
  private depth: number;
  private inlineSource = "";
  private readonly blocksOnly: boolean;

  constructor(
    options: MarkedOptions = {},
    mode: { nested?: boolean; blocksOnly?: boolean } = {},
  ) {
    super({ ...options, tokenizer: new DocumentTokenizer() });
    this.depth = mode.nested ? 1 : 0;
    this.blocksOnly = mode.blocksOnly ?? false;
  }

  get atTopLevel(): boolean {
    return this.depth === 1;
  }

  startsLine(rest: string): boolean {
    const before = this.inlineSource.length - rest.length;
    return before === 0 || this.inlineSource[before - 1] === "\n";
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
    tokens: Token[] = [],
    lastParagraphClipped = false,
  ): Token[] {
    this.depth++;
    try {
      return super.blockTokens(src, tokens, lastParagraphClipped);
    } finally {
      this.depth--;
    }
  }

  override inlineTokens(src: string, tokens: Token[] = []): Token[] {
    if (this.blocksOnly) return tokens;
    const { inlineSource } = this;
    const { links } = this.tokens;
    this.inlineSource = src;
    this.tokens.links = linksFor(src);
    try {
      return super.inlineTokens(src, tokens);
    } finally {
      this.inlineSource = inlineSource;
      this.tokens.links = links;
    }
  }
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
  const links = Object.create(null) as Links;
  if (!markdown.includes("]:")) return links;
  definitions = undefined;
  // Without the editor's own blocks, which never call `def` for some list items.
  const options = { ...defaults, extensions: null };
  const lexer = new DocumentLexer(options, { blocksOnly: true });
  lexer.lex(markdown);
  for (const [label, link] of Object.entries(lexer.tokens.links))
    // Footnotes (`[^1]: note`) share the form but are no links.
    if (!label.startsWith("^") && LINK_TARGET_RE.test(link.href ?? ""))
      links[label] = link;
  return links;
}

/** Runs `parse` so that a definition is hidden only when the text links to it. */
export function withLinkDefinitions<T>(
  markdown: string,
  { defaults }: Marked,
  parse: () => T,
): T {
  const outer = definitions;
  try {
    let links = linkDefinitions(markdown, defaults);
    for (let round = 0; ; round++) {
      const labels = Object.keys(links);
      definitions = { links, used: new Set() };
      const result = parse();
      const { used } = definitions;
      if (labels.every((label) => used.has(label))) return result;
      const next = Object.create(null) as Links;
      if (round < MAX_NARROWING_ROUNDS)
        for (const label of labels)
          if (used.has(label)) next[label] = links[label]!;
      links = next;
    }
  } finally {
    definitions = outer;
  }
}
