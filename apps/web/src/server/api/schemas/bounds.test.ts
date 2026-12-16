import { describe, expect, it } from "vitest";
import { MAX_FOLDER_DEPTH } from "@weaver/core/documents/paths";
import { appearanceTarget } from "./appearance";
import { externalConnectionListInput, externalToolsInput } from "./externalMcp";
import { createTaskInput, listTaskRunsInput } from "./scheduledTask";

describe("API input bounds", () => {
  it("rejects overlong appearance paths before validating their segments", () => {
    const folder = {
      kind: "folder",
      scope: "documents",
      projectId: "00000000-0000-4000-8000-000000000001",
    };
    const parse = (path: unknown[]) =>
      appearanceTarget.safeParse({ ...folder, path });
    expect(parse(Array<string>(MAX_FOLDER_DEPTH).fill("a")).success).toBe(true);
    expect(parse([".."]).success).toBe(false);
    expect(parse(Array<null>(1_000).fill(null)).error?.issues).toMatchObject([
      { code: "too_big", maximum: MAX_FOLDER_DEPTH, path: ["path"] },
    ]);
  });

  it.each([
    externalConnectionListInput.shape.cursor,
    externalToolsInput.shape.cursor,
    listTaskRunsInput.shape.cursor,
  ])("rejects oversized cursors", (schema) => {
    expect(schema.safeParse("a".repeat(2048)).success).toBe(true);
    expect(schema.safeParse("a".repeat(2049)).success).toBe(false);
  });

  it("validates scheduled output paths with the canonical segment rules", () => {
    const schema = createTaskInput.shape.outputFolderPath;
    expect(schema.safeParse([]).success).toBe(true);
    expect(schema.safeParse(["reports", "weekly-updates"]).success).toBe(true);
    for (const path of [[".."], ["a/b"], ["bad name"], ["."]])
      expect(schema.safeParse(path).success).toBe(false);
  });
});
