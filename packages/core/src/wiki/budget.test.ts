import { describe, expect, it } from "vitest";
import {
  applyDocumentPatch,
  compileDocumentPatch,
  type PatchAction,
} from "../documents/patch";
import { parseDocumentBody, serializeDocumentBody } from "../editor/markdown";
import {
  checkBudget,
  checkNonOwnedActions,
  formatWikiOperationId,
  MAX_WIKI_OPERATION_N,
  measureCreate,
  measurePatch,
  measureReformatted,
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

describe("measureReformatted", () => {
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
        "End.",
      ].join("\n\n"),
    ),
  );
  const measure = (...actions: PatchAction[]) =>
    measureReformatted(page, applyDocumentPatch(page, actions, "markdown"));

  it.each([
    ["a comment", "<!--\n\n"],
    ["a tag that hides text", "<pre>\n\n"],
    ["a code fence", "~~~\n"],
  ])("counts the lines after %s that never closes", (_, text) => {
    // Everything but the plain last line.
    const formatted =
      "Heading Plain text with bold and a link. one two nested first second Name Value Alpha 1 Beta 2 const a = 1; const b = 2; Remember [this].";
    const counted = measure({ action: "prepend", text });
    expect(counted).toBeGreaterThan(formatted.length - 40);
    expect(counted).toBeLessThan(page.length);
  });

  it.each<[string, PatchAction]>([
    [
      "words in a line",
      { action: "replace_text", find: "Plain", replace: "Simple" },
    ],
    [
      "a heading's level",
      { action: "replace_text", find: "## H", replace: "### H" },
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
    [
      "two joined paragraphs",
      { action: "replace_text", find: ".\n\n- one", replace: ". - one" },
    ],
  ])("leaves %s to the patch's own measure", (_, action) => {
    expect(measure(action)).toBe(0);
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
