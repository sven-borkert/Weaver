import { describe, expect, it } from "vitest";
import { parseDocumentBody } from "../editor/markdown";
import { importNotes } from "./importNotes";

const HTML = "HTML tags and comments are shown as text.";
const FOOTNOTES = "Footnotes are shown as text.";

describe("importNotes", () => {
  it.each([
    ["a tag block", "<details>\n<summary>More</summary>\n\nText\n\n</details>"],
    ["an inline tag", "H<sub>2</sub>O"],
    ["a closing tag alone", "Text</div>"],
    ["a comment", "Before <!-- hidden --> after"],
    ["a tag in a table cell", "| a |\n| --- |\n| <b>x</b> |"],
  ])("names %s", (_, markdown) => {
    expect(importNotes(parseDocumentBody(markdown))).toEqual([HTML]);
  });

  it("names footnotes", () => {
    expect(importNotes(parseDocumentBody("Text[^1].\n\n[^1]: A note"))).toEqual(
      [FOOTNOTES],
    );
  });

  it("names each kind once", () => {
    const markdown = "<b>a</b> <i>b</i>[^x]\n\n<u>c</u>\n\n[^x]: d";
    expect(importNotes(parseDocumentBody(markdown))).toEqual([HTML, FOOTNOTES]);
  });

  it.each([
    ["comparisons", "1 < 2, a<b, x < y > z and a<b && c>d"],
    ["code", "`<b>` and `[^1]`\n\n```html\n<b>x</b> [^1]\n```"],
    ["line breaks and pictures", 'a<br>b\n\n<img src="x.png" width="20">'],
    ["links", "<https://example.com> and [a][1]\n\n[1]: https://example.com"],
    ["status lines", "[Warning]: Restart!"],
    ["a diagram", "```mermaid\nflowchart TD\nA[a<b>b</b>] --> B\n```"],
  ])("says nothing about %s", (_, markdown) => {
    expect(importNotes(parseDocumentBody(markdown))).toEqual([]);
  });

  it("reads long lines of brackets quickly", () => {
    const content = ["[^<a", "<a x", "[^", `<a${" ".repeat(1_000)}`].map(
      (part) => ({
        type: "text",
        text: part.repeat(1_000_000 / part.length),
      }),
    );
    const started = performance.now();
    importNotes({ type: "doc", content });
    expect(performance.now() - started).toBeLessThan(1_000);
  });
});
