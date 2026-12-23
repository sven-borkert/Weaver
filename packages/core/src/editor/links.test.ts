import type { JSONContent } from "@tiptap/core";
import { describe, expect, it } from "vitest";
import {
  parseDocumentBody,
  serializeDocumentBody,
  validateDocumentContent,
} from "./markdown";

const ID = "6f1f39d4-3f6a-4b7e-9a80-0a4c3a3f1b2c";

const doc = (...content: JSONContent[]): JSONContent => ({
  type: "doc",
  content: [{ type: "paragraph", content }],
});
const link = (text: string, href: string, title: string | null = null) => ({
  type: "text",
  marks: [{ type: "link", attrs: { href, title } }],
  text,
});
const plain = (text: string) => ({ type: "text", text });

function reopened(document: JSONContent): JSONContent {
  const again = parseDocumentBody(serializeDocumentBody(document));
  validateDocumentContent(again);
  return again;
}

describe("links", () => {
  it.each([
    String.raw`https://a.b/\*c`,
    String.raw`C:\dir\file`,
    String.raw`\\server\(x)`,
    "https://a.b/c\\",
    "a (b) c\\",
    "https://a.b/?c&copy;=1",
    "https://a.b/?c&amp;d",
  ])("keep the target %s", (href) => {
    const document = doc(link("text", href));
    expect(reopened(document)).toEqual(document);
  });

  it.each([String.raw`C:\*`, 'say "&copy;"', "&amp;"])(
    "keep the title %s",
    (title) => {
      const document = doc(link("text", "a.md", title));
      expect(reopened(document)).toEqual(document);
    },
  );

  it.each([
    ["a link", link("here", "a.md")],
    [
      "a cross-reference",
      {
        type: "crossref",
        attrs: { targetType: "document", targetId: ID, label: "Here" },
      },
    ],
  ])("do not become a picture when %s follows a `!`", (_name, node) => {
    const document = doc(plain("Look!"), node);
    expect(reopened(document)).toEqual(document);
  });

  it("leave a `!` alone where nothing follows it", () => {
    expect(serializeDocumentBody(doc(plain("Look! Now!")))).toBe(
      "Look! Now!\n",
    );
  });

  it.each([
    ["[a [b](c.md) d](e.md)", "a [b](c.md) d"],
    ["[a [b] d](e.md)\n\n[b]: ./c.md", "a [b] d"],
  ])("inside the text of a link stay text: %s", (markdown, text) => {
    const document = parseDocumentBody(markdown);
    validateDocumentContent(document);
    expect(document.content![0]!.content).toEqual([link(text, "e.md")]);
    expect(reopened(document).content![0]).toEqual(document.content![0]);
  });

  it("hold brackets that are escaped as text", () => {
    const document = parseDocumentBody(String.raw`[x !\[y\](z.png)](t.md)`);
    validateDocumentContent(document);
    expect(document.content![0]!.content).toEqual([
      link("x ![y](z.png)", "t.md"),
    ]);
    expect(reopened(document)).toEqual(document);
  });

  it("stay text after a picture in the same link", () => {
    const document = parseDocumentBody("[![a](b.png) [c](d.md)](e.md)");
    validateDocumentContent(document);
    expect(document.content).toEqual([
      {
        type: "image",
        attrs: { src: "b.png", title: null, alt: "a", href: "e.md" },
      },
      { type: "paragraph", content: [link("[c](d.md)", "e.md")] },
    ]);
  });

  it.each(["[](a.md)", "[ ](a.md)", "before [](a.md) after"])(
    "without a text stay visible: %s",
    (markdown) => {
      const document = parseDocumentBody(markdown);
      validateDocumentContent(document);
      expect(document.content![0]!.content).toEqual([plain(markdown)]);
      expect(reopened(document)).toEqual(document);
    },
  );
});

describe("an address in a text", () => {
  it.each([
    ["https://a.b/c?!.,:;*_'\"~", "https://a.b/c"],
    ["(https://a.b/c)", "https://a.b/c"],
    ["https://a.b/(c)).", "https://a.b/(c)"],
    ["https://a.b/(c.)d(e", "https://a.b/(c.)d"],
    ["https://a.b/c&amp;.", "https://a.b/c"],
    ["https://a.b/c&d;e", "https://a.b/c&d;e"],
  ])("%s ends where its text ends", (text, address) => {
    const { content } = parseDocumentBody(text).content![0]!;
    const found = content!.find(({ marks }) => marks?.[0]?.type === "link");
    expect(found?.text).toBe(address);
  });

  it("of a link may have spaces around it", () => {
    const document = parseDocumentBody('[a](  \n b  "c" )[d](\u00a0e\u00a0)');
    expect(document).toEqual(doc(link("a", "b", "c"), link("d", "e")));
  });
});

describe("the description of a picture", () => {
  it.each([
    String.raw`C:\dir\*`,
    "a\\",
    String.raw`a [b] \[c\] ![d](e)`,
    "a &copy; &amp;",
    "*a* `b` <c>",
  ])("survives a save: %s", (alt) => {
    const image = { type: "image", attrs: { src: "a.png", title: null, alt } };
    const document = { type: "doc", content: [image] };
    expect(reopened(document)).toEqual(document);
  });

  it("is read without its escapes", () => {
    const { content } = parseDocumentBody(String.raw`![a\*b \\ c\d](x.png)`);
    expect(content![0]!.attrs!.alt).toBe(String.raw`a*b \ c\d`);
  });
});
