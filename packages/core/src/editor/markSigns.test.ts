import type { JSONContent } from "@tiptap/core";
import { describe, expect, it } from "vitest";
import { parseDocumentBody, serializeDocumentBody } from "./markdown";

const text = (value: string, ...marks: string[]): JSONContent => ({
  type: "text",
  ...(marks.length ? { marks: marks.map((type) => ({ type })) } : {}),
  text: value,
});
const written = (...content: JSONContent[]): string =>
  serializeDocumentBody({
    type: "doc",
    content: [{ type: "paragraph", content }],
  }).trimEnd();
const read = (markdown: string): JSONContent[] =>
  parseDocumentBody(markdown).content![0]!.content!;

describe("plus signs", () => {
  it.each([
    "C++ and C++",
    "C++11, C++14 and C++17",
    "C++11/C++14/C++17",
    "i++; j++;",
    "i++;j++",
    "C++-Entwickler und C++-Kurse",
    "(C++) or (C++)",
    "g++/clang++ and C++/Objective-C++",
    "a ++ b ++ c",
    "++++++++++",
    "+++ a +++",
  ])("stay in %j", (markdown) => {
    expect(read(markdown)).toEqual([text(markdown)]);
    expect(written(text(markdown))).toBe(markdown);
  });

  it.each([
    ["++a++", [text("a", "underline")]],
    ["a ++b c++ d", [text("a "), text("b c", "underline"), text(" d")]],
    ["Haus++tür++en", [text("Haus"), text("tür", "underline"), text("en")]],
    [
      "(++**a** b.++)",
      [
        text("("),
        text("a", "bold", "underline"),
        text(" b.", "underline"),
        text(")"),
      ],
    ],
    ["++a\nb++", [text("a\nb", "underline")]],
    [
      "++`a++` b++",
      [text("a++", "code", "underline"), text(" b", "underline")],
    ],
    ["++a\\++ b++", [text("a++ b", "underline")]],
    ["a++++b++", [text("a++"), text("b", "underline")]],
    ["a++(b)++ c", [text("a"), text("(b)", "underline"), text(" c")]],
    ["a++)++", [text("a"), text(")", "underline")]],
    ["a++\\[1\\]++", [text("a"), text("[1]", "underline")]],
    ["+++49 30 1234++", [text("+49 30 1234", "underline")]],
    ["a ++++i++", [text("a "), text("++i", "underline")]],
  ])("underline text in %j", (markdown, content) => {
    expect(read(markdown)).toEqual(content);
    expect(read(written(...content))).toEqual(content);
  });

  it.each(["+", "a +", "a+", "a ++b +", "\\+", "C++", "a ++"])(
    "stay outside the underlined text behind %j",
    (before) => {
      const content = [text(before), text("b", "underline")];
      expect(read(written(...content))).toEqual(content);
    },
  );

  it("stay in a text that goes on with other marks", () => {
    for (const content of [
      [text("a++(b"), text("c)++", "bold")],
      [text("a++(b", "bold"), text("c)++ d")],
      [text("a++b"), text("c++", "bold")],
    ]) {
      const again = read(written(...content));
      expect(again.map((node) => node.text).join("")).toBe(
        content.map((node) => node.text).join(""),
      );
      expect(JSON.stringify(again)).not.toContain("underline");
    }
  });

  it("are escaped only where they would underline text", () => {
    expect(written(text("C++ is ++good++"))).toBe(
      "C\\+\\+ is \\+\\+good\\+\\+",
    );
    expect(written(text("C++ and "), text("C++", "bold"))).toBe(
      "C++ and **C++**",
    );
  });
});

describe("formatted text beside letters", () => {
  it.each([
    [[text("Haus"), text("tür", "bold")], "Haus**tür**"],
    [[text("a", "bold"), text(": b")], "**a**: b"],
    [[text("(b)", "bold"), text(" c")], "**(b)** c"],
    [[text("Note:", "bold"), text("text")], "<strong>Note:</strong>text"],
    [[text("a"), text("(b)", "italic")], "a<em>(b)</em>"],
    [[text("a"), text("(b)", "strike")], "a<del>(b)</del>"],
    [[text("a"), text("b c", "underline")], "a<u>b c</u>"],
  ])("is written as %j", (content, markdown) => {
    expect(written(...content)).toBe(markdown);
    expect(read(markdown)).toEqual(content);
  });
});

describe("marks that overlap", () => {
  const link = (value: string, ...marks: string[]): JSONContent => ({
    type: "text",
    marks: [
      { type: "link", attrs: { href: "a.md", title: null } },
      ...marks.map((type) => ({ type })),
    ],
    text: value,
  });
  const sorted = (content: JSONContent[]) =>
    content.map((node) => ({
      ...node,
      marks: node.marks?.map(({ type }) => type).sort(),
    }));

  it.each([
    [
      [link("a ", "bold"), link("b", "bold", "italic"), text(" c", "bold")],
      "**[a *b*](a.md) c**",
    ],
    [
      [
        text("a ", "bold", "strike"),
        text("b", "bold", "code", "strike"),
        text(" c", "strike"),
      ],
      "~~**a `b`** c~~",
    ],
    [
      [text("a ", "bold"), text("b", "bold", "italic"), text(" c", "italic")],
      "<strong>a <em>b</em></strong><em> c</em>",
    ],
    [
      [text("a ", "bold"), text("C:\\temp\\", "bold", "code"), text(" b")],
      "**a `C:\\temp\\`** b",
    ],
    [
      [text("a ` *b", "code", "italic"), text(" and "), text("c", "italic")],
      "*``a ` *b``* and *c*",
    ],
  ])("are nested: %j", (content, markdown) => {
    expect(written(...content)).toBe(markdown);
    const words = sorted(read(markdown)).filter(({ text }) => text !== " ");
    expect(words.map(({ text }) => text!.trim())).toEqual(
      content.map(({ text }) => text!.trim()),
    );
    expect(words.map(({ marks }) => marks)).toEqual(
      sorted(content).map(({ marks }) => marks),
    );
  });
});
