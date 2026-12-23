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
});
