import { describe, expect, it } from "vitest";

import { parseDocumentBody, serializeDocumentBody } from "../editor/markdown";
import { MAX_LOG_ENTRY_CHARS } from "./log";
import { parseLogEntry } from "./logEntry";

const defaults = {
  text: "  First line\nSecond line  ",
  localTime: "14:32",
  authorName: "Alice *Admin*",
  timestamps: true,
  includeAuthor: true,
};

describe("parseLogEntry", () => {
  it.each([
    [true, true, "## 14:32\n\n**Alice \\*Admin\\*:**\n\n"],
    [true, false, "## 14:32\n\n"],
    [false, true, "**Alice \\*Admin\\*:**\n\n"],
    [false, false, ""],
  ] as const)(
    "round-trips timestamps=%s, includeAuthor=%s",
    (timestamps, includeAuthor, prefix) => {
      const entry = parseLogEntry({ ...defaults, timestamps, includeAuthor });
      const saved = serializeDocumentBody(entry);
      expect(saved).toBe(`${prefix}First line\nSecond line\n`);
      expect(parseDocumentBody(saved)).toEqual(entry);
    },
  );

  it("omits a missing author", () => {
    const entry = parseLogEntry({ ...defaults, authorName: null });
    expect(serializeDocumentBody(entry)).toBe(
      "## 14:32\n\nFirst line\nSecond line\n",
    );
  });

  it("keeps punctuation and newlines in display names from injecting Markdown", () => {
    const authorName = "A\\B*C_D[E]F<G&H `code` ~strike~ $admin$\n\n## 17:00";
    const entry = parseLogEntry({ ...defaults, authorName });
    const saved = parseDocumentBody(serializeDocumentBody(entry));
    expect(saved.content?.[1]).toEqual({
      type: "paragraph",
      content: [
        {
          type: "text",
          text: authorName.replace("\n\n", " ") + ":",
          marks: [{ type: "bold" }],
        },
      ],
    });
  });

  it.each(["[14:30]: restart", "[build]: successful\n[deploy]: done"])(
    "keeps a reference-only update as literal text: %s",
    (text) => {
      const entry = parseLogEntry({ ...defaults, text });
      const saved = parseDocumentBody(serializeDocumentBody(entry));
      expect(saved.content?.at(-1)).toEqual({
        type: "paragraph",
        content: [{ type: "text", text }],
      });
    },
  );

  it("keeps reference links defined and used within one update", () => {
    const entry = parseLogEntry({
      ...defaults,
      text: "[14:30]: restart\n\nRead [docs]\n\n[docs]: https://example.com",
    });
    expect(serializeDocumentBody(entry)).toContain(
      "\\[14:30\\]: restart\n\nRead [docs](https://example.com)",
    );
  });

  it("keeps repeated status labels, even if the lexer discards a duplicate definition", () => {
    const text = "[build]: failed\n\n[build]: fixed";
    const saved = serializeDocumentBody(parseLogEntry({ ...defaults, text }));
    expect(saved).toContain("\\[build\\]: failed\n\n\\[build\\]: fixed");
  });

  const stored = (text: string) =>
    serializeDocumentBody(
      parseLogEntry({
        ...defaults,
        text,
        timestamps: false,
        includeAuthor: false,
      }),
    );

  it.each([
    [
      "- [api]: ok\n- [db]: degraded",
      "- \\[api\\]: ok\n- \\[db\\]: degraded\n",
    ],
    ["- deploy\n  - [api]: ok", "- deploy\n  - \\[api\\]: ok\n"],
    ["- deploy\n\n  [api]: ok", "- deploy\n\n  \\[api\\]: ok\n"],
    ["> status\n>\n> [api]: ok", "> status\n>\n> \\[api\\]: ok\n"],
    ["> [api]: ok", "> \\[api\\]: ok\n"],
  ])("keeps a nested status line: %j", (text, expected) => {
    expect(stored(text)).toBe(expected);
  });

  it.each([
    [
      "[deploy]: done\n\nDetails: [deploy](https://ci.example.com/run/42)",
      "\\[deploy\\]: done\n\nDetails: [deploy](https://ci.example.com/run/42)\n",
    ],
    [
      "Use `[x]` for done.\n\n[x]: shipped",
      "Use `[x]` for done.\n\n\\[x\\]: shipped\n",
    ],
    [
      "[14:30]: restart\n[14:30]: all services back up",
      "\\[14:30\\]: restart\n\\[14:30\\]: all services back up\n",
    ],
    [
      "The [api] is fine\n\n[api]: ok",
      "The \\[api\\] is fine\n\n\\[api\\]: ok\n",
    ],
  ])("keeps a status line whose label is repeated: %j", (text, expected) => {
    expect(stored(text)).toBe(expected);
  });

  it("keeps a closing checklist and reference links beside definitions", () => {
    expect(stored("[14:30]: restart\n\n- [x] verify\n- [ ] cleanup")).toBe(
      "\\[14:30\\]: restart\n\n- [x] verify\n- [ ] cleanup\n",
    );
    expect(
      stored("See [docs]\n\n[docs]: https://example.com\n\n- [x] verify"),
    ).toBe("See [docs](https://example.com)\n\n- [x] verify\n");
  });

  it("keeps the structure given by the first line's indentation", () => {
    expect(stored("\n  - a\n  - b\n  - c")).toBe("- a\n- b\n- c\n");
    expect(stored("    one\n    two")).toBe("```\none\ntwo\n```\n");
  });

  it("removes invisible control characters and names the one it refuses", () => {
    expect(stored("Agenda\u000BItem one")).toBe("Agenda\nItem one\n");
    expect(stored("tests passed \u001b[32mOK\u001b[0m")).toBe(
      "tests passed OK\n",
    );
    expect(() => stored("bad\u0000text")).toThrow("null character");
  });

  it("reads back a nested bullet without text", () => {
    const text = "- deploy\n  - \n- test\n";
    expect(stored(text)).toBe(text);
  });

  it("refuses an entry the page cannot hold", () => {
    expect(() => stored("- ![a](b.png)")).toThrow("unsupported Markdown");
  });

  it.each([
    "  ",
    "![bad](/diagram.png)",
    "bad\u0000text",
    "x".repeat(MAX_LOG_ENTRY_CHARS + 1),
  ])("rejects invalid text before a write", (text) => {
    try {
      parseLogEntry({ ...defaults, text });
    } catch (error) {
      expect(error).toMatchObject({
        code: "BAD_REQUEST",
        details: { field: "text" },
      });
      return;
    }
    expect.fail("Accepted invalid log entry");
  });
});
