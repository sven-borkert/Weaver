import type { JSONContent } from "@tiptap/core";
import { describe, expect, it } from "vitest";
import { MAX_MARKDOWN_CHARS } from "../documents/limits";
import {
  parseDocumentBody,
  serializeDocumentBody,
  validateDocumentContent,
} from "./markdown";

const cell = (
  value: string,
  type = "tableCell",
  align?: string,
): JSONContent => ({
  type,
  ...(align && { attrs: { align } }),
  content: [
    {
      type: "paragraph",
      ...(value && { content: [{ type: "text", text: value }] }),
    },
  ],
});
const head = (value: string, align?: string) =>
  cell(value, "tableHeader", align);
const table = (...rows: JSONContent[][]): JSONContent => ({
  type: "doc",
  content: [
    {
      type: "table",
      content: rows.map((content) => ({ type: "tableRow", content })),
    },
  ],
});

describe("a table", () => {
  it("lines up its columns", () => {
    expect(
      serializeDocumentBody(
        table(
          [head("Name", "left"), head("n", "right"), head("Note", "center")],
          [cell("a"), cell("12345"), cell("x | y")],
          [cell("long name"), cell("")],
        ),
      ),
    ).toBe(
      [
        "",
        "| Name      | n     | Note   |",
        "| :--------- | -----: | :------: |",
        "| a         | 12345 | x \\| y |",
        "| long name |       |        |",
        "",
      ].join("\n"),
    );
  });

  it("gets an empty head when it has none", () => {
    expect(serializeDocumentBody(table([cell("a")], [cell("b")]))).toBe(
      "\n|     |\n| --- |\n| a   |\n| b   |\n",
    );
  });

  it("with one long cell among many rows takes no more room than its text", () => {
    const long = "x".repeat(2_500);
    const json = table(
      [head("a"), head("b")],
      [cell(long), cell("1")],
      ...Array.from({ length: 100 }, () => [cell("y"), cell("2")]),
    );
    const markdown = serializeDocumentBody(json);
    expect(markdown.length).toBeLessThan(5_000);
    expect(markdown).toContain(`\n| ${long} | 1 |\n| y | 2 |\n`);
    expect(parseDocumentBody(markdown)).toEqual(json);
  });

  it("is lined up as long as the document has room for it", () => {
    const rows = (length: number) =>
      table(
        [head("a")],
        [cell("x".repeat(996))],
        ...Array.from({ length }, () => [cell("y")]),
      );
    // Each line is 1,001 characters long.
    const fitting = serializeDocumentBody(rows(196));
    expect(fitting).toHaveLength(1 + 199 * 1_001);
    expect(serializeDocumentBody(rows(197)).length).toBeLessThan(3_000);
  });

  it("keeps the no-break spaces inside a cell", () => {
    const json = table([head("Price")], [cell("10\u00a0€ or 12\u202f€")]);
    expect(parseDocumentBody(serializeDocumentBody(json))).toEqual(json);
  });

  it("keeps the empty paragraphs between it and the next one", () => {
    const [first] = table([head("a")]).content!;
    const [second] = table([head("b")]).content!;
    const empty: JSONContent = { type: "paragraph", content: [] };
    const list = (type: string, item: JSONContent): JSONContent => ({
      type,
      content: [{ ...item, content: [empty, first!] }],
    });
    for (const above of [
      first!,
      list("bulletList", { type: "listItem" }),
      list("taskList", { type: "taskItem", attrs: { checked: false } }),
    ])
      for (const count of [0, 1, 2, 3]) {
        const between = Array.from({ length: count }, () => empty);
        const content = [above, ...between, second!];
        for (const document of [
          { type: "doc", content },
          { type: "doc", content: [{ type: "blockquote", content }] },
        ])
          expect(parseDocumentBody(serializeDocumentBody(document))).toEqual(
            document,
          );
      }
  });

  it("is refused when no document has room for its cells", () => {
    const wide = (columns: number, rows: number) =>
      table(
        Array.from({ length: columns }, () => cell("")),
        ...Array.from({ length: rows - 1 }, () => [cell("")]),
      );
    expect(() => validateDocumentContent(wide(1_000, 60))).not.toThrow();
    expect(() => validateDocumentContent(wide(1_000, 70))).toThrow(
      "table too large",
    );
    expect(3 * 1_000 * 70).toBeGreaterThan(MAX_MARKDOWN_CHARS);
  });
});
