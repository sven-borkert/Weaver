import type { JSONContent } from "@tiptap/core";
import { describe, expect, it } from "vitest";
import {
  parseDocumentBody,
  serializeDocumentBody,
  validateDocumentContent,
} from "./markdown";

const ID = "6f1f39d4-3f6a-4b7e-9a80-0a4c3a3f1b2c";

const read = (markdown: string): JSONContent[] => {
  const document = parseDocumentBody(markdown);
  validateDocumentContent(document);
  // What was read has to come back from a save as well.
  expect(parseDocumentBody(serializeDocumentBody(document))).toEqual(document);
  return document.content ?? [];
};
const text = (value: string): JSONContent => ({ type: "text", text: value });
const paragraph = (...content: JSONContent[]): JSONContent => ({
  type: "paragraph",
  content,
});
const quote = (...content: JSONContent[]): JSONContent => ({
  type: "blockquote",
  content,
});
const bullets = (...texts: string[]): JSONContent => ({
  type: "bulletList",
  content: texts.map((value) => ({
    type: "listItem",
    content: [paragraph(text(value))],
  })),
});
const row = (type: string, ...cells: JSONContent[][]): JSONContent => ({
  type: "tableRow",
  content: cells.map((content) => ({ type, content: [paragraph(...content)] })),
});
const code = (value: string): JSONContent => ({
  type: "text",
  marks: [{ type: "code" }],
  text: value,
});

describe("right behind a word", () => {
  it.each<[string, JSONContent]>([
    ["a$x$", { type: "inlineMath", attrs: { source: "x" } }],
    ["a$$x$$", { type: "inlineMath", attrs: { source: "x" } }],
    ["a<br>", { type: "hardBreak" }],
    [
      `a[b](weaver://document/${ID})`,
      {
        type: "crossref",
        attrs: { targetType: "document", targetId: ID, label: "b" },
      },
    ],
    ["a`b`", code("b")],
  ])("%s is read", (markdown, node) => {
    expect(parseDocumentBody(markdown).content).toEqual([
      paragraph(text("a"), node),
    ]);
  });

  it("a resized picture is read", () => {
    expect(read('a<img src="b.png" alt="c" width="40">\n')).toEqual([
      paragraph(text("a")),
      {
        type: "image",
        attrs: { src: "b.png", alt: "c", title: null, width: 40 },
      },
    ]);
  });
});

describe("a table", () => {
  it("with a pipe in code does not swallow the line below it", () => {
    expect(read("| a |\n| - |\n| `b|c` |\n# d\n")).toEqual([
      {
        type: "table",
        content: [
          row("tableHeader", [text("a")]),
          row("tableCell", [code("b|c")]),
        ],
      },
      { type: "heading", attrs: { level: 1 }, content: [text("d")] },
    ]);
  });

  it("starts right below a line of text", () => {
    expect(read("a\n| b |\n| - |\n")).toEqual([
      paragraph(text("a")),
      { type: "table", content: [row("tableHeader", [text("b")])] },
    ]);
  });

  it("keeps a pipe in code in its cell", () => {
    expect(read("a\n| `b|c` | d |\n| - | - |\n| `` e`|f `` | g |\n")).toEqual([
      paragraph(text("a")),
      {
        type: "table",
        content: [
          row("tableHeader", [code("b|c")], [text("d")]),
          row("tableCell", [code("e`|f")], [text("g")]),
        ],
      },
    ]);
  });
});

describe("a quote", () => {
  it("without text can be saved and opened", () => {
    expect(read(">\n")).toEqual([quote(paragraph())]);
  });

  it("goes on in unmarked lines only as text", () => {
    expect(read("> a\nb\n> c\n")).toEqual([quote(paragraph(text("a\nb\nc")))]);
    expect(read("> - a\nb\n\nc\n")).toEqual([
      quote(bullets("a\nb")),
      paragraph(text("c")),
    ]);
    expect(read("> - a\n- b\n")).toEqual([quote(bullets("a")), bullets("b")]);
    expect(read("> # a\nb\n")).toEqual([
      quote({ type: "heading", attrs: { level: 1 }, content: [text("a")] }),
      paragraph(text("b")),
    ]);
  });
});

describe("HTML", () => {
  it.each([
    "<details>\n<summary>a</summary>\nb\n</details>",
    "<!-- a\nb -->",
    'a <span class="b">c</span> d',
    "a <!-- b --> c",
    "<div>\n\n*a* b",
  ])("stays visible: %s", (markdown) => {
    const shown = JSON.stringify(read(markdown)).replaceAll('\\"', '"');
    for (const part of markdown.split(/[*\n]+/)) expect(shown).toContain(part);
  });
});
