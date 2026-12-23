import { getSchema, type JSONContent } from "@tiptap/core";
import { describe, expect, it } from "vitest";
import { documentExtensions } from "./extensions";
import { imageLink } from "./imageLink";
import {
  parseDocumentBody,
  serializeDocumentBody,
  validateDocumentContent,
} from "./markdown";

const badge = "https://ci.example.com/badge.svg";
const target = "https://ci.example.com/run";
const picture = (attrs: Record<string, unknown>): JSONContent => ({
  type: "image",
  attrs: { src: badge, title: null, alt: "Build", ...attrs },
});

const blocks = (markdown: string) => parseDocumentBody(markdown).content;

describe("a picture inside a link", () => {
  it.each([
    `[![Build](${badge})](${target})\n`,
    `[![Build](${badge} "State")](${target})\n`,
    `[![The \`main\` build](${badge} "Build [main] \`x\`")](${target})\n`,
    `[<img src="${badge}" alt="Build" width="120">](${target})\n`,
    `> [![Build](${badge})](${target})\n`,
    `- Item\n  [![Build](${badge})](${target})\n`,
    `[![Build](${badge})](<docs/my page.md>)\n`,
    `[![Build](${badge})](#section)\n`,
  ])("keeps the link: %j", (markdown) => {
    const parsed = parseDocumentBody(markdown);
    expect(() => validateDocumentContent(parsed)).not.toThrow();
    const saved = serializeDocumentBody(parsed);
    expect(saved).toBe(markdown);
    expect(parseDocumentBody(saved)).toEqual(parsed);
  });

  it.each(["[", "]", "a ] b", "[[a]]", "`", "a `b", "`a]`", "``a`", "[a](b"])(
    "keeps the link beside a description, title or address with %j",
    (value) => {
      for (const attrs of [{ alt: value }, { title: value }, { src: value }])
        for (const width of [{}, { width: 200 }]) {
          const content = [picture({ href: target, ...attrs, ...width })];
          const saved = serializeDocumentBody({ type: "doc", content });
          expect(blocks(saved)).toEqual(content);
        }
    },
  );

  it("keeps a separate link for each badge of a row", () => {
    expect(
      blocks(
        `[![Build](${badge})](${target}) [![npm](n.svg)](https://npm.example.com)\n`,
      ),
    ).toEqual([
      picture({ href: target }),
      picture({ src: "n.svg", alt: "npm", href: "https://npm.example.com" }),
    ]);
  });

  it("keeps the link on the text and on the picture", () => {
    const marks = [{ type: "link", attrs: { href: target, title: null } }];
    expect(blocks(`[State ![Build](${badge})](${target})\n`)).toEqual([
      { type: "paragraph", content: [{ type: "text", text: "State", marks }] },
      picture({ href: target }),
    ]);
  });

  it("reads reference links", () => {
    expect(
      blocks(`[![Build][badge]][ci]\n\n[badge]: ${badge}\n[ci]: ${target}\n`),
    ).toEqual([picture({ href: target })]);
  });

  it("keeps the link in a table cell", () => {
    const markdown = `\n| a ${" ".repeat(70)}|\n| --- |\n| [![Build](${badge})](${target}) |\n| [<img src="a.png" alt="" width="200">](${target}) |\n`;
    const parsed = parseDocumentBody(markdown);
    const cells = parsed.content![0]!.content!.map(
      (row) => row.content![0]!.content,
    );
    expect(cells.slice(1)).toEqual([
      [picture({ href: target })],
      [picture({ src: "a.png", alt: "", width: 200, href: target })],
    ]);
    expect(parseDocumentBody(serializeDocumentBody(parsed))).toEqual(parsed);
  });

  it("shows the link's title when the picture has none", () => {
    expect(blocks(`[![Build](${badge})](${target} "Runs")\n`)).toEqual([
      picture({ href: target, title: "Runs" }),
    ]);
    expect(blocks(`[![Build](${badge} "Own")](${target} "Runs")\n`)).toEqual([
      picture({ href: target, title: "Own" }),
    ]);
  });

  it("leaves a picture without a link as it was", () => {
    expect(blocks(`![Build](${badge})\n`)).toEqual([picture({})]);
    expect(blocks(`[![Build](${badge})]()\n`)).toEqual([picture({})]);
  });

  it("refuses a link that is not text", () => {
    expect(() =>
      validateDocumentContent({
        type: "doc",
        content: [picture({ href: { evil: true } })],
      }),
    ).toThrow("invalid image attributes");
  });
});

describe("imageLink", () => {
  it.each([target, "docs/page.md", "/projects", "#top", "mailto:a@b.example"])(
    "allows %s",
    (href) => expect(imageLink(href)).toBe(href),
  );

  it.each([
    "javascript:alert(1)",
    " java\tscript:alert(1)",
    "data:text/html,x",
    "",
    null,
    7,
  ])("refuses %j", (href) => expect(imageLink(href)).toBeNull());
});

describe("a linked picture as HTML", () => {
  const output = (attrs: Record<string, unknown>) => {
    const { image } = getSchema(documentExtensions()).nodes;
    return image!.spec.toDOM!(image!.create(picture(attrs).attrs));
  };

  it("stands inside a safe link", () => {
    expect(output({ href: target })).toEqual([
      "a",
      { href: target, target: "_blank", rel: "noopener noreferrer" },
      ["img", expect.objectContaining({ src: badge, alt: "Build" })],
    ]);
  });

  it("has no link for a refused address", () => {
    const plain = output({});
    expect(plain).toEqual([
      "img",
      expect.objectContaining({ src: badge, alt: "Build" }),
    ]);
    expect(JSON.stringify(plain)).not.toContain("href");
    expect(output({ href: "javascript:alert(1)" })).toEqual(plain);
  });
});
