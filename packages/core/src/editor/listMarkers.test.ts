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
