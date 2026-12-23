import type { JSONContent } from "@tiptap/core";
import { describe, expect, it } from "vitest";
import { readBullets } from "./listItems";
import {
  parseDocumentBody,
  serializeDocumentBody,
  validateDocumentContent,
} from "./markdown";
import { SourceLines } from "./sourceLines";

/** The blocks of a document in short: `bulletList(listItem(paragraph("a")))`. */
const outline = (node: JSONContent): string =>
  node.type === "text"
    ? JSON.stringify(node.text)
    : `${node.type}(${(node.content ?? []).map(outline).join(" ")})`;
const read = (markdown: string): string[] => {
  const document = parseDocumentBody(markdown);
  validateDocumentContent(document);
  return (document.content ?? []).map(outline);
};
const p = (text: string) => `paragraph("${text}")`;

describe("the items of a list", () => {
  it.each([
    ["- a\n\nb", ["- a\n\n"], ["a"]],
    ["- a\n- b\n* c", ["- a\n", "- b\n"], ["a", "b"]],
    ["- a\n- [ ] b", ["- a\n"], ["a"]],
    ["-\n  a", ["-\n  a\n"], ["\na"]],
    ["-\n\n  a", ["-\n\n"], [""]],
    ["- a\nb\n# c", ["- a\nb\n"], ["a\nb"]],
    ["- a\n\t- b\n\t\tc", ["- a\n\t- b\n\t\tc\n"], ["a\n  - b\n  \tc"]],
    ["-     a", ["-     a\n"], ["    a"]],
    ["- - -", [], []],
  ])("are found in %j", (source, raws, texts) => {
    const items = readBullets(new SourceLines(source));
    expect(items.map(({ raw }) => raw)).toEqual(raws);
    expect(items.map(({ text }) => text)).toEqual(texts);
  });

  it("are read one by one from a text of any length", () => {
    const lines = new SourceLines("- a\nb".concat("\n".repeat(1_000_000)));
    const started = performance.now();
    for (let at = 0; at < 1_000; at++) lines.at(at);
    expect(performance.now() - started).toBeLessThan(100);
  });
});

it("reads lines with letters right below a bullet as its list, unless both are blocks of an item", () => {
  const letters = `orderedList(listItem(${p("b")}) listItem(${p("c")}))`;
  expect(read("- a\nb) x\n")).toEqual([
    `bulletList(listItem(paragraph("a\\nb) x")))`,
  ]);
  expect(read("- a\na) b\nb) c\n")).toEqual([
    `bulletList(listItem(${p("a")} ${letters}))`,
  ]);
  expect(read("1. d\n  - a\n  a) b\n  b) c\n")).toEqual([
    `orderedList(listItem(${p("d")} bulletList(listItem(${p("a")})) ${letters}))`,
  ]);
});

describe("numbered items and tasks", () => {
  it.each([
    [
      "indented less than the item above",
      "  1. a\n  2. b\n 3. c\n4. d\n",
      [
        `orderedList(listItem(${p("a")}) listItem(${p("b")}) listItem(${p("c")}) listItem(${p("d")}))`,
      ],
    ],
    [
      "with blank lines between them",
      "- [ ] a\n\n- [x] b\n",
      [`taskList(taskItem(${p("a")}) taskItem(${p("b")}))`],
    ],
    [
      "with text over several lines",
      "- [ ] a\n  b\nc\n- [ ] d\n",
      [`taskList(taskItem(${p("a\\nb\\nc")}) taskItem(${p("d")}))`],
    ],
    [
      "in each other",
      "1. a\n   - [ ] b\n     - c\n       1. d\n2. e\n",
      [
        `orderedList(listItem(${p("a")} taskList(taskItem(${p("b")} bulletList(listItem(${p("c")} orderedList(listItem(${p("d")}))))))) listItem(${p("e")}))`,
      ],
    ],
    [
      "next to bullets",
      "- a\n- [ ] b\n- c\n",
      [
        `bulletList(listItem(${p("a")}))`,
        `taskList(taskItem(${p("b")}))`,
        `bulletList(listItem(${p("c")}))`,
      ],
    ],
    [
      "above a line of another block",
      "- [ ] a\n# b\n",
      [`taskList(taskItem(${p("a")}))`, `heading("b")`],
    ],
    [
      "with a rule below their text",
      "- [ ] a\n  ---\n  b\n1. c\n   ---\n",
      [
        `taskList(taskItem(${p("a")} horizontalRule() ${p("b")}))`,
        `orderedList(listItem(${p("c")} horizontalRule()))`,
      ],
    ],
    [
      "with a list right below their second paragraph",
      "1. a\n\n  b\n  a. c\n  b. d\n- [ ] e\n\n  f\n  2. g\n",
      [
        `orderedList(listItem(${p("a")} ${p("b")} orderedList(listItem(${p("c")}) listItem(${p("d")}))))`,
        `taskList(taskItem(${p("e")} ${p("f")} orderedList(listItem(${p("g")}))))`,
      ],
    ],
    [
      "with a list with letters right below nested tasks",
      "- a\n  - [ ] b\n  A. c\n- d\n",
      [
        `bulletList(listItem(${p("a")} taskList(taskItem(${p("b")})) orderedList(listItem(${p("c")}))) listItem(${p("d")}))`,
      ],
    ],
    [
      "with a picture right below nested tasks",
      "- a\n  - [ ] b\n  ![c](d.png)\n- [ ] e\n![f](g.png)\n",
      [
        `bulletList(listItem(${p("a")} taskList(taskItem(${p("b")})) image()))`,
        `taskList(taskItem(${p("e")}))`,
        "image()",
      ],
    ],
    [
      "with a list with letters right below a quote",
      "1. a\n  > b\n  A. c\n2. d\n  > e\n  B. Franklin\n",
      [
        `orderedList(listItem(${p("a")} blockquote(${p("b")}) orderedList(listItem(${p("c")}))) listItem(${p("d")} blockquote(${p("e\\nB. Franklin")})))`,
      ],
    ],
    [
      "with a list with letters right below nested bullets",
      "1. a\n  - b\n  A. c\n2. d\n  - e\n  B. Franklin\n",
      [
        `orderedList(listItem(${p("a")} bulletList(listItem(${p("b")})) orderedList(listItem(${p("c")}))) listItem(${p("d")} bulletList(listItem(${p("e\\nB. Franklin")}))))`,
      ],
    ],
    [
      "with text and code that only look like a list",
      "1. a\n\n  b\n  B. Franklin\n\n  ```\n  c\n  1. d\n  ```\n",
      [
        `orderedList(listItem(${p("a")} ${p("b\\nB. Franklin")} codeBlock("c\\n1. d")))`,
      ],
    ],
  ])("are read %s", (_name, markdown, blocks) => {
    expect(read(markdown)).toEqual(blocks);
  });
});

describe("code in a list item", () => {
  it.each(["- ", "1. ", "- [ ] ", "a. "])(
    "keeps its blank lines: %s",
    (marker) => {
      const source = "  \nb\n    \n\n c\n ";
      const lines = source.replace(/^/gm, "  ");
      const [list] = parseDocumentBody(
        `${marker}a\n\n  \`\`\`\n${lines}\n  \`\`\`\n`,
      ).content!;
      expect(list!.content![0]!.content!.map(outline)).toEqual([
        p("a"),
        `codeBlock(${JSON.stringify(source)})`,
      ]);
    },
  );
});

describe("a picture below an empty paragraph", () => {
  it.each(["- ", "1. ", "- [ ] "])("stays in its item: %s", (marker) => {
    for (const between of marker.endsWith("] ")
      ? ["", "\n  "]
      : ["", "\n", "\n  "]) {
      const markdown = `${marker}&nbsp;${between}![a](b.png)\n`;
      const [first, ...rest] = read(markdown);
      expect(rest).toEqual([]);
      expect(first).toMatch(
        /\((?:list|task)Item\(paragraph\(\) image\(\)\)\)$/,
      );
    }
  });
});

describe("a bullet without text in its first line", () => {
  const list = (...items: string[]) =>
    `bulletList(${items.map((item) => `listItem(${item})`).join(" ")})`;
  const code = 'paragraph() codeBlock("x")';

  it.each([
    ["-\n  a", [list(p("a"))]],
    ["-\n  a\n  b\n\n  c", [list(`${p("a\\nb")} ${p("c")}`)]],
    ["-\n  - a", [list(`paragraph() ${list(p("a"))}`)]],
    ["-\n      x", [list(code)]],
    ["-\n  $$x$$", [list("paragraph() mathBlock()")]],
    ["# a\n\n-\n      x", ['heading("a")', list(code)]],
    ["a\n\n- b\n-\n      x", [p("a"), list(p("b"), code)]],
    ["> -\n>       x", [`blockquote(${list(code)})`]],
    ["-\n  ![a](b.png) c", [list(`paragraph() image() ${p("c")}`)]],
    ["-\n  a ![b](c.png)", [list(`${p("a")} image()`)]],
  ])("is read with what follows: %j", (markdown, blocks) => {
    expect(read(markdown)).toEqual(blocks);
  });
});

describe("text in a list item", () => {
  it.each(["- ", "1. ", "- [ ] "])(
    "ends above code between four backticks: %s",
    (marker) => {
      const code = "````yaml\n  ```\n  b\n  ```\n  ````";
      const [list] = parseDocumentBody(`${marker}a\n  ${code}\n`).content!;
      expect(list!.content![0]!.content!.map(outline)).toEqual([
        p("a"),
        'codeBlock("```\\nb\\n```")',
      ]);
    },
  );

  it.each(["- ", "1. ", "- [ ] "])(
    "goes on below code between three backticks: %s",
    (marker) => {
      const code = "```a `` b```";
      for (const text of [`${code}\nc`, `c\n${code}\nd`]) {
        const { content } = parseDocumentBody(`${marker}${text}\n`);
        expect(content).toHaveLength(1);
        const [first, ...rest] = content![0]!.content![0]!.content!;
        expect(rest).toEqual([]);
        expect(first!.content!.map((node) => node.text).join("")).toBe(
          text.replaceAll("```", ""),
        );
      }
    },
  );

  it("keeps its marks below another block", () => {
    const [list] = parseDocumentBody("- a\n  # b\n  *c*\n").content!;
    expect(list!.content![0]!.content!.at(-1)).toEqual({
      type: "paragraph",
      content: [{ type: "text", marks: [{ type: "italic" }], text: "c" }],
    });
  });

  it("comes back whole however long it is", () => {
    const lines = Array.from({ length: 3_000 }, (_, index) => `line ${index}`);
    lines[1_000] = `**${lines[1_000]}`;
    lines[2_000] = `${lines[2_000]}**`;
    const document = parseDocumentBody(`- ${lines.join("\n  ")}\n- end\n`);
    const [first] = document.content![0]!.content!;
    const [start, bold, end] = first!.content![0]!.content!;
    expect(start!.text).toMatch(/^line 0\nline 1\n[^]*line 999\n$/);
    expect(bold!.marks).toEqual([{ type: "bold" }]);
    expect(bold!.text).toMatch(/^line 1000\n[^]*line 2000$/);
    expect(end!.text).toMatch(/^\nline 2001\n[^]*line 2999$/);
    expect(parseDocumentBody(serializeDocumentBody(document))).toEqual(
      document,
    );
  });
});
