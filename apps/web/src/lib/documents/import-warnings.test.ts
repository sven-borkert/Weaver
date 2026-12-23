import { describe, expect, it } from "vitest";

import { importWarningLines } from "./import-warnings";

describe("importWarningLines", () => {
  it("names the files each warning is about", () => {
    expect(
      importWarningLines([
        { name: "a.md", warnings: ["Footnotes are shown as text."] },
        { name: "b.md" },
        {
          name: "c.md",
          warnings: ["The icon is missing.", "Footnotes are shown as text."],
        },
      ]),
    ).toEqual([
      "Footnotes are shown as text: a.md, c.md",
      "The icon is missing: c.md",
    ]);
  });

  it("counts the files beyond the first three", () => {
    const files = Array.from({ length: 5 }, (_, index) => ({
      name: `${index}.md`,
      warnings: ["Footnotes are shown as text."],
    }));
    expect(importWarningLines(files)).toEqual([
      "Footnotes are shown as text: 0.md, 1.md, 2.md and 2 more",
    ]);
  });

  it("is empty without warnings", () => {
    expect(importWarningLines([{ name: "a.md", warnings: [] }])).toEqual([]);
  });
});
