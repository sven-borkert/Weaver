import { describe, expect, it } from "vitest";
import { parseDocumentBody, serializeDocumentBody } from "./markdown";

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

  it("of links and formatted words is written in time", () => {
    const document = parseDocumentBody(repeat("**a** http://b.c "));
    const started = performance.now();
    serializeDocumentBody(document);
    expect(performance.now() - started).toBeLessThan(LIMIT_MS);
  });

  it.each(Object.entries(DEEP))("of nested %s is read", (_name, markdown) => {
    expect(() => parseDocumentBody(markdown)).not.toThrow();
  });
});
