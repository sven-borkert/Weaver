import { parseDocumentBody } from "@weaver/core/editor/markdown";
import { describe, expect, it } from "vitest";
import { htmlToMarkdown } from "./htmlToMarkdown";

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

  it("drops images without a source and collapses blank runs", () => {
    expect(htmlToMarkdown('<p>a</p><img src=""><p></p><p>b</p>')).toBe(
      "a\n\nb\n",
    );
  });

  it("keeps a manual line break outside a table as a Markdown hard break", () => {
    expect(htmlToMarkdown("<p>a<br>b</p>")).toBe("a  \nb\n");
  });
});
