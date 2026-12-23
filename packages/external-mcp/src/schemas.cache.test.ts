import type Ajv from "ajv";
import { beforeEach, expect, it, vi } from "vitest";

const compiled = vi.hoisted(() => ({ count: 0 }));
vi.mock("ajv", async (importOriginal) => {
  const actual: { default: typeof Ajv } = await importOriginal();
  class CountingAjv extends actual.default {
    override compile(...args: Parameters<Ajv["compile"]>): never {
      compiled.count += 1;
      return super.compile(...args) as never;
    }
  }
  return { ...actual, default: CountingAjv };
});
const schemas = await import("./schemas");
const { checkToolDefinitions, listToolDefinitions } = schemas;
const validateArguments: typeof schemas.validateArguments =
  schemas.validateArguments;

const tools = (count: number, prefix: string) =>
  Array.from({ length: count }, (_, i) => ({
    name: `${prefix}_${i}`,
    inputSchema: {
      type: "object",
      properties: { [`${prefix}_${i}`]: { type: "string" } },
    },
  }));
beforeEach(() => {
  compiled.count = 0;
});

it("compiles nothing to list tools and only the called one to run it", () => {
  const listed = listToolDefinitions(tools(400, "listed"));
  expect(compiled.count).toBe(0);
  for (let i = 0; i < 3; i++) validateArguments(listed[7]!, {});
  expect(compiled.count).toBe(1);
});
it("keeps validators in use while other tool lists are checked", async () => {
  const [used] = listToolDefinitions(tools(1, "used"));
  validateArguments(used!, {});
  await checkToolDefinitions(tools(500, "checked"));
  compiled.count = 0;
  validateArguments(used!, {});
  expect(compiled.count).toBe(0);
});
it("drops the validators that were not used for longest", () => {
  const listed = listToolDefinitions(tools(500, "many"));
  for (const tool of listed) validateArguments(tool, {});
  compiled.count = 0;
  validateArguments(listed[499]!, {});
  expect(compiled.count).toBe(0);
  validateArguments(listed[0]!, {});
  expect(compiled.count).toBe(1);
});
it("keeps only a few validators with large patterns", () => {
  const listed = listToolDefinitions(
    Array.from({ length: 20 }, (_, i) => ({
      name: `large_${i}`,
      inputSchema: {
        type: "object",
        properties: {
          [`large_${i}`]: { type: "string", pattern: "a.{1000}".repeat(90) },
        },
      },
    })),
  );
  for (const tool of listed) validateArguments(tool, {});
  compiled.count = 0;
  validateArguments(listed[19]!, {});
  expect(compiled.count).toBe(0);
  validateArguments(listed[0]!, {});
  expect(compiled.count).toBe(1);
});
