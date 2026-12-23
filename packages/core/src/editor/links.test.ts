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
    String.raw`C:\€\“a”\😀`,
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

  it.each(["\n", "\r", "\r\n", "\n\n", "\n \n"])(
    "keep the line break %j in their target and title, also as a picture",
    (lineBreak) => {
      const inside = `a${lineBreak}b`;
      const document: JSONContent = {
        type: "doc",
        content: [
          ...doc(link("text", inside, inside)).content!,
          {
            type: "image",
            attrs: { src: "a.png", alt: inside, title: inside, href: inside },
          },
        ],
      };
      expect(reopened(document)).toMatchObject(document);
    },
  );

  it("leave a description on two lines as it is written", () => {
    const written = '![one\ntwo](a.png "three\nfour")\n';
    expect(serializeDocumentBody(parseDocumentBody(written))).toBe(written);
  });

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

  it.each(["bold", "italic", "strike", "underline"])(
    "keep the signs of their target and title apart from %s text",
    (type) => {
      const marks = [{ type }];
      const inside = link("[b]", "c++d++.md", "e (f* g** h~~");
      const document = doc(
        { ...plain("a"), marks },
        { ...inside, marks: [...inside.marks, ...marks] },
        { ...plain("i"), marks },
      );
      const read = reopened(document).content![0]!.content!;
      expect(read.map(({ text }) => text)).toEqual(["a", "[b]", "i"]);
      for (const node of read) expect(node.marks).toContainEqual(marks[0]);
      expect(read[1]!.marks).toContainEqual(inside.marks[0]);
    },
  );

  it("keep brackets in their targets apart from formatted text between them", () => {
    const marks = [{ type: "underline" }];
    const document = doc(
      link("a", "b(c.md"),
      { ...plain("d"), marks },
      link("e", "f)g.md"),
    );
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

  it.each([
    [["a`b"], true],
    [["a``b`"], true],
    [["a`b]"], false],
    [["a`b\\"], false],
    [["a`b", " c"], false],
  ])("hold code with a backtick, as text if it must: %j", (texts, isCode) => {
    const [{ marks }] = [link("", "c.md")];
    const code = [...marks, { type: "code" }];
    const [first, ...rest] = texts as [string, ...string[]];
    const nodes = [
      { ...plain(first), marks: code },
      ...rest.map((text) => link(text, "c.md")),
      plain(" d "),
      { ...plain("e"), marks: [{ type: "code" }] },
    ];
    const read = reopened(doc(...nodes)).content![0]!.content!.slice(0, -2);
    expect(read.map(({ text }) => text).join("")).toBe(texts.join(""));
    for (const node of read) expect(node.marks).toContainEqual(marks[0]);
    expect(read[0]!.marks).toHaveLength(isCode ? 2 : 1);
  });

  it.each([
    [["a[0] `x`"]],
    [["`x`"], "bold"],
    [["`x`", " tail"]],
    [["\\ `b` [c]", " d"], "italic"],
    [["`a` `b`"]],
  ])("keep code with pairs of backticks: %j %s", (texts, ...types) => {
    const [first, ...rest] = texts;
    const marks = link("", "c.md").marks.concat(
      types.map((type) => ({ type, attrs: undefined }) as never),
    );
    const document = doc(
      { ...plain(first!), marks: [...marks, { type: "code" }] },
      ...rest.map((text) => ({ ...plain(text), marks })),
    );
    const shape = ({ content }: JSONContent) =>
      content![0]!.content!.map(({ text, marks }) => [
        text,
        marks!.map(({ type }) => type).sort(),
      ]);
    expect(shape(reopened(document))).toEqual(shape(document));
  });

  it.each([
    ["[](a.md)"],
    ["[ ](a.md)"],
    ["before [](a.md) after"],
    ["[&nbsp;](a.md)", "[\u00a0](a.md)"],
  ])("without a text stay visible: %s", (markdown, shown = markdown) => {
    const document = parseDocumentBody(markdown);
    validateDocumentContent(document);
    expect(document.content![0]!.content).toEqual([plain(shown)]);
    expect(reopened(document)).toEqual(document);
  });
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

describe("an address without a link", () => {
  const linkOf = (document: JSONContent): unknown[] => {
    const nodes = document.content![0]!.content!;
    const found = nodes.find(({ marks }) => marks?.[0]?.type === "link");
    return [
      nodes.map((node) => node.text ?? "").join(""),
      found?.marks?.[0]?.attrs?.href,
    ];
  };

  it.each([
    ["see https://a.b/foo_bar_baz.", "https://a.b/foo_bar_baz"],
    ["www.a.b/c*d*e now", "http://www.a.b/c*d*e"],
    ["HTTPS://a.b/c~d`e[1]$f$g++h++\\i", "HTTPS://a.b/c~d`e[1]$f$g++h++\\i"],
    ["(https://a.b/*)", "https://a.b/"],
    ["Mail:first_last@a.bc!", "mailto:first_last@a.bc"],
    ["<td>https://a.b/c</td>", "https://a.b/c"],
    ["www.!www.a.b/c_d", "http://www.a.b/c_d"],
  ])("is saved with the same text and its link: %s", (text, href) => {
    const document = reopened(doc(plain(text)));
    expect(linkOf(document)).toEqual([text, href]);
    expect(reopened(document)).toEqual(document);
  });

  it("does not take in what stands right behind it", () => {
    const address = "https://a.b/c";
    for (const node of [
      link("here", "a.md"),
      {
        type: "crossref",
        attrs: { targetId: ID, targetType: "table", label: "b" },
      },
      { type: "inlineMath", attrs: { source: "x" } },
      { ...plain("d"), marks: [{ type: "bold" }] },
      { ...plain("d"), marks: [{ type: "code" }] },
    ])
      expect(reopened(doc(plain(`in ${address}`), node))).toEqual(
        doc(plain("in "), link(address, address), node),
      );
  });

  it("keeps a plus sign at its end when it is underlined", () => {
    const underlined = {
      ...plain("https://a.b/c+"),
      marks: [{ type: "underline" }],
    };
    expect(linkOf(reopened(doc(underlined)))[0]).toBe("https://a.b/c+");
  });

  it("stays as it is when nothing in it needs a sign", () => {
    for (const text of ["https://a.b/c?d=e&f=g#h", "www.a.b", "a.b+c@d.ef"])
      expect(serializeDocumentBody(doc(plain(text)))).toBe(`${text}\n`);
  });

  it("keeps its text in code, in a link and in a tag", () => {
    for (const node of [
      { ...plain("https://a.b/c_d"), marks: [{ type: "code" }] },
      link("https://a.b/c_d", "https://a.b/c_d"),
      plain('<a href="https://a.b/c_d">e</a>'),
    ])
      expect(reopened(doc(node))).toEqual(doc(node));
  });

  it("is found in linear time", () => {
    const start = performance.now();
    for (const part of [
      "www.!_",
      "a@",
      "https://",
      "a_b@c",
      "<a b='https://a.b_",
    ])
      serializeDocumentBody(doc(plain(part.repeat(200_000 / part.length))));
    expect(performance.now() - start).toBeLessThan(3_000);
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
