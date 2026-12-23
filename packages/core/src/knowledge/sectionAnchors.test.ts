import { describe, expect, it } from "vitest";

import {
  MAX_DOCUMENT_SECTION_ANCHOR_CHARACTERS,
  createDocumentSectionAnchorAllocator,
  projectDocumentSectionAnchors,
} from "./sectionAnchors";

describe("createDocumentSectionAnchorAllocator", () => {
  it("normalizes nested Unicode headings and allocates collisions", () => {
    const anchors = createDocumentSectionAnchorAllocator();
    expect(anchors.allocate(["Résumé & Setup", "Überblick"])).toBe(
      "section-résumé-setup--überblick",
    );
    expect(anchors.allocate(["Résumé & Setup", "Überblick"])).toBe(
      "section-résumé-setup--überblick-2",
    );
  });

  it("normalizes NFKC compatibility forms", () => {
    const compatibilityForm = createDocumentSectionAnchorAllocator();
    const normalizedForm = createDocumentSectionAnchorAllocator();

    expect(compatibilityForm.allocate(["ＡＢＣ"])).toBe(
      normalizedForm.allocate(["ABC"]),
    );
  });

  it("uses a safe fallback and keeps suffixes inside the final bound", () => {
    const anchors = createDocumentSectionAnchorAllocator();
    expect(anchors.allocate(["!!!"])).toBe("section");
    expect(anchors.allocate(["x".repeat(400)])).toBe(
      `section-${"x".repeat(48)}`,
    );
    const longPath = Array.from({ length: 4 }, () => "x".repeat(400));
    const first = anchors.allocate(longPath);
    const second = anchors.allocate(longPath);
    expect(Array.from(first)).toHaveLength(
      MAX_DOCUMENT_SECTION_ANCHOR_CHARACTERS,
    );
    expect(Array.from(second).length).toBeLessThanOrEqual(
      MAX_DOCUMENT_SECTION_ANCHOR_CHARACTERS,
    );
    expect(second.endsWith("-2")).toBe(true);
  });

  it("numbers repeated headings around literal ones", () => {
    const anchors = createDocumentSectionAnchorAllocator();
    const allocated = ["a", "a 3", "a", "a", "a 2", "a", "a 2", "a 11"].map(
      (heading) => anchors.allocate([heading]),
    );
    expect(allocated).toEqual([
      "section-a",
      "section-a-3",
      "section-a-2",
      "section-a-4",
      "section-a-2-2",
      "section-a-5",
      "section-a-2-3",
      "section-a-11",
    ]);
    const more = Array.from({ length: 7 }, () => anchors.allocate(["a"]));
    expect(more.map((anchor) => anchor.slice("section-a-".length))).toEqual([
      "6",
      "7",
      "8",
      "9",
      "10",
      "12",
      "13",
    ]);
  });

  it("numbers headings that a long path cuts to one text", () => {
    const anchors = createDocumentSectionAnchorAllocator();
    const path = (end: string) => [
      ...Array.from({ length: 3 }, () => "x".repeat(48)),
      `${"y".repeat(20)}${end}`,
    ];
    for (const end of ["aa", "ab", "ac"]) anchors.allocate(path(end));
    const repeated = ["aa", "ab", "ac", "aa"].map((end) =>
      anchors.allocate(path(end)),
    );
    const stem = `section-${Array.from({ length: 3 }, () => "x".repeat(48)).join("--")}--${"y".repeat(20)}`;
    expect(Array.from(`${stem}aa`)).toHaveLength(
      MAX_DOCUMENT_SECTION_ANCHOR_CHARACTERS,
    );
    expect(repeated).toEqual([2, 3, 4, 5].map((n) => `${stem}-${n}`));
  });
});

describe("projectDocumentSectionAnchors", () => {
  it("projects canonical rich headings in order and ignores fenced headings", () => {
    expect(
      projectDocumentSectionAnchors(
        [
          "## [Deploy](https://example.com)",
          "",
          "```md",
          "## Ignored",
          "```",
          "",
          "## ***Deploy***",
          "## [Runbook](weaver://document/11111111-1111-1111-1111-111111111111)",
          "## Empty",
          "## Empty",
        ].join("\n"),
      ),
    ).toEqual([
      {
        lineIndex: 0,
        level: 2,
        heading: "[Deploy](https://example.com)",
        anchor: "section-deploy-https-example-com",
      },
      {
        lineIndex: 6,
        level: 2,
        heading: "***Deploy***",
        anchor: "section-deploy",
      },
      {
        lineIndex: 7,
        level: 2,
        heading:
          "[Runbook](weaver://document/11111111-1111-1111-1111-111111111111)",
        anchor: "section-runbook-weaver-document-11111111-1111-1111-1111",
      },
      {
        lineIndex: 8,
        level: 2,
        heading: "Empty",
        anchor: "section-empty",
      },
      {
        lineIndex: 9,
        level: 2,
        heading: "Empty",
        anchor: "section-empty-2",
      },
    ]);
  });

  it.each([
    ["# a", "a"],
    ["#\ta\t#\t", "a"],
    ["###   Spaced   out   ", "Spaced out"],
    ["# a ##  ", "a"],
    ["# a##", "a##"],
    ["# a # #", "a #"],
    ["# #", "#"],
    ["# ##  ", "##"],
    ["# # ##", "#"],
    ["#  ", ""],
    ["# ", undefined],
    ["#", undefined],
    ["#a", undefined],
    [" # a", undefined],
    ["####### a", undefined],
    ["# a\u2028b", undefined],
    ["# a\u2029", undefined],
  ])("reads %j", (line, heading) => {
    expect(
      projectDocumentSectionAnchors(line).map((entry) => entry.heading),
    ).toEqual(heading === undefined ? [] : [heading]);
  });

  it("cuts a long heading between characters", () => {
    const [entry] = projectDocumentSectionAnchors(`# ${"x".repeat(199)}😀 end`);
    expect(entry?.heading).toBe("x".repeat(199));
    const [whole] = projectDocumentSectionAnchors(`# ${"x".repeat(198)}😀 end`);
    expect(whole?.heading).toBe(`${"x".repeat(198)}😀`);
  });
});

describe("documents built to take long", () => {
  const deep = `# ${"x".repeat(48)}\n## ${"x".repeat(48)}\n### ${"x".repeat(48)}\n`;
  const cutToOneText = Array.from({ length: 8_000 }, (_, index) => {
    const end = index.toString(36).padStart(3, "0");
    return `#### ${"y".repeat(20)}${end}\n`.repeat(2);
  }).join("");

  it.each([
    ["identical headings", "# a\n".repeat(50_000)],
    ["headings that a long path cuts to one text", deep + cutToOneText],
    ["spaces in a heading", `# a${" ".repeat(200_000)}b`],
    ["spaces before a line separator", `# a${" ".repeat(200_000)}\u2028`],
    ["spaces and hashes", `# a${" #".repeat(100_000)}b`],
    ["hashes", `# a ${"#".repeat(200_000)}b`],
  ])("%s", (_name, markdown) => {
    const started = performance.now();
    const headings = projectDocumentSectionAnchors(markdown);
    expect(performance.now() - started).toBeLessThan(1_500);
    expect(new Set(headings.map(({ anchor }) => anchor)).size).toBe(
      headings.length,
    );
  });
});
