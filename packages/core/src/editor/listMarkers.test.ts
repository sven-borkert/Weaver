import type { JSONContent } from "@tiptap/core";
import { describe, expect, it } from "vitest";
import { parseDocumentBody, serializeDocumentBody } from "./markdown";

const text = (node: JSONContent | undefined): string =>
  node?.text ?? (node?.content ?? []).map(text).join("|");
const blocks = (markdown: string) =>
  (parseDocumentBody(markdown).content ?? []).map((node) => [
    node.type,
    text(node),
  ]);
const paragraph = (...lines: string[]): JSONContent => ({
  type: "paragraph",
  content: lines.flatMap((line, index) => [
    ...(index > 0 ? [{ type: "hardBreak" }] : []),
    { type: "text", text: line },
  ]),
});
const doc = (...content: JSONContent[]): JSONContent => ({
  type: "doc",
  content,
});
const list = (attrs: object, ...items: string[]): JSONContent => ({
  type: "orderedList",
  ...(Object.keys(attrs).length > 0 ? { attrs } : {}),
  content: items.map((item) => ({
    type: "listItem",
    content: [paragraph(item)],
  })),
});

describe("a line that starts with a short word and a dot", () => {
  it.each([
    "Dr. Smith wrote this.",
    "No. That is wrong.",
    "No. 5 is alive.",
    "OK. Fine.",
    "z. B. so",
    "d. h. nicht",
    "J. Smith",
    "E. coli",
    "civil. war",
    "mix) this",
    "CV. Smith",
  ])("stays text: %s", (line) => {
    expect(blocks(line)).toEqual([["paragraph", line]]);
    expect(serializeDocumentBody(parseDocumentBody(line))).toContain(
      line.split(/[.)]/)[0],
    );
    expect(blocks(`> ${line}`)).toEqual([["blockquote", line]]);
  });

  it("stays text in and below a list item", () => {
    expect(blocks("1. one\nNo. two\n2. three")).toEqual([
      ["orderedList", "one\nNo. two|three"],
    ]);
    expect(blocks("1. one\n\nNo. two\n")).toEqual([
      ["orderedList", "one"],
      ["paragraph", "No. two"],
    ]);
    expect(blocks("- one\n\n  Dr. Two\n")).toEqual([
      ["bulletList", "one|Dr. Two"],
    ]);
  });

  it.each([
    "A. Smith wrote this.",
    "a) no list",
    "i. A. Smith",
    "I. am",
    "B. Franklin",
    "1. Januar",
  ])("stays text when it was written as text: %s", (line) => {
    const document = doc(paragraph(line));
    expect(parseDocumentBody(serializeDocumentBody(document))).toEqual(
      document,
    );
  });

  it("stays text next to lines that would continue a list", () => {
    for (const document of [
      doc(paragraph("B. Franklin"), paragraph("C. Smith")),
      doc(paragraph("B. Franklin", "C. Smith")),
      doc(list({ type: "a" }, "one", "two"), paragraph("c. three")),
      doc(list({}, "one"), paragraph("2. two")),
    ])
      expect(parseDocumentBody(serializeDocumentBody(document))).toEqual(
        document,
      );
  });
});

it("a quote directly below a numbered list is not part of its last item", () => {
  expect(blocks("1. one\n2. two\n> three\n")).toEqual([
    ["orderedList", "one|two"],
    ["blockquote", "three"],
  ]);
});

describe("a list with letters or roman numerals", () => {
  it.each([
    ["a. one\nb. two\nc. three", { type: "a" }],
    ["A) one\nB) two", { type: "A" }],
    ["i. one\nii. two\niii. three\niv. four", { type: "i" }],
    ["I. one", { type: "I" }],
    ["c. one\nd. two", { type: "a", start: 3 }],
    ["h. one\ni. two\nj. three", { type: "a", start: 8 }],
    ["iv. one\nv. two", { type: "i", start: 4 }],
    ["x. one\nxi. two", { type: "i", start: 10 }],
    ["i. one\nj. two\nk. three", { type: "a", start: 9 }],
    ["V. one\nW. two", { type: "A", start: 22 }],
  ])("is read: %s", (markdown, attrs) => {
    const items = markdown.split("\n").map((line) => line.split(/[.)] /)[1]!);
    expect(parseDocumentBody(markdown)).toEqual(doc(list(attrs, ...items)));
  });

  it.each([
    ["c. one\n  ```sh\n  two\n  ```\n", "codeBlock"],
    [`c. one\n  \`\`\`\n${"  two\n".repeat(40)}  \`\`\`\n`, "codeBlock"],
    ["ii. one\n  - two\n", "bulletList"],
    ["B. one\n\n   two\n", "paragraph"],
  ])("is read from one item with a later letter: %j", (markdown, type) => {
    const [first, ...rest] = parseDocumentBody(markdown).content!;
    expect(rest).toEqual([]);
    expect(
      first!.content!.map(({ content }) => content!.map((x) => x.type)),
    ).toEqual([["paragraph", type]]);
  });

  it.each([
    ["a. one\n\ntext\n\nb. two\n\ntext\n\nc. three\n", "a", [1, 2, 3]],
    ["A) one\nB) two\n\n# text\n\nC) three\n", "A", [1, 3]],
    ["i. one\n\ntext\n\nii. two\n", "i", [1, 2]],
    ["h. one\ni. two\n\ntext\n\nj. three\n", "a", [8, 10]],
    [
      "u. one\nv. two\n\ntext\n\nw. three\n\ntext\n\nx. four",
      "a",
      [21, 23, 24],
    ],
    ["> A. one\n>\n> text\n>\n> B. two\n", "A", [1, 2]],
  ])("goes on below other text: %j", (markdown, type, starts) => {
    const [first, ...rest] = parseDocumentBody(markdown).content!;
    const all =
      first!.type === "blockquote" ? first!.content! : [first!, ...rest];
    const lists = all.filter((node) => node.type === "orderedList");
    expect(lists.map(({ attrs }) => attrs)).toEqual(
      starts.map((start) => (start === 1 ? { type } : { start, type })),
    );
  });

  it("does not go on with a letter that is not its next one", () => {
    expect(
      blocks(
        "a. one\n\ntext\n\nc. two\n\nB. Franklin\n\n1. one\n\n# c\n\nb. Smith",
      ),
    ).toEqual([
      ["orderedList", "one"],
      ["paragraph", "text"],
      ["paragraph", "c. two"],
      ["paragraph", "B. Franklin"],
      ["orderedList", "one"],
      ["heading", "c"],
      ["paragraph", "b. Smith"],
    ]);
  });

  it.each([
    { type: "a", start: 27 },
    { type: "I", start: 40 },
    { type: "i", start: 100 },
  ])("gets numbers if its first marker could be a word: %j", (attrs) => {
    const { start } = attrs;
    for (const items of [["one"], ["one", "two"]])
      expect(
        parseDocumentBody(serializeDocumentBody(doc(list(attrs, ...items)))),
      ).toEqual(doc(list({ start }, ...items)));
  });

  it("keeps its letters above a list with the next numeral", () => {
    for (const [first, second] of [
      [9, 2],
      [22, 6],
      [24, 11],
    ]) {
      const document = doc(
        list({ type: "a", start: first }, "one", "two"),
        list({ type: "i", start: second }, "three"),
      );
      expect(parseDocumentBody(serializeDocumentBody(document))).toEqual(
        document,
      );
    }
  });

  it("keeps its letters below a first item of many lines", () => {
    for (const start of [9, 22, 24]) {
      const document = doc(list({ type: "a", start }, "one", "two"));
      document.content![0]!.content![0]!.content!.push({
        type: "codeBlock",
        attrs: { language: null },
        content: [{ type: "text", text: "code\n".repeat(40) }],
      });
      expect(parseDocumentBody(serializeDocumentBody(document))).toEqual(
        document,
      );
    }
  });

  it("starts with 1 if its start is negative", () => {
    for (const type of ["A", "i", null]) {
      const saved = serializeDocumentBody(
        doc(list({ start: -2, type }, "one")),
      );
      expect(blocks(saved)).toEqual([["orderedList", "one"]]);
    }
  });

  it("goes past the letter z", () => {
    const items = Array.from({ length: 30 }, (_, index) => `item ${index}`);
    const document = doc(list({ type: "a" }, ...items));
    const markdown = serializeDocumentBody(document);
    expect(markdown).toContain("\nz. item 25\naa. item 26\n");
    expect(parseDocumentBody(markdown)).toEqual(document);
  });

  it("keeps every marker that does not continue it", () => {
    expect(blocks("A. Smith\nA. Miller")).toEqual([
      ["orderedList", "Smith\nA. Miller"],
    ]);
    expect(blocks("a. one\n\nd. four\n")).toEqual([
      ["orderedList", "one"],
      ["paragraph", "d. four"],
    ]);
    expect(blocks("a. one\n1. two")).toEqual([
      ["orderedList", "one"],
      ["orderedList", "two"],
    ]);
  });

  it.each([
    ["b. one\n  c. two", { type: "a", start: 2 }],
    ["iv. one\n  v. two", { type: "i", start: 4 }],
    ["h. one\n  i. two", { type: "a", start: 8 }],
    ["V. one\n  W. two", { type: "A", start: 22 }],
    ["B. one\n    more\n\n  C. two", { type: "A", start: 2 }],
    ["b. one  \n  more\n  c. two", { type: "a", start: 2 }],
  ])("is read right below the text of an item: %j", (markdown, attrs) => {
    for (const above of [
      "- a",
      "1. a",
      "- [ ] a",
      "1. a\n\n  b",
      "- a\n\n  b",
    ]) {
      const { content } = parseDocumentBody(`${above}\n  ${markdown}\n`);
      expect(content).toHaveLength(1);
      const nested = content![0]!.content![0]!.content!.at(-1)!;
      expect([nested.type, nested.attrs]).toEqual(["orderedList", attrs]);
      expect(nested.content).toHaveLength(2);
    }
  });

  it("is text in an item if only its first line looks like it", () => {
    for (const above of ["- a", "1. a", "- [ ] a", "1. a\n\n  b"])
      for (const below of ["", "\n  more", "\n  A. Smith", "\n\n  more"]) {
        const { content } = parseDocumentBody(
          `${above}\n  B. Franklin${below}\n`,
        );
        expect(JSON.stringify(content)).toContain("\\nB. Franklin");
      }
  });

  it("is read below the items of another", () => {
    const [outer] = parseDocumentBody(
      "1. one\n   a. sub\n   b. sub\n2. two\n   a. sub\n",
    ).content!;
    const nested = outer!.content!.map((item) => item.content![1]);
    expect(nested).toEqual([
      list({ type: "a" }, "sub", "sub"),
      list({ type: "a" }, "sub"),
    ]);
  });
});
