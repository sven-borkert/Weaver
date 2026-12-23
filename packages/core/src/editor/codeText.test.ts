import type { JSONContent } from "@tiptap/core";
import { describe, expect, it } from "vitest";
import { parseDocumentBody, serializeDocumentBody } from "./markdown";

const SOURCES = [
  "CREATE FUNCTION f() RETURNS int AS $$ BEGIN RETURN 1; END $$;",
  "echo $x$ $HOME",
  "a &amp; b &lt;p&gt; &nbsp;",
  "a & b < c > d",
  String.raw`\$x$ \[^1\] \*`,
  "[^1] a[^2]",
  "https://a.b/?c=1&amp;d=2",
];

const paragraph = (...content: JSONContent[]): JSONContent => ({
  type: "paragraph",
  content,
});
const code = (text: string): JSONContent => ({
  type: "text",
  marks: [{ type: "code" }],
  text,
});

describe("text in code", () => {
  it.each(SOURCES)("is written as it is in a code block: %s", (source) => {
    const markdown = `\`\`\`sql\n${source}\n\`\`\`\n`;
    expect(serializeDocumentBody(parseDocumentBody(markdown))).toBe(markdown);
  });

  it.each(SOURCES)("is written as it is in a line: %s", (source) => {
    const document = { type: "doc", content: [paragraph(code(source))] };
    const markdown = `\`${source}\`\n`;
    expect(serializeDocumentBody(document)).toBe(markdown);
    expect(parseDocumentBody(markdown)).toEqual(document);
  });

  it.each(SOURCES)("is written as it is in a table cell: %s", (source) => {
    const cell = (type: string, text: string): JSONContent => ({
      type,
      content: [paragraph(code(text))],
    });
    const row = (type: string, text: string): JSONContent => ({
      type: "tableRow",
      content: [cell(type, text)],
    });
    const markdown = serializeDocumentBody({
      type: "doc",
      content: [
        {
          type: "table",
          content: [row("tableHeader", "head"), row("tableCell", source)],
        },
      ],
    });
    expect(markdown).toContain(`\`${source}\``);
    expect(JSON.stringify(parseDocumentBody(markdown))).toContain(
      JSON.stringify(source),
    );
  });
});
