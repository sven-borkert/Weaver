import type { JSONContent } from "@tiptap/core";
import { describe, expect, it } from "vitest";
import {
  parseDocumentBody,
  serializeDocumentBody,
  validateDocumentContent,
} from "./markdown";

const text = (value: string, ...marks: string[]): JSONContent => ({
  type: "text",
  ...(marks.length ? { marks: marks.map((type) => ({ type })) } : {}),
  text: value,
});
const br: JSONContent = { type: "hardBreak" };
const paragraph = (...content: JSONContent[]): JSONContent => ({
  type: "paragraph",
  content,
});
const heading = (...content: JSONContent[]): JSONContent => ({
  type: "heading",
  attrs: { level: 2 },
  content,
});
const item = (...content: JSONContent[]): JSONContent => ({
  type: "listItem",
  content,
});
const bullets = (...content: JSONContent[]): JSONContent => ({
  type: "bulletList",
  content,
});
const numbers = (...content: JSONContent[]): JSONContent => ({
  type: "orderedList",
  content,
});
const numbersFrom = (start: number, ...items: JSONContent[]): JSONContent => ({
  ...numbers(...items),
  attrs: { start },
});
const letteredFrom = (
  start: number,
  type: string,
  ...items: JSONContent[]
): JSONContent => ({ ...numbers(...items), attrs: { start, type } });
const picture: JSONContent = {
  type: "image",
  attrs: { src: "a.png", alt: "b", title: null },
};
const cell = (value: string): JSONContent => ({
  type: "tableHeader",
  content: [paragraph(text(value))],
});
const table: JSONContent = {
  type: "table",
  content: [{ type: "tableRow", content: [cell("a"), cell("b")] }],
};
const mathBlock = (source: string): JSONContent => ({
  type: "mathBlock",
  attrs: { source },
});
const quote = (...content: JSONContent[]): JSONContent => ({
  type: "blockquote",
  content,
});
const math = (source: string): JSONContent => ({
  type: "inlineMath",
  attrs: { source },
});
const tasks = (...items: JSONContent[][]): JSONContent => ({
  type: "taskList",
  content: items.map((content) => ({
    type: "taskItem",
    attrs: { checked: false },
    content,
  })),
});
const code = (language: string | null, value: string): JSONContent => ({
  type: "codeBlock",
  attrs: { language },
  content: [text(value)],
});

function reopened(...content: JSONContent[]): JSONContent[] {
  const document = { type: "doc", content };
  validateDocumentContent(document);
  const again = parseDocumentBody(serializeDocumentBody(document));
  validateDocumentContent(again);
  return again.content ?? [];
}

const UNCHANGED: Record<string, JSONContent[]> = {
  "a lettered list right below other lists in an item": [
    numbers(
      item(
        paragraph(text("a")),
        bullets(item(paragraph(text("b")))),
        letteredFrom(2, "a", item(paragraph(text("c")))),
        numbers(item(paragraph(text("d")))),
        letteredFrom(2, "i", item(paragraph(text("e")))),
      ),
    ),
  ],
  "a line break in a heading": [heading(text("a"), br, text("b"))],
  "a heading that ends with number signs": [heading(text("a ##"))],
  "a heading of number signs": [heading(text("##"))],
  "an empty first bullet": [
    bullets(item(paragraph()), item(paragraph(text("a")))),
  ],
  "an empty bullet list": [bullets(item(paragraph()))],
  "an empty bullet in a numbered item": [
    numbers(item(paragraph(text("a")), bullets(item(paragraph())))),
  ],
  "an empty bullet in another": [
    bullets(
      item(paragraph(text("a")), bullets(item(paragraph()))),
      item(paragraph(text("b")), bullets(item(paragraph()), item(paragraph()))),
    ),
  ],
  "a line of dashes in a paragraph": [paragraph(text("a"), br, text("--"))],
  "one equals sign in a paragraph": [paragraph(text("a"), br, text("="))],
  "lines that look like a table": [
    paragraph(text("a|b"), br, text("-|-"), br, text("c|d")),
  ],
  "a line with a colon and a dash": [paragraph(text("a"), br, text(":-"))],
  "text between number signs": [paragraph(text("# a #"))],
  "a line of no-break spaces in a list item": [
    numbers(item(paragraph(text("a"), br, text("\u00a0"), br, text("b")))),
  ],
  "no-break spaces that indent a line": [
    paragraph(text("\u00a0\u00a0a"), br, text("\u00a0b\u00a0")),
  ],
  "a quote below a numbered list in an item": [
    bullets(
      item(
        paragraph(text("a")),
        numbers(item(paragraph(text("b")))),
        quote(paragraph(text("c"))),
      ),
    ),
  ],
  "indented code in a numbered item": [
    numbers(
      item(paragraph(text("a")), code("yaml", "a:\n  b:\n    - c")),
      item(paragraph(text("b"))),
    ),
  ],
  "code with numbers and blank lines in a numbered item": [
    numbers(
      item(paragraph(text("a")), code(null, "1. b\n\n2. c\n- d")),
      item(paragraph(text("e"))),
    ),
  ],
  "lists in a bullet of a numbered item": [
    numbers(
      item(
        paragraph(text("a")),
        bullets(
          item(paragraph(text("b")), bullets(item(paragraph(text("c"))))),
          item(paragraph(text("d")), numbers(item(paragraph(text("e"))))),
          item(paragraph(text("f"))),
        ),
      ),
      item(paragraph(text("g"))),
    ),
  ],
  "blocks in a bullet of a numbered item": [
    numbers(
      item(
        paragraph(text("a")),
        bullets(
          item(
            paragraph(text("b")),
            paragraph(text("c")),
            code(null, "1. d\n   e"),
            quote(paragraph(text("f"))),
          ),
        ),
      ),
    ),
  ],
  "blocks below a numbered list in a numbered item": [
    numbers(
      item(
        paragraph(text("a")),
        numbers(item(paragraph(text("b")), code(null, "c\n  d"))),
        paragraph(text("e")),
        numbers(item(paragraph(text("f")))),
        bullets(item(paragraph(text("g")))),
      ),
      item(paragraph(text("h"))),
    ),
  ],
  "an empty paragraph below a numbered list": [
    numbers(item(paragraph(text("a")))),
    paragraph(),
    paragraph(text("b")),
  ],
  "line breaks in a row": [
    paragraph(text("a"), br, br, text("b"), br, br, br, text("c")),
  ],
  "line breaks in a row in list items": [
    bullets(
      item(paragraph(text("a"), br, br, text("b"))),
      item(paragraph(text("c"))),
    ),
    numbers(
      item(paragraph(text("a"), br, br, text("b"))),
      item(paragraph(text("c"))),
    ),
  ],
  "a line break at the start": [paragraph(br, text("a"))],
  "lines with spaces in front of them": [
    paragraph(text("a"), br, text("  b"), br, br, text(" c"), br, text("\td")),
    quote(paragraph(text("a"), br, text("    b"))),
    heading(text("a"), br, text("  b")),
  ],
  "overlapping bold and italic text": [
    paragraph(
      text("a", "bold"),
      text("b", "italic", "bold"),
      text("c", "italic"),
      text(" d "),
      text("e", "italic"),
      text("f", "bold", "italic"),
      text("g", "bold"),
    ),
  ],
  "line breaks in checklist items": [
    tasks(
      [
        paragraph(text("a"), br, text("b")),
        tasks([paragraph(text("c"), br, text("d")), code(null, "e\n  f")]),
      ],
      [paragraph(text("g"), br, br, text("h"))],
    ),
  ],
  "a checklist below a bullet list": [
    bullets(item(paragraph(text("a")))),
    tasks([paragraph(text("b"), br, text("c")), paragraph(text("d"))]),
  ],
  "a checklist in a numbered item without text": [
    numbers(
      item(paragraph(), tasks([paragraph(text("a"))])),
      item(paragraph(text("b"))),
    ),
  ],
  "tabs in the code of a list item": [
    bullets(
      item(
        paragraph(text("a\tb")),
        code("make", "all:\n\tcc\ta.c\n\t\tb"),
        bullets(item(paragraph(text("c")), code(null, "\td"))),
      ),
    ),
    numbers(item(paragraph(text("a")), code(null, "\tb\n \tc"))),
    tasks([paragraph(text("a")), code(null, "\tb\n \tc")]),
  ],
  "quotes side by side in a list item": [
    bullets(
      item(
        paragraph(text("a")),
        quote(paragraph(text("b"))),
        quote(paragraph(text("c"))),
      ),
    ),
  ],
  "an item without text above other blocks": [
    bullets(
      item(paragraph(), bullets(item(paragraph(text("a"))))),
      item(paragraph(), code(null, "b")),
      item(paragraph(), quote(paragraph(text("c")))),
    ),
    numbers(
      item(paragraph(), bullets(item(paragraph(text("a"))))),
      item(paragraph(), code(null, "b")),
    ),
  ],
  "dollar signs around formatted text": [
    paragraph(
      text("US$"),
      text("50", "bold"),
      text("/CA$"),
      text("60", "bold"),
      text(" or $"),
      math("x"),
      text("$"),
    ),
  ],
  "a digit right after a formula": [paragraph(math("x"), text("2 b"))],
  "dollar signs of which only some would make a formula": [
    paragraph(text("$a $5 b$")),
    paragraph(text("$$a$")),
    paragraph(text("$a"), br, br, text("b$")),
    paragraph(text("a"), br, text("$$b"), br, text("c$$")),
  ],
  "plus signs in pairs": [
    paragraph(text("i++ and j++")),
    paragraph(text("C++ "), text("and", "bold"), text(" i++")),
    paragraph(text("a+"), text("b+", "underline"), text("+c")),
    paragraph(text("a++ or "), text("b++", "code")),
  ],
  "formatted text right beside letters": [
    paragraph(text("a"), text("(b)", "bold"), text("c")),
    paragraph(text("Note:", "bold"), text("text")),
    paragraph(text("a"), text("b", "code", "bold"), text("c")),
    paragraph(text("a"), text("b", "underline", "italic"), text("c")),
    paragraph(text("a"), text("«b»", "strike"), text("c")),
    paragraph(text("a b."), text("c!", "italic"), text("d")),
  ],
  "tags at the start of a line in a list item": [
    bullets(
      item(paragraph(text("a"), br, text("b."), text("c.", "bold"), text("d"))),
      item(paragraph(text("a"), br, text("c.", "bold"), text("d"))),
    ),
    numbers(item(paragraph(text("a"), br, text("c.", "bold"), text("d")))),
  ],
  "empty items at the end of a list": [
    bullets(
      item(
        paragraph(text("a")),
        tasks([paragraph(text("b"))], [paragraph()]),
        bullets(item(paragraph(text("c")), tasks([paragraph()]))),
        numbers(item(paragraph(text("d"))), item(paragraph())),
      ),
    ),
    quote(numbers(item(paragraph(text("e"))), item(paragraph()))),
    {
      type: "callout",
      attrs: { variant: "NOTE" },
      content: [
        numbers(item(paragraph(text("f"))), item(paragraph())),
        tasks([paragraph(text("g"))], [paragraph()]),
      ],
    },
  ],
  "paragraphs below an empty one in a list item": [
    bullets(item(paragraph(), paragraph(text("a")), paragraph(text("b")))),
    numbers(
      item(paragraph(), paragraph(text("a"))),
      item(
        paragraph(text("b")),
        bullets(item(paragraph(), paragraph(text("c")))),
      ),
    ),
    tasks([paragraph(), paragraph(text("a"))]),
  ],
  "a formula block below an item without text": [
    bullets(item(paragraph(), mathBlock("x"))),
    numbers(item(paragraph(), mathBlock("x")), item(paragraph(math("y")))),
    tasks([paragraph(), mathBlock("x")]),
  ],
  "a picture below an item without text": [
    bullets(item(paragraph(), picture)),
    numbers(item(paragraph(), picture, paragraph(text("a")))),
    tasks([paragraph(), picture]),
  ],
  "a table or a resized picture below an item without text": [
    bullets(
      item(paragraph(), table),
      item(paragraph(), {
        ...picture,
        attrs: { ...picture.attrs, width: 200 },
      }),
      item(paragraph(text("a")), bullets(item(paragraph(), table))),
    ),
    numbers(item(paragraph(), table)),
    tasks([paragraph(), table]),
  ],
  "a numbered list below a picture in a list item": [
    numbers(
      item(paragraph(), picture, numbersFrom(9, item(paragraph(text("a"))))),
      item(
        paragraph(text("b")),
        quote(paragraph(text("c"))),
        picture,
        numbersFrom(9, item(paragraph(text("d")))),
      ),
    ),
  ],
  "a numbered list below other blocks in a list item": [
    bullets(
      item(
        paragraph(text("a")),
        quote(paragraph(text("b"))),
        numbersFrom(9, item(paragraph(text("c")))),
        paragraph(text("d")),
        numbersFrom(9, item(paragraph(text("e")))),
      ),
    ),
    numbers(
      item(
        paragraph(text("a")),
        quote(heading(text("b"))),
        numbersFrom(9, item(paragraph(text("c")))),
        paragraph(text("d")),
        numbersFrom(9, item(paragraph(text("e")))),
      ),
    ),
  ],
  "a list that starts with a later letter": [
    letteredFrom(3, "a", item(paragraph(text("a")))),
    paragraph(text("b")),
    letteredFrom(4, "a", item(paragraph(text("a")), code("sh", "b\n\nc"))),
    paragraph(text("b")),
    letteredFrom(
      2,
      "i",
      item(paragraph(text("a")), bullets(item(paragraph(text("b"))))),
    ),
    paragraph(text("b")),
    letteredFrom(
      2,
      "A",
      item(paragraph(text("a"))),
      item(paragraph(text("b"))),
    ),
  ],
  "a later letter in front of a long item": [
    letteredFrom(
      3,
      "a",
      item(paragraph(text("a")), code(null, "b\n".repeat(40) + "c")),
      item(paragraph(text("d"))),
    ),
  ],
  "a list that starts with a later letter in a list item": [
    bullets(
      item(
        paragraph(text("a")),
        letteredFrom(3, "a", item(paragraph(text("b")))),
        paragraph(text("c")),
        letteredFrom(4, "a", item(paragraph(text("d")))),
      ),
    ),
    numbers(
      item(
        paragraph(text("a")),
        letteredFrom(
          3,
          "a",
          item(paragraph(text("b"))),
          item(paragraph(text("c"))),
        ),
      ),
    ),
    tasks([
      paragraph(text("a")),
      letteredFrom(2, "i", item(paragraph(text("b")))),
    ]),
  ],
  "bullets of two dashes": [
    bullets(
      item(paragraph(text("--"))),
      item(
        paragraph(text("a")),
        bullets(item(paragraph(text("--"), br, text("b")))),
      ),
    ),
  ],
  "a bullet of pipes and dashes below text": [
    bullets(
      item(
        paragraph(text("a")),
        bullets(item(paragraph(text("|"))), item(paragraph(text("|- |")))),
      ),
    ),
  ],
  "a line of only the next letter in an item": [
    letteredFrom(2, "a", item(paragraph(text("x"), br, text("c.")))),
  ],
  "a paragraph of only the next letter below a list": [
    letteredFrom(2, "A", item(paragraph(text("x")))),
    paragraph(text("C.")),
  ],
  "a second line below a word with a number sign": [
    bullets(
      item(paragraph(text("#a"), br, text("b"))),
      item(paragraph(text("c"))),
    ),
  ],
  "two dollar signs before a space and more in formatted text": [
    paragraph(text("US$$ "), text("6$$", "bold")),
    paragraph(text("$$ 5 and "), text("6$$", "bold")),
    paragraph(text("a$$ $ "), text("$$", "bold")),
  ],
  "comparison signs around formatted text": [
    paragraph(text("a "), text("<5", "bold"), text(" and >3")),
  ],
};

describe("saving and opening a document again keeps", () => {
  it.each(Object.entries(UNCHANGED))("%s", (_name, content) => {
    expect(reopened(...content)).toEqual(content);
  });

  it("a paragraph with leading spaces outside the list above it", () => {
    const list = bullets(item(paragraph(text("a"))));
    expect(reopened(list, paragraph(text("  b")))).toEqual([
      list,
      paragraph(text("b")),
    ]);
  });

  it("a paragraph with leading spaces below a list in a callout", () => {
    const callout = (...content: JSONContent[]): JSONContent => ({
      type: "callout",
      attrs: { variant: "NOTE" },
      content,
    });
    const list = bullets(item(paragraph(text("a"))));
    expect(reopened(callout(list, paragraph(text(" b"))))).toEqual([
      callout(list, paragraph(text("b"))),
    ]);
  });

  it("the blocks of an item whose first line is only a line break", () => {
    for (const list of [bullets, numbers])
      expect(reopened(list(item(paragraph(br), paragraph(text("a")))))).toEqual(
        [list(item(paragraph(), paragraph(text("a"))))],
      );
  });

  it("the blocks of an item whose text starts with a space", () => {
    for (const list of [bullets, numbers])
      expect(
        reopened(
          list(
            item(
              paragraph(text(" a")),
              list(item(paragraph(text("b")))),
              paragraph(text(" c")),
            ),
          ),
        ),
      ).toEqual([
        list(
          item(
            paragraph(text("a")),
            list(item(paragraph(text("b")))),
            paragraph(text("c")),
          ),
        ),
      ]);
  });

  it.each(["bold", "italic", "strike", "underline"])(
    "the text around a space that is %s",
    (mark) => {
      expect(
        reopened(paragraph(text("a"), text(" ", mark), text("b"))),
      ).toEqual([paragraph(text("a b"))]);
    },
  );

  it("formatted text whose line breaks are formatted too", () => {
    const boldBreak = { ...br, marks: [{ type: "bold" }] };
    expect(
      reopened(paragraph(text("a ", "bold"), boldBreak, text(" b", "bold"))),
    ).toEqual([paragraph(text("a", "bold"), br, text(" "), text("b", "bold"))]);
  });

  it("spaces between formatted text and a formula", () => {
    const boldMath = { ...math("x"), marks: [{ type: "bold" }] };
    expect(
      reopened(paragraph(text("a ", "bold"), boldMath, text(" b"))),
    ).toEqual([paragraph(text("a", "bold"), text(" "), math("x"), text(" b"))]);
  });

  it("the code of a block whose language holds a backtick", () => {
    expect(reopened(code("a`b", "c\n~~~"))).toEqual([code("ab", "c\n~~~")]);
  });

  it("the prices of a heading with a line break", () => {
    const [title] = parseDocumentBody("$5 for a\nand 6$ for b\n===").content!;
    expect(title!.content).toEqual([text("$5 for a\nand 6$ for b")]);
    expect(reopened(title!)).toEqual([
      { ...title, content: [text("$5 for a and 6$ for b")] },
    ]);
  });

  it("plus signs above an empty line apart from underlined text", () => {
    const underlined = text("x", "underline");
    expect(reopened(paragraph(text("C++ "), br, br, underlined))).toEqual([
      paragraph(text("C++"), br, br, underlined),
    ]);
  });

  it("the words of a heading in one line", () => {
    const [title, ...rest] = parseDocumentBody("Title\nmore\n===\n").content!;
    expect(rest).toEqual([]);
    expect(reopened(title!)).toEqual([
      { ...heading(text("Title more")), attrs: { level: 1 } },
    ]);
  });
});

describe("a line break", () => {
  it.each([
    ["a<br>b", "b"],
    ["a<br>\nb", "b"],
    ["a\n<br>\nb", "b"],
    ["a  <br/>  \n  b", "  b"],
    ["a <br> b", " b"],
    ["a\\\n  b", "  b"],
    ["a  \n  b", "  b"],
  ])(
    "leaves no empty line behind and keeps the next one: %j",
    (markdown, next) => {
      const { content } = parseDocumentBody(markdown);
      expect(content).toEqual([paragraph(text("a"), br, text(next))]);
      expect(reopened(...content!)).toEqual(content);
    },
  );
});

it("reads code with line breaks as code in lines that start no block", () => {
  expect(reopened(paragraph(text("a\n- b\n\nc", "code")))).toEqual([
    paragraph(text("a - b", "code"), br, br, text("c", "code")),
  ]);
});

it("reads bold text inside bold text once", () => {
  const { content } = parseDocumentBody("**a **b** c** *d __e *f* g__ h*");
  expect(reopened(...content!)).toEqual([
    paragraph(
      text("a b c", "bold"),
      text(" "),
      text("d ", "italic"),
      text("e f g", "bold", "italic"),
      text(" h", "italic"),
    ),
  ]);
});

it("reads list items that start with another block than text", () => {
  for (const start of ["```\n  a\n  ```", "# a", "> a", "- a", "***"]) {
    const document = parseDocumentBody(`- ${start}\n- b\n`);
    validateDocumentContent(document);
    const [first, second] = document.content![0]!.content!;
    expect(first!.content![0]).toEqual(paragraph());
    expect(first!.content).toHaveLength(2);
    expect(second).toEqual(item(paragraph(text("b"))));
    expect(reopened(...document.content!)).toEqual(document.content);
  }
});
