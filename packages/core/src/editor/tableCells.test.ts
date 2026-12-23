import { Editor, getSchema, type JSONContent } from "@tiptap/core";
import { describe, expect, it } from "vitest";
import { documentExtensions } from "./extensions";
import {
  parseDocumentBody,
  serializeDocumentBody,
  validateDocumentContent,
} from "./markdown";

const text = (value: string, ...marks: object[]): JSONContent => ({
  type: "text",
  text: value,
  ...(marks.length ? { marks: marks as JSONContent["marks"] } : {}),
});
const para = (...content: JSONContent[]): JSONContent => ({
  type: "paragraph",
  content,
});
const image = (attrs: Record<string, unknown> = {}): JSONContent => ({
  type: "image",
  attrs: { src: "https://example.com/a.png", title: null, alt: "A", ...attrs },
});
const item = (type: string, ...content: JSONContent[]): JSONContent => ({
  type,
  ...(type === "taskItem" ? { attrs: { checked: false } } : {}),
  content,
});

const table = (
  content: JSONContent[],
  type: "tableCell" | "tableHeader" = "tableCell",
): JSONContent => {
  const cell = { type, content };
  const plain = { type, content: [para(text("x"))] };
  return {
    type: "doc",
    content: [
      {
        type: "table",
        content:
          type === "tableHeader"
            ? [
                { type: "tableRow", content: [cell, plain] },
                {
                  type: "tableRow",
                  content: [
                    { type: "tableCell", content: [para(text("1"))] },
                    { type: "tableCell", content: [para(text("2"))] },
                  ],
                },
              ]
            : [
                {
                  type: "tableRow",
                  content: [
                    { type: "tableHeader", content: [para(text("a"))] },
                    { type: "tableHeader", content: [para(text("b"))] },
                  ],
                },
                { type: "tableRow", content: [cell, plain] },
              ],
      },
    ],
  };
};

const cellOf = (doc: JSONContent, type: "tableCell" | "tableHeader") =>
  doc.content![0]!.content![type === "tableHeader" ? 0 : 1]!.content![0]!
    .content;

const roundTrip = (content: JSONContent[], type: "tableCell" | "tableHeader") =>
  cellOf(parseDocumentBody(serializeDocumentBody(table(content, type))), type);

const CELLS = ["tableCell", "tableHeader"] as const;

describe.each(CELLS)("pictures in a %s", (type) => {
  it.each<[string, JSONContent[]]>([
    ["alone", [image()]],
    ["between text", [para(text("before")), image(), para(text("after"))]],
    ["beside another picture", [image(), image({ src: "b.png", alt: "" })]],
    ["with a title and brackets", [image({ alt: "[a|b]", title: 'a "|" b' })]],
    ["with a width", [para(text("before")), image({ width: 300 })]],
    ["with a width and a pipe", [image({ alt: "a|b", width: 300 })]],
    [
      "with a backtick beside code",
      [
        image({ alt: "`" }),
        para(text("x "), text("a|b", { type: "code" })),
        image({ title: "``" }),
      ],
    ],
  ])("survive a save: %s", (_name, content) => {
    const doc = table(content, type);
    validateDocumentContent(doc);
    expect(roundTrip(content, type)).toEqual(content);
    const saved = serializeDocumentBody(doc);
    expect(serializeDocumentBody(parseDocumentBody(saved))).toBe(saved);
  });

  it.each<[string, JSONContent]>([
    ["a list item", { type: "bulletList", content: [] }],
    ["a task item", { type: "taskList", content: [] }],
    ["a quote", { type: "blockquote", content: [] }],
    ["a callout", { type: "callout", attrs: { variant: "NOTE" } }],
  ])("survive inside %s", (_name, wrapper) => {
    const inner = [para(text("one")), image()];
    const content =
      wrapper.type === "bulletList"
        ? [item("listItem", ...inner)]
        : wrapper.type === "taskList"
          ? [item("taskItem", ...inner)]
          : inner;
    // A cell holds one line, so the structure is lost, but never the picture.
    expect(roundTrip([{ ...wrapper, content }], type)).toEqual(inner);
  });

  it("keep a line break in the alternative text on one line", () => {
    expect(
      roundTrip([image({ alt: "two\nlines", title: "a\n\nb" })], type),
    ).toEqual([image({ alt: "two lines", title: "a b" })]);
  });
});

describe.each(CELLS)("a pipe behind a backslash in a %s", (type) => {
  const code = { type: "code" };
  const link = { type: "link", attrs: { href: "https://example.com" } };
  const formula = { type: "inlineMath", attrs: { source: "\\|x\\|" } };

  it.each<[string, JSONContent[]]>([
    ["code", [text("grep 'a\\|b' x", code)]],
    ["code with a backtick", [text("`\\|", code)]],
    ["linked code", [text("a\\|b", code, link)]],
    ["a formula", [formula]],
    ["formulas between text", [formula, text(" and "), formula, text(" 5$")]],
  ])("stays in %s", (_name, content) => {
    expect(roundTrip([para(...content)], type)).toMatchObject([
      para(...content),
    ]);
  });
});

it("reads a pipe behind any backslash in code or a formula as GitHub does", () => {
  const rowOf = (row: string) =>
    parseDocumentBody(
      `| H | I |\n| - | - |\n${row}`,
    ).content![0]!.content![1]!.content!.map(
      ({ content }) => content![0]!.content,
    );
  const code = (value: string) => [text(value, { type: "code" })];
  const formula = (source: string) => [
    { type: "inlineMath", attrs: { source } },
  ];
  expect(rowOf("| `a\\\\|b` | `a\\|b` |")).toEqual([
    code("a\\|b"),
    code("a|b"),
  ]);
  expect(rowOf("| $\\\\|x$ | $$\\|x$$ |")).toEqual([
    formula("\\|x"),
    formula("|x"),
  ]);
  expect(rowOf("| a\\\\|5$ | 6$ |")).toEqual([[text("a\\")], [text("5$")]]);
  expect(rowOf("| 5$|6$ |")).toEqual([[text("5$")], [text("6$")]]);
});

it("keeps the lines of a text in a cell apart from formulas and code", () => {
  const lines = (first: JSONContent, second: JSONContent) =>
    roundTrip([para(first, { type: "hardBreak" }, second)], "tableCell");
  const code = { type: "code" };
  for (const [value, ...marks] of [["$5 a\nb $"], ["a\nb", code]] as const) {
    const [first, second] = value.split("\n") as [string, string];
    const read = roundTrip([para(text(value, ...marks))], "tableCell");
    expect(read).toEqual(lines(text(first, ...marks), text(second, ...marks)));
    expect(read![0]!.content).toHaveLength(3);
  }
});

it("keeps the signs at a line break in a cell apart", () => {
  const hardBreak = { type: "hardBreak" };
  const underlined = text("x", { type: "underline" });
  for (const [first, second] of [
    [text("5$"), text("7$")],
    [text("C++"), underlined],
    [text("++"), text("++")],
  ] as const) {
    const spaced = { ...first, text: `${first.text} ` };
    for (const start of [
      [first],
      [spaced],
      [spaced, text(" ", { type: "bold" })],
    ])
      expect(
        roundTrip([para(...start, hardBreak, second)], "tableCell"),
      ).toEqual([para(first, hardBreak, second)]);
  }
  const [cell] = parseDocumentBody(
    "| H | I |\n| - | - |\n| 5$<br>7$ | $$a<BR/>b$$ |",
  ).content![0]!.content![1]!.content!;
  expect(cell!.content![0]!.content).toEqual([
    text("5$"),
    hardBreak,
    text("7$"),
  ]);
});

it("keeps a line of pipes and dashes in its cell", () => {
  for (const line of ["|-", "|---|", "| :-: |", "-|-", ":-", "---", "==="]) {
    const doc = table([para(text("a"), { type: "hardBreak" }, text(line))]);
    expect(parseDocumentBody(serializeDocumentBody(doc))).toEqual(doc);
  }
});

it("keeps the backtick of a picture apart from code in the next cell", () => {
  for (const width of [null, 300])
    for (const attrs of [{ alt: "`" }, { title: "`" }, { src: "a`.png" }]) {
      const picture = image({ ...attrs, ...(width ? { width } : {}) });
      const doc = table([picture]);
      const code = para(text("b", { type: "code" }));
      doc.content![0]!.content![1]!.content![1]!.content = [code];
      expect(parseDocumentBody(serializeDocumentBody(doc))).toEqual(doc);
    }
});

it("reads an <img> tag in a cell as a picture", () => {
  const tag = '<img src="a.png" alt="A" width="200">';
  const markdown = `| ${tag} | b |\n| --- | --- |\n| text ${tag} | ${tag} |\n`;
  const doc = parseDocumentBody(markdown);
  const picture = image({ src: "a.png", width: 200 });
  expect(cellOf(doc, "tableHeader")).toEqual([picture]);
  expect(cellOf(doc, "tableCell")).toEqual([para(text("text")), picture]);
  expect(parseDocumentBody(serializeDocumentBody(doc))).toEqual(doc);
  const mixed = parseDocumentBody(
    `| a |\n| --- |\n| ![A](https://example.com/a.png) ${tag} |\n`,
  );
  expect(cellOf(mixed, "tableCell")).toEqual([image(), picture]);
});

describe("blocks that have no form in a cell", () => {
  const { nodes } = getSchema(documentExtensions());
  const attrs: Record<string, Record<string, unknown>> = {
    image: image().attrs!,
    mathBlock: { source: "a^2" },
    mathPlot: { source: '{"type":"cartesian","expression":"x"}' },
    mermaid: { source: "graph TD; A-->B" },
    horizontalRule: {},
  };
  const leaves = Object.values(nodes).filter(
    (type) => type.isBlock && type.isLeaf,
  );

  it("covers every childless block of the schema", () => {
    expect(leaves.map((type) => type.name).sort()).toEqual(
      Object.keys(attrs).sort(),
    );
  });

  it.each(leaves.map((type) => type.name))(
    "keeps or refuses a %s in a cell, never drops it",
    (type) => {
      for (const nested of [false, true]) {
        const block: JSONContent = { type, attrs: attrs[type] };
        const content = nested
          ? [{ type: "blockquote", content: [para(text("q")), block] }]
          : [block];
        const doc = table(content);
        let refused = "";
        try {
          validateDocumentContent(doc);
        } catch (error) {
          refused = (error as Error).message;
        }
        if (type === "image" || type === "mathBlock") {
          expect(refused).toBe("");
          expect(serializeDocumentBody(doc)).toContain(
            type === "image" ? "![A](https://example.com/a.png)" : "$a^2$",
          );
        } else {
          expect(refused).toMatch(/must be outside table cells$/);
        }
      }
    },
  );

  it.each([
    ["mathPlot", "math plots must be outside table cells"],
    ["mermaid", "diagrams must be outside table cells"],
    ["horizontalRule", "horizontal rules must be outside table cells"],
  ])("names a refused %s", (type, message) => {
    expect(() =>
      validateDocumentContent(table([{ type, attrs: attrs[type] }])),
    ).toThrow(message);
  });

  it("accepts the same blocks next to a table", () => {
    const doc = table([para(text("x"))]);
    doc.content!.push(
      { type: "mermaid", attrs: attrs.mermaid },
      { type: "horizontalRule" },
    );
    expect(() => validateDocumentContent(doc)).not.toThrow();
  });
});

describe("horizontal rules in a cell", () => {
  it("leaves out a rule pasted with a table and keeps any other", () => {
    const { parseDOM } =
      getSchema(documentExtensions()).nodes.horizontalRule!.spec;
    const inCell = (found: boolean) =>
      parseDOM![0]!.getAttrs!({
        closest: () => (found ? {} : null),
      } as unknown as HTMLElement);
    expect(inCell(true)).toBe(false);
    expect(inCell(false)).not.toBe(false);
  });

  it.each([
    ["in a cell", "text"],
    ["in a paragraph", "rule"],
  ])("three typed dashes %s become %s", (place, outcome) => {
    const editor = new Editor({
      element: null,
      extensions: documentExtensions(),
      content: {
        type: "doc",
        content: [
          {
            type: "table",
            content: [
              {
                type: "tableRow",
                content: [{ type: "tableCell", content: [para(text("--"))] }],
              },
            ],
          },
          para(text("--")),
        ],
      },
    });
    try {
      const end = editor.state.doc.content.size;
      const cursor = place === "in a cell" ? 6 : end - 1;
      editor.commands.setTextSelection(cursor);
      expect(editor.state.selection.$from.parent.textContent).toBe("--");
      const handled = editor.extensionManager.plugins.some((plugin) =>
        plugin.props.handleTextInput?.call(
          plugin,
          editor.view,
          cursor,
          cursor,
          "-",
          () => editor.state.tr,
        ),
      );
      expect(handled).toBe(outcome === "rule");
      expect(JSON.stringify(editor.getJSON()).includes("horizontalRule")).toBe(
        outcome === "rule",
      );
    } finally {
      editor.destroy();
    }
  });
});
