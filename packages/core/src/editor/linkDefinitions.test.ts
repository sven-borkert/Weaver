import type { JSONContent } from "@tiptap/core";
import { describe, expect, it } from "vitest";
import {
  markdownBlocks,
  parseDocumentBody,
  serializeDocumentBody,
  validateDocumentContent,
} from "./markdown";

const BREAKS = new Set(["paragraph", "heading", "listItem", "tableCell"]);

function visible(node: JSONContent): string {
  if (node.type === "text") return node.text ?? "";
  if (node.type === "hardBreak") return "\n";
  const text = (node.content ?? []).map(visible).join("");
  return BREAKS.has(node.type ?? "") ? `${text}\n` : text;
}

const lines = (markdown: string) =>
  visible(parseDocumentBody(markdown))
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);

const links = (markdown: string) => {
  const found: Array<[string, string]> = [];
  const walk = (node: JSONContent) => {
    const link = node.marks?.find((mark) => mark.type === "link");
    if (link) found.push([node.text ?? "", String(link.attrs?.href)]);
    if (node.type === "image")
      found.push([String(node.attrs?.alt), String(node.attrs?.src)]);
    node.content?.forEach(walk);
  };
  walk(parseDocumentBody(markdown));
  return found;
};

describe("lines that look like link definitions", () => {
  it.each<[string, string[]]>([
    ["[Warning]: Restart!", ["[Warning]: Restart!"]],
    ["[10:00]: Deployed", ["[10:00]: Deployed"]],
    [
      "Intro\n\n[Warning]: Restart!\n\nOutro",
      ["Intro", "[Warning]: Restart!", "Outro"],
    ],
    [
      "[1]: https://example.com/a\n[2]: https://example.com/b",
      ["[1]: https://example.com/a", "[2]: https://example.com/b"],
    ],
    [
      '[1]: https://example.com "Source"',
      ['[1]: https://example.com "Source"'],
    ],
    ["[a]: <my file.md>", ["[a]: <my file.md>"]],
    ["- [x]: done\n- [ ]: open", ["[x]: done", "[ ]: open"]],
    ["1. [api]: ok\n2. [db]: slow", ["[api]: ok", "[db]: slow"]],
    ["- [ ] task\n  [api]: ok\n- plain", ["task", "[api]: ok", "plain"]],
    ["> [api]: ok", ["[api]: ok"]],
    ["> [!NOTE]\n> [api]: ok", ["[api]: ok"]],
    ["| a |\n| --- |\n| [api]: ok |", ["a", "[api]: ok"]],
    ["[a]: b\n\n[a]: c\n\n[a]: b", ["[a]: b", "[a]: c", "[a]: b"]],
    ["[api]: ok\n\nThe [api] is fine", ["[api]: ok", "The [api] is fine"]],
    ["[api]: ok\n\n![api] ![a][b]", ["[api]: ok", "![api] ![a][b]"]],
    ["Text[^1]\n\n[^1]: note", ["Text[^1]", "[^1]: note"]],
    [
      "Text[^1]\n\n[^1]: https://example.com",
      ["Text[^1]", "[^1]: https://example.com"],
    ],
  ])("stay visible: %j", (markdown, expected) => {
    expect(lines(markdown)).toEqual(expected);
    const parsed = parseDocumentBody(markdown);
    expect(() => validateDocumentContent(parsed)).not.toThrow();
    const saved = serializeDocumentBody(parsed);
    expect(lines(saved)).toEqual(expected);
    expect(serializeDocumentBody(parseDocumentBody(saved))).toBe(saved);
  });

  it("keeps footnotes as they were written", () => {
    const markdown = "Text[^1] and **bold[^note]**.\n\n[^1]: A *note*.\n";
    expect(serializeDocumentBody(parseDocumentBody(markdown))).toBe(markdown);
    const text = (value: string): JSONContent => ({
      type: "doc",
      content: [
        { type: "paragraph", content: [{ type: "text", text: value }] },
      ],
    });
    for (const value of ["[^1](a.md)", "[^1][b]", "[^a b]", "[^]", "![^1](x)"])
      expect(parseDocumentBody(serializeDocumentBody(text(value)))).toEqual(
        text(value),
      );
  });
});

describe("link definitions", () => {
  const target = "https://example.com/docs";

  it.each([
    ["a paragraph", "See [docs]."],
    ["a full reference", "See [docs][Docs]."],
    ["a heading", "# See [docs]"],
    ["a bullet list", "- See [docs]"],
    ["an ordered list", "1. See [docs]"],
    ["a task list", "- [ ] See [docs]"],
    ["a mixed list", "- [ ] task\n  - See [docs]\n- plain"],
    ["a quote", "> See [docs]"],
    ["a callout", "> [!NOTE]\n> See [docs]"],
    ["a table cell", "| a |\n| --- |\n| See [docs] |"],
  ])("resolve in %s and disappear", (_name, use) => {
    for (const markdown of [
      `${use}\n\n[docs]: ${target}\n`,
      `[docs]: ${target}\n\n${use}\n`,
    ]) {
      expect(links(markdown).map(([, href]) => href)).toEqual([target]);
      expect(visible(parseDocumentBody(markdown))).not.toContain("[docs]:");
    }
  });

  it.each([
    "getting-started",
    "docs/getting-started",
    "search?q=a",
    "urn:isbn:0451450523",
  ])("resolve with any target where the text names it: %s", (address) => {
    for (const use of [
      "See [the page][P  g].",
      "See [p g][].",
      "![the page][p g]",
    ]) {
      const markdown = `${use}\n\n[p g]: ${address}\n`;
      expect(links(markdown).map(([, href]) => href)).toEqual([address]);
      expect(visible(parseDocumentBody(markdown))).not.toContain("]:");
    }
    expect(links(`See [p g] and \`[p][p g]\`.\n\n[p g]: ${address}\n`)).toEqual(
      [],
    );
  });

  it.each(["notes.markdown", "page.md?plain=1#L3", "tel:+4930123456"])(
    "resolve where the text only repeats the label: %s",
    (address) => {
      expect(links(`See [docs].\n\n[docs]: ${address}\n`)).toEqual([
        ["docs", address],
      ]);
    },
  );

  it("resolve pictures", () => {
    expect(links("![Shot][s]\n\n[s]: a.assets/shot.png\n")).toEqual([
      ["Shot", "a.assets/shot.png"],
    ]);
  });

  it("leave no empty paragraph behind", () => {
    const content = parseDocumentBody(
      `See [docs].\n\n[docs]: ${target}\n`,
    ).content!;
    expect(content.map((node) => node.type)).toEqual(["paragraph"]);
  });

  it("stay visible inside a list or quote, and still resolve", () => {
    for (const markdown of [
      `- [docs]: ${target}\n\nSee [docs].`,
      `> [docs]: ${target}\n\nSee [docs].`,
      `1. [docs]: ${target}\n\nSee [docs].`,
    ]) {
      expect(lines(markdown)).toEqual([`[docs]: ${target}`, "See docs."]);
      expect(links(markdown)).toContainEqual(["docs", target]);
      expect(links(markdown)).not.toContainEqual(["docs]", target]);
      expect(links(markdown).filter(([text]) => text === "docs")).toHaveLength(
        1,
      );
    }
  });

  it("keep the unused lines of a list of sources", () => {
    const markdown = `See [2].\n\n[1]: ${target}/1\n[2]: ${target}/2\n[3]: ${target}/3\n`;
    expect(lines(markdown)).toEqual([
      "See 2.",
      `[1]: ${target}/1`,
      `[2]: ${target}/2`,
      `[3]: ${target}/3`,
    ]);
    expect(links(markdown)[0]).toEqual(["2", `${target}/2`]);
  });

  it("stay fast in large numbers", () => {
    const definitions = Array.from(
      { length: 5_000 },
      (_, index) => `[s${index}]: https://example.com/${index}`,
    );
    const used = definitions.map((_, index) => `See [s${index}].`);
    const started = performance.now();
    expect(lines(definitions.join("\n\n"))).toHaveLength(5_000);
    expect(links([...used, ...definitions].join("\n\n"))).toHaveLength(5_000);
    expect(performance.now() - started).toBeLessThan(5_000);
  });

  it("report the same blocks as the parser reads", () => {
    const types = (markdown: string) =>
      markdownBlocks(markdown).map(({ type }) => type);
    expect(types("[Warning]: Restart!\n")).toEqual(["paragraph"]);
    expect(types(`See [docs].\n\n[docs]: ${target}\n`)).toEqual([
      "paragraph",
      "space",
      "def",
    ]);
  });
});

it.each([
  "See [a].\n\n[a]: a.md\n[a]: a.md\n\n[a]: a.md\nEnd\n",
  "[a]: a.md\n[a]: a.md\n[a]",
])("the blocks hold the whole source of %j", (markdown) => {
  const blocks = markdownBlocks(markdown);
  expect(blocks.map(({ raw }) => raw).join("")).toBe(markdown);
});

it("never drops a word, whatever the lines look like", () => {
  let seed = 7;
  const random = (count: number) => {
    seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648;
    return Math.floor((seed / 2_147_483_648) * count);
  };
  const pick = <T>(values: readonly T[]) => values[random(values.length)]!;
  const label = () => pick(["a", "b", "^1", "x", " ", "10:00", "A b"]);
  let word = 0;
  const fresh = () => `w${word++}`;
  const line = () =>
    pick([
      () => `[${label()}]: ${fresh()}`,
      () => `[${label()}]: https://example.com/${fresh()}`,
      () => `[${label()}]: <${fresh()}.md> "${fresh()}"`,
      () => `${fresh()} [${label()}] ${fresh()}`,
      () => `${fresh()} [${fresh()}][${label()}]`,
      () => "",
      () => "",
    ])();
  const prefix = () =>
    pick(["", "", "", "- ", "  ", "> ", "1. ", "- [ ] ", "> - ", "    "]);
  for (let round = 0; round < 400; round++) {
    const first = word;
    const markdown = Array.from(
      { length: 1 + random(8) },
      () => prefix() + line(),
    ).join("\n");
    const saved = serializeDocumentBody(parseDocumentBody(markdown));
    for (let index = first; index < word; index++)
      expect(
        saved,
        `w${index} is gone from ${JSON.stringify(markdown)}`,
      ).toMatch(new RegExp(`w${index}(?!\\d)`));
  }
});
