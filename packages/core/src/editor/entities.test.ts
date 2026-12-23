import type { JSONContent } from "@tiptap/core";
import { describe, expect, it } from "vitest";
import {
  parseDocumentBody,
  serializeDocumentBody,
  validateDocumentContent,
} from "./markdown";

const ID = "6f1f39d4-3f6a-4b7e-9a80-0a4c3a3f1b2c";

const save = (markdown: string): string => {
  const document = parseDocumentBody(markdown);
  validateDocumentContent(document);
  return serializeDocumentBody(document);
};
const firstText = (markdown: string): string | undefined =>
  parseDocumentBody(markdown).content?.[0]?.content?.[0]?.text;
const attrsOf = (node: JSONContent | undefined) =>
  node?.attrs ?? node?.marks?.[0]?.attrs;

describe("character references", () => {
  it.each([
    ["&copy; 2026", "© 2026"],
    ["&#169; &#xA9; &#XA9;", "© © ©"],
    ["a&nbsp;b", "a\u00a0b"],
    ["5 &mdash; 6 &hellip;", "5 — 6 …"],
    ["&lt;b&gt; &amp;copy;", "<b> &copy;"],
    ["&amp;amp;", "&amp;"],
    ["*&copy;*", "©"],
    ["# &copy;", "©"],
    ["&#0; &#xD800; &#9999999;", "\ufffd \ufffd \ufffd"],
    ["a&#10;b&NewLine;c", "a b c"],
  ])("are read as the character: %s", (markdown, text) => {
    expect(firstText(markdown)).toBe(text);
  });

  it.each([
    "&notaname;",
    "&copy 2026",
    "& b",
    "&#;",
    "&#x;",
    "R&D;",
    "&#12345678;",
  ])("stay text when they are none: %s", (markdown) => {
    expect(firstText(markdown)).toBe(markdown);
  });

  it.each([String.raw`\&copy;`, "`&copy;`", "&amp;copy;"])(
    "stay text where Markdown says so: %s",
    (markdown) => {
      expect(firstText(markdown)).toBe("&copy;");
      expect(firstText(save(markdown))).toBe("&copy;");
    },
  );

  it("are read in link targets, titles and pictures", () => {
    const [link, picture] = parseDocumentBody(
      '[a](https://a.b/?c=1&amp;d=2 "&quot;t&quot;")\n\n![&copy; b](p&amp;q.png "&reg;")\n',
    ).content!;
    expect(attrsOf(link!.content![0])).toEqual({
      href: "https://a.b/?c=1&d=2",
      title: '"t"',
    });
    expect(picture!.attrs).toEqual({
      src: "p&q.png",
      alt: "© b",
      title: "®",
    });
  });

  it("are read in link definitions, plain addresses and references", () => {
    const [byLabel, plain, reference] = parseDocumentBody(
      `[a]\n\nhttps://a.b/?c=1&amp;d=2\n\n[R&amp;D](weaver://document/${ID})\n\n[a]: https://a.b/?e=1&amp;f=2 "&copy;"\n`,
    ).content!;
    expect(attrsOf(byLabel!.content![0])).toEqual({
      href: "https://a.b/?e=1&f=2",
      title: "©",
    });
    expect(plain!.content![0]!.text).toBe("https://a.b/?c=1&d=2");
    expect(attrsOf(plain!.content![0])?.href).toBe("https://a.b/?c=1&d=2");
    expect(attrsOf(reference!.content![0])?.label).toBe("R&D");
  });

  it("are read in the attributes of a picture tag", () => {
    const [picture] = parseDocumentBody(
      '<img src="p&amp;q.png" alt="&copy; &#10;b" width="40">\n',
    ).content!;
    expect(picture!.attrs).toMatchObject({ src: "p&q.png", alt: "© \nb" });
  });

  it.each([
    ["&copy; 2026", "© 2026\n"],
    ["[a](?b=1&amp;copy;)", "[a](?b=1&amp;copy;)\n"],
    ['[a](b "&amp;copy;")', '[a](b "&amp;copy;")\n'],
    ["![&amp;copy;](a.png)", "![&amp;copy;](a.png)\n"],
    [
      `[&amp;copy;](weaver://document/${ID})`,
      `[&amp;copy;](weaver://document/${ID})\n`,
    ],
    ["&#35; no heading", "\\# no heading\n"],
    ["&#42;a&#42;", "\\*a\\*\n"],
  ])("are written so that %s means the same again", (markdown, saved) => {
    expect(save(markdown)).toBe(saved);
    expect(parseDocumentBody(saved)).toEqual(parseDocumentBody(markdown));
  });

  it.each(["> a\n&nbsp;", "> &nbsp;\nb", "- a\n&nbsp;", "| &nbsp; |\n| - |"])(
    "keep a no-break space that is no paragraph of its own: %s",
    (markdown) => {
      const document = parseDocumentBody(markdown);
      validateDocumentContent(document);
      expect(JSON.stringify(document)).toContain("\u00a0");
      expect(parseDocumentBody(serializeDocumentBody(document))).toEqual(
        document,
      );
    },
  );

  it("keep an empty paragraph between others", () => {
    const { content } = parseDocumentBody("a\n\n&nbsp;\n\nb\n");
    expect(content?.map((node) => node.content?.length)).toEqual([1, 0, 1]);
    expect(parseDocumentBody(save("a\n\n&nbsp;\n\nb\n")).content).toEqual(
      content,
    );
  });
});
