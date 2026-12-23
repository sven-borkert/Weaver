import { describe, expect, it } from "vitest";

import type { ArchivePlan } from "./archive";
import { portableArchivePlan } from "./archiveNames";

const plan = (paths: string[], directories: string[] = []): ArchivePlan => ({
  files: paths.map((path) => ({ path, sha: path, size: 1 })),
  directories,
  totalBytes: paths.length,
});

const renamed = (paths: string[], directories: string[] = []) => {
  const result = portableArchivePlan(plan(paths, directories), () =>
    Promise.resolve(null),
  );
  return [result.files.map((file) => file.path), result.directories];
};

describe("portableArchivePlan", () => {
  it("leaves portable names alone", () => {
    expect(renamed(["a/plan.md", "a/plan.assets/x.png"], ["b"])).toEqual([
      ["a/plan.md", "a/plan.assets/x.png"],
      ["b"],
    ]);
  });

  it("replaces refused characters in file and folder names", () => {
    expect(
      renamed(["a: b/c\\d.md", "a: b/e\tf.py"], ["g:h", "i\u007fj"]),
    ).toEqual([
      ["a- b/c-d.md", "a- b/e-f.py"],
      ["g-h", "i-j"],
    ]);
  });

  it("numbers names that would collide, also by letter case alone", () => {
    expect(
      renamed([
        "a-b.md",
        "a:b.md",
        "A-B.md",
        "Dir/x.md",
        "dir/x.md",
        "i.assets/p:q.png",
        "i.assets/p-q.png",
      ]),
    ).toEqual([
      [
        "a-b-2.md",
        "a-b-3.md",
        "A-B.md",
        "Dir/x.md",
        "dir-2/x.md",
        "i.assets/p-q-2.png",
        "i.assets/p-q.png",
      ],
      [],
    ]);
  });

  it("keeps a document and its assets folder under one name", () => {
    expect(
      renamed(["a-b.md", "a:b.md", "a:b.assets/x.png", "a-b-2.assets/y.png"]),
    ).toEqual([
      ["a-b.md", "a-b-3.md", "a-b-3.assets/x.png", "a-b-2.assets/y.png"],
      [],
    ]);
  });

  it("rewrites the links to renamed images and nothing else", async () => {
    const source = [
      "![one](a:%20b.assets/p:q.png)",
      "![two](<./a: b.assets/p:q.png>)",
      '![three](a%3A%20b.assets/p%3Aq.png "title")',
      '<img src="a: b.assets/p:q.png" width="40">',
      "[four]: a:%20b.assets/p:q.png",
      "[site](https://example.org/a:b) and ![gone](a:%20b.assets/no.png)",
    ].join("\n");
    const result = portableArchivePlan(
      plan(["a: b.md", "a: b.assets/p:q.png"]),
      () => Promise.resolve(Buffer.from(source)),
    );

    expect((await result.files[0]!.load!())!.toString()).toBe(
      [
        "![one](a-%20b.assets/p-q.png)",
        "![two](a-%20b.assets/p-q.png)",
        '![three](a-%20b.assets/p-q.png "title")',
        '<img src="a-%20b.assets/p-q.png" width="40">',
        "[four]: a-%20b.assets/p-q.png",
        "[site](https://example.org/a:b) and ![gone](a:%20b.assets/no.png)",
      ].join("\n"),
    );
  });

  it("writes links that end neither at a # nor at a ? of a name", async () => {
    const result = portableArchivePlan(
      plan(["Is 5: #1?.md", "Is 5: #1?.assets/100%.png"]),
      () =>
        Promise.resolve(
          Buffer.from("![a](Is%205%3A%20%231%3F.assets/100%25.png)"),
        ),
    );

    expect(result.files.map((file) => file.path)).toEqual([
      "Is 5- #1?.md",
      "Is 5- #1?.assets/100%.png",
    ]);
    expect((await result.files[0]!.load!())!.toString()).toBe(
      "![a](Is%205-%20%231%3F.assets/100%25.png)",
    );
  });

  it("numbers ten thousand colliding names in linear time", () => {
    const refused = [
      ":",
      "\\",
      ..."\u0001\u0002\u0003\u0004\u0005\u0006\u0007\u0008",
    ];
    const names = Array.from({ length: 10_000 }, (_, index) =>
      [...String(index).padStart(4, "0")]
        .map((digit) => refused[Number(digit)])
        .join(""),
    );
    const started = performance.now();
    const [files] = renamed(names.map((name) => `${name}.md`));
    expect(performance.now() - started).toBeLessThan(2_000);
    expect(new Set(files).size).toBe(10_000);
    expect(files).toContain("-----10000.md");
  });

  it("reads a line of unfinished image tags in linear time", async () => {
    const source = "<img ".repeat(100_000);
    const result = portableArchivePlan(
      plan(["a:b.md", "a:b.assets/p:q.png"]),
      () => Promise.resolve(Buffer.from(source)),
    );
    const started = performance.now();
    expect((await result.files[0]!.load!())!.toString()).toBe(source);
    expect(performance.now() - started).toBeLessThan(2_000);
  });
});
