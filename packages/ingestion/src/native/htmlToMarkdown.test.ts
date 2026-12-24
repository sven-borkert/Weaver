import {
  parseDocumentBody,
  serializeDocumentBody,
} from "@weaver/core/editor/markdown";
import { describe, expect, it } from "vitest";
import { htmlToMarkdown } from "./htmlToMarkdown";

type Node = ReturnType<typeof parseDocumentBody>;

/** What a reader sees of each text, and where it leads. */
function shown(node: Node): Array<[text: string, href: string | null]> {
  if (node.type === "text")
    return [
      [
        node.text!,
        (node.marks?.find((mark) => mark.type === "link")?.attrs?.href as
          string | undefined) ?? null,
      ],
    ];
  return (node.content ?? []).flatMap(shown);
}

describe("htmlToMarkdown", () => {
  it("renders headings, lists, emphasis, and GFM tables", () => {
    const markdown = htmlToMarkdown(
      "<h1>Title</h1><p>Body <strong>bold</strong> and <em>em</em>.</p><ul><li>one</li><li>two</li></ul><table><tr><td>A</td><td>B</td></tr><tr><td>1|x</td><td>line<br>break</td></tr></table>",
    );
    expect(markdown).toBe(
      "# Title\n\nBody **bold** and _em_.\n\n- one\n- two\n\n| A | B |\n| --- | --- |\n| 1\\|x | line<br>break |\n",
    );
  });

  it("writes the rows of a table inside a cell once, as lines of that cell", () => {
    expect(
      htmlToMarkdown(
        "<table><tr><td>Server</td><td>Ports</td></tr><tr><td>web</td><td><p>Open:</p><table><tr><td>80</td><td>http</td></tr><tr><td>443</td><td><p>https</p><p>TLS</p></td></tr></table><p></p></td></tr></table>",
      ),
    ).toBe(
      "| Server | Ports |\n| --- | --- |\n| web | Open:<br><br>80 \\| http<br>443 \\| https TLS |\n",
    );
  });

  it("reads each text once however deep the tables are nested", () => {
    let html = "needle";
    for (let depth = 0; depth < 40; depth++)
      html = `<table><tr><td>${html}</td><td>side</td></tr></table>`;

    const markdown = htmlToMarkdown(html);

    expect(markdown.split("needle")).toHaveLength(2);
    expect(markdown.split("side")).toHaveLength(41);
  });

  it.each([
    "snake_case_name",
    "2 * 3 * 4",
    "C:\\temp\\new",
    "[Warning]",
    "a|b",
    "a\\|b",
  ])("keeps %s as it is in a cell", (text) => {
    const markdown = htmlToMarkdown(
      `<table><tr><td>Head</td></tr><tr><td>${text}</td></tr></table>`,
    );

    expect(JSON.stringify(parseDocumentBody(markdown))).toContain(
      `"text":${JSON.stringify(text)}`,
    );
  });

  it.each([
    ["user_name@example.org", "mailto:user_name@example.org"],
    ["_first_last_@example.org", "mailto:_first_last_@example.org"],
    ["plain.name@example.org", "mailto:plain.name@example.org"],
    ["https://example.org/user_guide", "https://example.org/user_guide"],
    ["https://example.org/a_b_c/*x*?q=[1]", null],
    ["www.example.org/user_guide", "http://www.example.org/user_guide"],
  ])("links the whole of %s, also once it was saved", (address, href) => {
    for (const html of [
      `<p>${address}</p>`,
      `<table><tr><td>Head</td></tr><tr><td>${address}</td></tr></table>`,
      `<table><tr><td>Head</td></tr><tr><td><table><tr><td>${address}</td></tr></table></td></tr></table>`,
    ]) {
      const doc = parseDocumentBody(htmlToMarkdown(html));
      const saved = parseDocumentBody(serializeDocumentBody(doc));

      for (const version of [doc, saved])
        expect(shown(version)).toContainEqual([address, href ?? address]);
    }
  });

  it("links addresses between other text and leaves that text as it is", () => {
    const doc = parseDocumentBody(
      htmlToMarkdown(
        "<table><tr><td>Head</td></tr><tr><td>Ask a_b@x.org, <strong>c_d@x.org</strong> or snake_case|1 (https://x.org/e_f).</td></tr></table>",
      ),
    );

    expect(shown(doc)).toEqual([
      ["Head", null],
      ["Ask ", null],
      ["a_b@x.org", "mailto:a_b@x.org"],
      [", ", null],
      ["c_d@x.org", "mailto:c_d@x.org"],
      [" or snake_case|1 (", null],
      ["https://x.org/e_f", "https://x.org/e_f"],
      [").", null],
    ]);
  });

  it("keeps the target of a Word link whose text is another address", () => {
    const doc = parseDocumentBody(
      htmlToMarkdown(
        '<p><a href="https://real.example/x_y">see https://shown.example/x_y</a></p>',
      ),
    );

    expect(shown(doc)).toEqual([
      ["see https://shown.example/x_y", "https://real.example/x_y"],
    ]);
  });

  it("keeps the rows of a table apart at the third level", () => {
    const table = (rows: string[][]) =>
      `<table>${rows.map((row) => `<tr>${row.map((cell) => `<td>${cell}</td>`).join("")}</tr>`).join("")}</table>`;
    const ports = table([
      ["80", "http"],
      ["443", "<p>https</p><p>TLS</p>"],
    ]);

    expect(
      htmlToMarkdown(table([["Server"], [table([["ports", ports]])]])),
    ).toBe(
      "| Server |\n| --- |\n| ports \\| 80 \\| http<br>443 \\| https TLS |\n",
    );
    expect(
      htmlToMarkdown(
        table([["Site"], [table([["web", table([["ports", ports]])]])]]),
      ),
    ).toContain("http<br>443");
  });

  it("drops images without a source and collapses blank runs", () => {
    expect(htmlToMarkdown('<p>a</p><img src=""><p></p><p>b</p>')).toBe(
      "a\n\nb\n",
    );
  });

  it("keeps a manual line break outside a table as a Markdown hard break", () => {
    expect(htmlToMarkdown("<p>a<br>b</p>")).toBe("a  \nb\n");
  });
});
