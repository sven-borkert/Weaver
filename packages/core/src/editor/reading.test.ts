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

describe("emphasis beside links", () => {
  const linked = (
    value: string,
    href: string,
    title: string | null = null,
  ) => ({
    type: "text",
    marks: [{ type: "link", attrs: { href, title } }],
    text: value,
  });
  const italic = (value: string): JSONContent => ({
    type: "text",
    marks: [{ type: "italic" }],
    text: value,
  });

  it.each<[string, JSONContent[]]>([
    [
      "[x](<a(b.md>) *y* [z](<c)d.md>)",
      [linked("x", "a(b.md"), italic("y"), linked("z", "c)d.md")],
    ],
    [
      '[x](a.md "b(") *y* [z](c.md ")")',
      [linked("x", "a.md", "b("), italic("y"), linked("z", "c.md", ")")],
    ],
    [
      "[x](a.md 'b(') *y* [z](c.md ')')",
      [linked("x", "a.md", "b("), italic("y"), linked("z", "c.md", ")")],
    ],
    [
      "[x](a_(b_(c)_d)_e.md) *y*",
      [linked("x", "a_(b_(c)_d)_e.md"), italic("y")],
    ],
  ])("is read: %s", (markdown, [first, ...rest]) => {
    const spaced = rest.flatMap((node) => [text(" "), node]);
    expect(read(markdown)).toEqual([paragraph(first!, ...spaced)]);
  });

  it("is read in parentheses that hold no target", () => {
    expect(read("[Note](see *this* page)")).toEqual([
      paragraph(text("[Note](see "), italic("this"), text(" page)")),
    ]);
  });

  it("does not end in the target of a link whose text is code with a backtick", () => {
    for (const target of ["a_b*c**.md", "https://a.b/c`d"]) {
      const [node] = parseDocumentBody(
        `**a [\`\` b\`c \`\`](${target})** *d* \\\``,
      ).content!;
      const [a, linked, , d] = node!.content!;
      expect(a).toMatchObject({ text: "a ", marks: [{ type: "bold" }] });
      expect(linked!.text).toBe("b`c");
      expect(linked!.marks!.map(({ type }) => type).sort()).toEqual([
        "bold",
        "code",
        "link",
      ]);
      expect(d).toMatchObject({ text: "d", marks: [{ type: "italic" }] });
    }
  });

  it("does not end in the target of a link with brackets in its text", () => {
    const [{ content }] = read("*x [a [b]](c*d.md) y*") as [JSONContent];
    expect(content!.map((node) => [node.text, node.marks!.length])).toEqual([
      ["x ", 1],
      ["a [b]", 2],
      [" y", 1],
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

describe("a backtick in a cell", () => {
  const table = (...rows: JSONContent[]): JSONContent => ({
    type: "table",
    content: rows,
  });

  it.each<[string, JSONContent]>([
    [
      "| a`b | c`d |\n| - | - |\n| e`f | g`h |\n",
      table(
        row("tableHeader", [text("a`b")], [text("c`d")]),
        row("tableCell", [text("e`f")], [text("g`h")]),
      ),
    ],
    [
      "| a | b |\n| - | - |\n| `c|d` | ` |\n",
      table(
        row("tableHeader", [text("a")], [text("b")]),
        row("tableCell", [code("c|d")], [text("`")]),
      ),
    ],
    [
      "| a | b | c |\n| - | - | - |\n| d`e | f`g |\n",
      table(
        row("tableHeader", [text("a")], [text("b")], [text("c")]),
        row("tableCell", [text("d`e")], [text("f`g")], []),
      ),
    ],
  ])("is no code with one in the next cell: %j", (markdown, node) => {
    expect(read(markdown)).toEqual([node]);
  });

  it("in the target of a link does not take in the code beside it", () => {
    const [node] = read("| [a](https://b.c/d`e) | `f` |\n| - | - |\n");
    expect(node!.type).toBe("table");
    const cells = node!.content![0]!.content!;
    expect(cells.map((cell) => cell.content![0]!.content![0]!.text)).toEqual([
      "a",
      "f",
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

  it.each([
    "<pre>\n  a\n\n    b\n\tc\n\n\td\n</pre>",
    "<script>\nif (a) {\n\n  b();\n}\n</script>",
    "<pre>\n$a\n\nb$\n</pre>",
    'a <a href="https://example.com/b">c</a> d',
    "<img src='https://example.com/a.png' alt=b>",
    '<a title="b" href="mailto:c@example.com">d</a>',
    '<a title="see www.example.com" href="d">e</a>',
  ])(
    "stays the same text without links however often it is saved: %s",
    (markdown) => {
      let saved = markdown;
      for (let round = 0; round < 3; round++) {
        const { content: blocks = [] } = parseDocumentBody(saved);
        const lines = blocks.flatMap(({ content = [] }) => content);
        expect(lines.map((node) => node.text ?? "\n").join("")).toBe(markdown);
        expect(JSON.stringify(lines)).not.toContain('"marks"');
        saved = serializeDocumentBody(parseDocumentBody(saved));
      }
    },
  );

  it("links an address in quotes outside a tag", () => {
    for (const before of ['a="', "&lt;b&gt; c='", '&lt;b c="d"&gt; "']) {
      const [{ content = [] } = {}] = read(`${before}https://example.com/e" f`);
      expect(content[1]).toEqual({
        type: "text",
        text: "https://example.com/e",
        marks: [expect.objectContaining({ type: "link" })],
      });
    }
  });
});
