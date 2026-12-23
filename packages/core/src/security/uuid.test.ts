import { describe, expect, it } from "vitest";
import { z } from "zod";

import { projectFilesDir } from "../ingestion/paths";
import { parseUuid, zUuid } from "./uuid";

const LOWER = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";

describe("IDs from clients", () => {
  it("lowercases an ID in an input schema", () => {
    expect(zUuid().parse(LOWER.toUpperCase())).toBe(LOWER);
    expect(zUuid().safeParse("not-an-id").success).toBe(false);
  });

  it("describes the same JSON schema as a plain UUID, which AI clients see", () => {
    expect(z.toJSONSchema(z.object({ id: zUuid() }), { io: "input" })).toEqual(
      z.toJSONSchema(z.object({ id: z.uuid() }), { io: "input" }),
    );
  });

  it("lowercases an ID from a URL and refuses anything else", () => {
    expect(parseUuid(LOWER.toUpperCase())).toBe(LOWER);
    for (const value of ["", null, undefined, "not-an-id", `${LOWER}/..`])
      expect(parseUuid(value)).toBeNull();
  });

  it("keeps one upload folder for both spellings of a project ID", () => {
    expect(projectFilesDir("/data", LOWER.toUpperCase())).toBe(
      projectFilesDir("/data", LOWER),
    );
  });
});
