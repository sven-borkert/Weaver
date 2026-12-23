import { describe, expect, it } from "vitest";
import {
  appendDocumentBlocks,
  parseDocumentBody,
  serializeDocumentBody,
} from "./markdown";

const SIZE = 100_000;
const LIMIT_MS = 20_000;

const repeat = (unit: string, length = SIZE) =>
  unit.repeat(Math.ceil(length / unit.length));
const nested = (marker: string) =>
  Array.from({ length: 300 }, (_, level) => `${"  ".repeat(level)}${marker} a`);

// Reading each of them once took half a minute or longer, while nothing else in the process could run.
const SLOW: Record<string, string> = {
  "one-letter paragraphs": repeat("a\n\n"),
  "headings below text": repeat("a\n# b\n"),
  "lines below a bullet": `- a\n${repeat("a\n")}`,
  "lines below the code in a quote": repeat("> ```\nb\n"),
  "lines that look like tables": repeat("a|b\n-|-|-\n"),
  "starts of formula blocks": repeat("$$\n"),
  "starts of tags": repeat("<"),
  "stars with one at the end that closes": `${repeat("*a ")}b*`,
  "marks in each other": `${repeat("**a _b ", SIZE / 2)}${repeat("b_ a** ", SIZE / 2)}`,
  "blank lines in a bullet": `- a\n${repeat("\n")}  b\n`,
  "blank lines in a numbered item": `1. a\n${repeat("\n")}  b\n`,
  "blank lines in a task": `- [ ] a\n${repeat("\n")}  b\n`,
  "blank lines in code": `\`\`\`\na\n${repeat("\n")}b\n\`\`\`\n`,
  "spaces in a link": `[a](${repeat(" ", 2 * SIZE)}b`,
  "no-break spaces in a link": `[a](${repeat("\u00a0", SIZE / 5)}b`,
  "no-break spaces in a link between marks": `*a [a](x${repeat("\u00a0", 2 * SIZE)}b*`,
  "line breaks and no-break spaces": `a${repeat("\u00a0  \n", 5 * SIZE)}b`,
  "tildes below text": `a\n${repeat("~", 4 * SIZE)}`,
  "tildes below a quote": `> a\n${repeat("~", 3 * SIZE)}`,
  "spaces in a numbered item": `1. ${repeat("\u00a0", 3 * SIZE)}b\u2028c`,
  "spaces in a task": `- [ ] ${repeat("\u00a0", 3 * SIZE)}b\u2028c`,
  "tildes in a table": `| a |\n| - |\n${repeat("~", 2 * SIZE)}`,
  "brackets behind an address": `http://a.b/${repeat(")", 4 * SIZE)}`,
  "references behind an address": `http://a.b/${repeat("&a;", 4 * SIZE)}`,
  "links without a space between them": repeat("[a](b)", 12 * SIZE),
  "links with a no-break space between them": repeat("[a](b)\u00a0", 12 * SIZE),
  "tables with too few cells": repeat("a|b\n-|-\nc\n", 3 * SIZE),
  "pictures without a space between them": repeat("![a](b)", 12 * SIZE),
  "addresses without a space between them": repeat("http://a.b/(", 12 * SIZE),
  "addresses with a mark before them": repeat("_a@b.cb&", 2 * SIZE),
  "link titles before a definition": `${repeat("[a](b (c ", 2 * SIZE)}\n\n[a]: b.md`,
  "a run of stars": `${repeat("*", 12 * SIZE)}b*`,
  "formula blocks below text": repeat("a\n$$\nb\n$$\n", 12 * SIZE),
  "link titles without an end": repeat("[a](b (c "),
  "link targets without an end": repeat("[a](b"),
  "comments without an end": repeat("<!-- a "),
};

// Without a bound each of them overflows the call stack.
const DEEP: Record<string, string> = {
  quotes: repeat(">"),
  "bullets in one line": repeat("* - "),
  bullets: nested("-").join("\n"),
  "numbered items": nested("1.").join("\n"),
  tasks: nested("- [ ]").join("\n"),
  "bullets in quotes": repeat("> - "),
  tags: `${repeat("<b>")}a${repeat("</b>")}`,
  brackets: `${repeat("[")}a${repeat("](b)")}`,
};

/** Quotes that are one level less deep in each line, with a line of text below them. */
const stairs = (levels: number) =>
  `${Array.from({ length: levels }, (_, level) => `${">".repeat(levels - level)} a`).join("\n")}\nb\n`;

it("a quote that gets less deep with each line is read in time", () => {
  const started = performance.now();
  const { content } = parseDocumentBody(stairs(24));
  expect(performance.now() - started).toBeLessThan(LIMIT_MS);
  const text = JSON.stringify(content).match(/(?<="text":").*?(?=")/g)!;
  expect(text.join("\\n")).toBe(`${"a\\n".repeat(24)}b`);
});

it("a few quotes in each other go on in the line below them", () => {
  const { content } = parseDocumentBody(stairs(6));
  expect(content?.map(({ type }) => type)).toEqual(["blockquote"]);
});

describe("a table whose rows are shorter than its head", () => {
  const wide = (columns: number, rows: number) =>
    `|${"a|".repeat(columns)}\n|${"-|".repeat(columns)}\n${"b\n".repeat(rows)}`;

  it("is filled up", () => {
    const [table] = parseDocumentBody(wide(50, 100)).content!;
    expect(table).toMatchObject({ type: "table" });
    expect(table!.content).toHaveLength(101);
    expect(table!.content!.at(-1)!.content).toHaveLength(50);
  });

  it("stays text before it fills the memory", () => {
    const markdown = wide(500, 1_000);
    const { content } = parseDocumentBody(markdown);
    expect(content?.map(({ type }) => type)).toEqual(["paragraph"]);
  });

  it("stays text when many of them would fill it", () => {
    const markdown = Array<string>(20).fill(wide(100, 500)).join("\n");
    const types = parseDocumentBody(markdown).content!.map(({ type }) => type);
    expect(types).toHaveLength(20);
    expect(types.filter((type) => type === "table").length).toBeLessThan(10);
  });
});

it("a long text full of signs that open nothing keeps its links", () => {
  const href = `https://example.com/${"path/".repeat(100)}end`;
  const signs = "see [12] and snake_case_name! or List<int, long> here ";
  const paragraph = `${signs.repeat(40)}[target](${href})\n\n`;
  const { content } = parseDocumentBody(paragraph.repeat(400));
  const links = content!.map((block) => block.content!.at(-1));
  const isLink = (node: (typeof links)[number]) =>
    node?.text === "target" && node.marks?.[0]?.attrs?.href === href;
  expect(links.filter(isLink)).toHaveLength(400);
});

describe("a long text", () => {
  it.each(Object.entries(SLOW))(
    "of %s is read in time",
    (_name, markdown) => {
      const started = performance.now();
      parseDocumentBody(markdown);
      expect(performance.now() - started).toBeLessThan(LIMIT_MS);
    },
    600_000,
  );

  // Every one of them starts a mark, and no sign or only a wrong one at the end could close it.
  it.each(["_\u0301", ",*a", "~a/", "**a ", "*_a"])(
    "of the signs %j is read at once",
    (signs) => {
      const markdown = `${repeat(signs)} b*`;
      const started = performance.now();
      parseDocumentBody(markdown);
      expect(performance.now() - started).toBeLessThan(1_000);
    },
    600_000,
  );

  it("of links and formatted words is written in time", () => {
    const document = parseDocumentBody(repeat("**a** http://b.c "));
    const started = performance.now();
    serializeDocumentBody(document);
    expect(performance.now() - started).toBeLessThan(LIMIT_MS);
  });

  it.each(["www.a(", "www.a>"])(
    "of %s is written in time",
    (address) => {
      const text = `${repeat(address, 8 * SIZE)}_`;
      const paragraph = {
        type: "paragraph",
        content: [{ type: "text", text }],
      };
      const started = performance.now();
      serializeDocumentBody({ type: "doc", content: [paragraph] });
      expect(performance.now() - started).toBeLessThan(LIMIT_MS);
    },
    600_000,
  );

  it("of spaces in a table cell is written in time", () => {
    const cell = `a${repeat(" ", 3 * SIZE)}b`;
    const document = parseDocumentBody("| x |\n| - |\n| y |\n");
    const [paragraph] =
      document.content![0]!.content![1]!.content![0]!.content!;
    paragraph!.content = [{ type: "text", text: cell }];
    const started = performance.now();
    const written = serializeDocumentBody(document);
    expect(performance.now() - started).toBeLessThan(LIMIT_MS);
    expect(written).toContain("| a b |");
  });

  it("of spaces gets blocks below it in time", () => {
    const body = `a${repeat(" ", 3 * SIZE)}b`;
    const block = { type: "paragraph", content: [{ type: "text", text: "c" }] };
    const started = performance.now();
    const joined = appendDocumentBlocks(`${body} \n\n`, [block]);
    expect(performance.now() - started).toBeLessThan(LIMIT_MS);
    expect(joined).toBe(`${body}\n\nc\n`);
  });

  it.each(Object.entries(DEEP))("of nested %s is read", (_name, markdown) => {
    expect(() => parseDocumentBody(markdown)).not.toThrow();
  });
});
