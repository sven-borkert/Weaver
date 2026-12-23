import { describe, expect, it } from "vitest";
import {
  compileDocumentPatch,
  type Edit,
  type PatchAction,
} from "../documents/patch";
import { parseDocumentBody, serializeDocumentBody } from "../editor/markdown";
import {
  checkBudget,
  checkNonOwnedActions,
  formatWikiOperationId,
  MAX_WIKI_OPERATION_N,
  measureCreate,
  measurePagePatch,
  measurePatch,
} from "./budget";

const body = "# Title\n\nOne two three.\n\n## Part\n\nFour five six.\n";

describe("measurePatch", () => {
  it("counts a same-length replacement as gross", () => {
    const edits = compileDocumentPatch(
      body,
      [{ action: "replace_text", find: "two", replace: "TWO" }],
      "markdown",
    );
    expect(measurePatch(edits)).toEqual({
      grossCharsChanged: 3,
      charsAdded: 3,
    });
  });

  it("counts inserts as added only", () => {
    const edits = compileDocumentPatch(
      body,
      [
        { action: "insert_after", anchor: "three.", text: " more" },
        { action: "append", text: "tail" },
      ],
      "markdown",
    );
    expect(measurePatch(edits)).toEqual({
      grossCharsChanged: 0,
      charsAdded: 9,
    });
  });

  it("counts a removed section's pre-existing characters", () => {
    const sections = compileDocumentPatch(
      body,
      [{ action: "replace_text", find: "Four five six.", replace: "" }],
      "markdown",
    );
    expect(measurePatch(sections)).toEqual({
      grossCharsChanged: 14,
      charsAdded: 0,
    });
  });
});

describe("measurePagePatch", () => {
  const page = serializeDocumentBody(
    parseDocumentBody(
      [
        "## Heading",
        "Plain text with **bold** and [a link](https://example.com).",
        "- one\n- two\n  - nested",
        "1. first\n2. second",
        "| Name | Value |\n| --- | --- |\n| Alpha | 1 |\n| Beta | 2 |",
        "```js\nconst a = 1;\nconst b = 2;\n```",
        "> [!NOTE]\n> Remember [this].",
        "知識管理平台",
        "End.",
      ].join("\n\n"),
    ),
  );
  const compile = (actions: PatchAction[]) =>
    compileDocumentPatch(page, actions, "markdown");
  const measure = (...actions: PatchAction[]) =>
    measurePagePatch(page, compile(actions)).grossCharsChanged;
  const letters = (text: string) => text.replaceAll(" ", "").length;
  const expectRefused = (before: string, edits: Edit[]) => {
    const delta = measurePagePatch(before, edits);
    const none = { grossCharsChanged: 0, charsAdded: 0 };
    expect(
      checkBudget({ owned: false, page: none, run: none, delta }),
    ).toMatchObject({ allowed: false, code: "PAGE_GROSS_BUDGET" });
  };

  const PLAIN = "Plain text with and .";
  const ONE_WORD = "知識管理平台 End.";
  const CODE = "const a = 1; const b = 2;";
  const REST =
    "Heading bold a link one two nested first second Name Value Alpha 1 Beta 2 Remember [this].";
  it.each([
    ["a comment", "<!--\n\n"],
    ["a tag that hides text", "<pre>\n\n"],
    ["a code fence", "~~~\n"],
  ])("counts the whole page after %s that never closes", (_, text) => {
    expect(measure({ action: "prepend", text })).toBe(
      letters(REST + CODE + PLAIN + ONE_WORD),
    );
  });

  describe("refuses to join the paragraphs of a page", () => {
    const prose = "Some words of a paragraph. ".repeat(12).trim();
    const before = `${prose}\n\n`.repeat(10);
    const starts = [...before.matchAll(/\n\n(?=S)/g)].map(
      ({ index }) => index + 2,
    );
    it.each<[string, Edit[]]>([
      ["with a comment", [{ start: 0, end: 0, text: "<!--\n\n" }]],
      [
        "with a sign in each of them",
        [0, ...starts].map((start) => ({
          start,
          end: start,
          text: start === 0 ? "<!--\n\n" : "+",
        })),
      ],
      [
        "below a copy of them",
        [{ start: 0, end: 0, text: `${before}<!--\n\n` }],
      ],
      [
        "below lines with other line ends",
        compileDocumentPatch(
          before,
          [
            {
              action: "prepend",
              text: `${"a\r\n".repeat(400)}\r\n<!--\r\n`,
            },
          ],
          "markdown",
        ),
      ],
      [
        "without the blank lines",
        starts.map((start) => ({ start: start - 2, end: start, text: " " })),
      ],
    ])("%s", (_, edits) => expectRefused(before, edits));

    it("with two edits that touch at a line end", () => {
      const text = `Here.\n\nThere.\n\n${before}`;
      const actions: PatchAction[] = [
        {
          action: "replace_text",
          find: "Here.",
          replace: "Here.\n\n```\r",
        },
        {
          action: "replace_text",
          find: "\n\nThere.",
          replace: "x`\n\nThere.",
        },
      ];
      expectRefused(text, compileDocumentPatch(text, actions, "markdown"));
    });
  });

  describe("refuses to hide a text below its words in another order", () => {
    const words = Array.from({ length: 400 }, (_, index) => `word${index}`);
    const text = words.join(" ");
    const shuffled = [...words].reverse().join(" ");
    it.each([
      ["in a paragraph", text, `${shuffled} \``, "`"],
      ["in a quote", `> ${text}`, `> ${shuffled}\n>\n> ~~~\n`, ""],
      [
        "in a callout",
        `> [!NOTE]\n> ${text}`,
        `> [!NOTE]\n> ${shuffled}\n>\n> ~~~\n`,
        "",
      ],
      ["in a list item", `- ${text}`, `- ${shuffled}\n\n  ~~~\n  `, ""],
    ])("%s", (_, before, above, below) => {
      expectRefused(before, [
        { start: 0, end: 0, text: above },
        { start: before.length, end: before.length, text: below },
      ]);
    });
  });

  it("counts them on top of what the edits replace", () => {
    expect(
      measure(
        { action: "prepend", text: "<!--\n\n" },
        { action: "replace_text", find: "Plain text", replace: "Some words" },
        { action: "replace_text", find: "const a", replace: "let c" },
      ),
    ).toBe(
      letters(`${REST}with and .= 1; const b = 2;${ONE_WORD}`) +
        "Plain text".length +
        7,
    );
  });

  it("counts them also in lines with an edit", () => {
    const spaces = [...page.matchAll(/(?<=\S) (?=\S)/g)].map(({ index }) => ({
      start: index,
      end: index,
      text: " ",
    }));
    expect(
      measurePagePatch(page, [
        { start: 0, end: 0, text: "<!--\n\n" },
        ...spaces,
      ]).grossCharsChanged,
    ).toBe(letters(REST + CODE + PLAIN + ONE_WORD));
  });

  it.each([
    ["a heading of another level", "## Heading", "#", "Heading"],
    ["an indented paragraph", "Plain", "    ", `${PLAIN}bold a link`],
    ["a quoted paragraph", "Plain", "> ", `${PLAIN}bold a link`],
  ])("counts the words of %s", (_, anchor, text, words) => {
    expect(measure({ action: "insert_before", anchor, text })).toBe(
      letters(words),
    );
  });

  it("counts a line that turns into the hidden target of a link", () => {
    expect(
      measure(
        { action: "insert_before", anchor: "End.", text: "[x]: " },
        { action: "append", text: "\n\n[a link][x]\n" },
      ),
    ).toBe("End.".length);
  });

  it("counts only the text between two lists that grow together", () => {
    const before = "- one\n- two\n\nText\n\n- three\n";
    const start = before.indexOf("Text");
    const edit = { start, end: start + "Text\n\n".length, text: "" };
    expect(measurePagePatch(before, [edit]).grossCharsChanged).toBe(6);
  });

  it("counts a list item that moves once", () => {
    const [first, second] = ["- one two three four\n", "- six seven\n"];
    const before = `- zero\n${first}${second}- end\n`;
    const start = before.indexOf(first);
    const below = start + first.length + second.length;
    expect(
      measurePagePatch(before, [
        { start, end: start + first.length, text: "" },
        { start: below, end: below, text: first },
      ]),
    ).toEqual({ grossCharsChanged: first.length, charsAdded: first.length });
  });

  it("counts a text that an edit hides besides one that it writes again", () => {
    const before = "Keep this. Lose all of that.\n";
    const start = before.indexOf("Lose");
    expect(
      measurePagePatch(before, [
        { start: 0, end: 4, text: "Keep" },
        { start, end: start, text: "`" },
        { start: before.length - 1, end: before.length - 1, text: "`" },
      ]).grossCharsChanged,
    ).toBe("Loseallofthat.".length);
  });

  it("counts the end of a paragraph that a table above it swallows", () => {
    const text = "\n\n| a |\n| --- |\n";
    expect(
      measure({ action: "insert_after", anchor: "Plain text", text }),
    ).toBe(letters("with and . bold a link"));
  });

  const insertBefore = (before: string, anchors: string[], text: string) =>
    anchors.map((anchor): Edit => {
      const start = before.indexOf(anchor);
      return { start, end: start, text };
    });

  it.each([
    ["a bullet", "- Alpha is allowed\n- Beta is forbidden\n", "- Beta"],
    ["a number", "1. Alpha is allowed\n2. Beta is forbidden\n", "2. Beta"],
    [
      "a task",
      "- [ ] Alpha is allowed\n- [ ] Beta is forbidden\n",
      "- [ ] Beta",
    ],
  ])("counts %s that joins the one above it", (_, before, anchor) => {
    const edits = insertBefore(before, [anchor], "x");
    expect(measurePagePatch(before, edits).grossCharsChanged).toBe(
      letters("Beta is forbidden"),
    );
  });

  it("refuses to join all items of a list", () => {
    const names = Array.from({ length: 100 }, (_, index) => `- Item ${index}:`);
    const before = names
      .map((name) => `${name} some more words of it\n`)
      .join("");
    expectRefused(before, insertBefore(before, names.slice(1), "x"));
  });

  it("counts table values that move to another column", () => {
    const before =
      "| Name | Size | Note |\n| --- | --- | --- |\n| Disk | 10 |  |\n| Lamp | 20 |  |\n";
    const edits = insertBefore(before, ["Disk"], "| ");
    expect(measurePagePatch(before, edits).grossCharsChanged).toBe(6);
  });

  it("counts nothing for new columns, rows and items between others", () => {
    const table =
      "| Name | Size |\n| --- | --- |\n| Disk | 10 |\n| Lamp | 20 |\n";
    const column = [
      { find: "Size |", text: " Note |" },
      { find: "--- | --- |", text: " --- |" },
      { find: "10 |", text: " new |" },
      { find: "20 |", text: "  |\n| Desk | 30 |  |" },
    ].map(({ find, text }): Edit => {
      const start = table.indexOf(find) + find.length;
      return { start, end: start, text };
    });
    expect(measurePagePatch(table, column).grossCharsChanged).toBe(0);
    const list = "- one\n- two\n  - nested\n";
    const items = [
      ...insertBefore(list, ["- two"], "  - below one\n- between\n"),
      ...insertBefore(list, ["two"], "the text of "),
    ];
    expect(measurePagePatch(list, items).grossCharsChanged).toBe(0);
  });

  it("counts nothing for thousands of words between the same words", () => {
    const before = `b ${"a, ".repeat(1_000)}end.\n`;
    const edits = [
      { start: 0, end: 0, text: `${"a,".repeat(4_900)} ` },
      ...insertBefore(before, ["end"], "the "),
    ];
    expect(measurePagePatch(before, edits).grossCharsChanged).toBe(0);
  });

  it.each<[string, PatchAction]>([
    [
      "words in a line",
      { action: "replace_text", find: "Plain", replace: "Simple" },
    ],
    ["a part of a word", { action: "replace_text", find: "nd.", replace: "" }],
    [
      "a word of a text without spaces",
      { action: "replace_text", find: "管理", replace: "分享" },
    ],
    [
      "a wider table cell",
      {
        action: "replace_text",
        find: "Alpha",
        replace: "A much longer name than before",
      },
    ],
    [
      "a line of code",
      { action: "replace_text", find: "const a = 1;", replace: "let a = 3;" },
    ],
    [
      "the language of code",
      { action: "replace_text", find: "```js", replace: "```ts" },
    ],
    [
      "a new first list item",
      { action: "insert_before", anchor: "1. first", text: "1. zero\n" },
    ],
    [
      "an item that continues the list below it",
      { action: "insert_before", anchor: "- one", text: "- zero\n\n" },
    ],
    [
      "a list right above another",
      { action: "insert_after", anchor: "example.com).", text: "\n\n- zero" },
    ],
    [
      "lines with other line ends",
      { action: "prepend", text: "- a\r\n- b\r\n\r\nText\r\n\r\n" },
    ],
    [
      "an item at the end of a list above another",
      {
        action: "replace_text",
        find: "- nested\n\n1. first",
        replace: "- nested\n- three\n\n1. first",
      },
    ],
    [
      "a table between two blocks",
      {
        action: "insert_after",
        anchor: "example.com).",
        text: "\n\n| a |\n| --- |\n| b |",
      },
    ],
    [
      "a section",
      { action: "append", text: "\n\n## More\n\n- **x**\n\n```\ncode\n```" },
    ],
    [
      "a target for words in brackets, which the page has escaped",
      { action: "append", text: "\n\n[this]: https://example.com" },
    ],
    [
      "a split paragraph",
      {
        action: "insert_after",
        anchor: "Plain text",
        text: "\n\n| a |\n| --- |\n\n",
      },
    ],
  ])("counts nothing more for %s", (_, action) => {
    expect(measure(action)).toBe(
      measurePatch(compile([action])).grossCharsChanged,
    );
  });
});

describe("measureCreate", () => {
  it("counts the page as added", () => {
    expect(measureCreate("12345")).toEqual({
      grossCharsChanged: 0,
      charsAdded: 5,
    });
  });
});

describe("checkNonOwnedActions", () => {
  it("refuses section removal and replacement", () => {
    expect(
      checkNonOwnedActions([{ action: "remove_section", sectionId: "s" }]),
    ).toMatchObject({ allowed: false, code: "SECTION_ACTION_NOT_OWNED" });
    expect(
      checkNonOwnedActions([
        { action: "replace_section_body", sectionId: "s", text: "x" },
      ]),
    ).toMatchObject({ allowed: false, code: "SECTION_ACTION_NOT_OWNED" });
  });

  it("limits find and expectedMatches", () => {
    expect(
      checkNonOwnedActions([
        { action: "replace_text", find: "x".repeat(501), replace: "" },
      ]),
    ).toMatchObject({ allowed: false, code: "FIND_TOO_LONG" });
    expect(
      checkNonOwnedActions([
        { action: "replace_text", find: "x", replace: "", expectedMatches: 2 },
      ]),
    ).toMatchObject({ allowed: false, code: "EXPECTED_MATCHES" });
    expect(
      checkNonOwnedActions([
        { action: "replace_text", find: "x".repeat(500), replace: "" },
        { action: "append", text: "y" },
      ]),
    ).toEqual({ allowed: true });
  });
});

describe("checkBudget", () => {
  const zero = { grossCharsChanged: 0, charsAdded: 0 };

  it("never limits an owned page", () => {
    expect(
      checkBudget({
        owned: true,
        page: zero,
        run: zero,
        delta: { grossCharsChanged: 1_000_000, charsAdded: 1_000_000 },
      }),
    ).toEqual({ allowed: true });
  });

  it("allows exactly the per-page limits and refuses one more", () => {
    expect(
      checkBudget({
        owned: false,
        page: { grossCharsChanged: 1_999, charsAdded: 9_999 },
        run: zero,
        delta: { grossCharsChanged: 1, charsAdded: 1 },
      }),
    ).toEqual({ allowed: true });
    expect(
      checkBudget({
        owned: false,
        page: { grossCharsChanged: 2_000, charsAdded: 0 },
        run: zero,
        delta: { grossCharsChanged: 1, charsAdded: 0 },
      }),
    ).toMatchObject({ allowed: false, code: "PAGE_GROSS_BUDGET" });
    expect(
      checkBudget({
        owned: false,
        page: { grossCharsChanged: 0, charsAdded: 10_000 },
        run: zero,
        delta: { grossCharsChanged: 0, charsAdded: 1 },
      }),
    ).toMatchObject({ allowed: false, code: "PAGE_ADDED_BUDGET" });
  });

  it("limits the run across non-owned pages", () => {
    expect(
      checkBudget({
        owned: false,
        page: zero,
        run: { grossCharsChanged: 20_000, charsAdded: 0 },
        delta: { grossCharsChanged: 1, charsAdded: 0 },
      }),
    ).toMatchObject({ allowed: false, code: "RUN_GROSS_BUDGET" });
    expect(
      checkBudget({
        owned: false,
        page: zero,
        run: { grossCharsChanged: 0, charsAdded: 50_000 },
        delta: { grossCharsChanged: 0, charsAdded: 1 },
      }),
    ).toMatchObject({ allowed: false, code: "RUN_ADDED_BUDGET" });
  });
});

describe("formatWikiOperationId", () => {
  const RUN = "11111111-1111-4111-8111-111111111111";

  it("is fixed width", () => {
    expect(formatWikiOperationId("wiki-run", RUN, 7)).toBe(
      `wiki-run:${RUN}:0007`,
    );
    expect(formatWikiOperationId("wiki-revert", RUN, 9_999)).toBe(
      `wiki-revert:${RUN}:9999`,
    );
  });

  it("asserts the counter stays within four digits", () => {
    expect(MAX_WIKI_OPERATION_N).toBe(9_999);
    expect(() => formatWikiOperationId("wiki-run", RUN, 10_000)).toThrow();
    expect(() => formatWikiOperationId("wiki-run", RUN, 0)).toThrow();
  });
});
