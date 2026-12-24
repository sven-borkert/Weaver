import { expect, it, vi } from "vitest";
import {
  checkToolDefinitions,
  listToolDefinitions,
  storedToolDefinition,
  validateArguments,
  validateOutput,
} from "./schemas";
const tool = (inputSchema: unknown) => ({ name: "test", inputSchema });
it("preserves definitions and enforces local references without coercion", async () => {
  const schema = {
    type: "object",
    $defs: { number: { type: "integer", minimum: 0 } },
    properties: { count: { $ref: "#/$defs/number" } },
    required: ["count"],
    additionalProperties: false,
  };
  const [definition] = await checkToolDefinitions([tool(schema)]);
  expect(definition?.inputSchema).toEqual(schema);
  expect(() => validateArguments(definition!, { count: 1 })).not.toThrow();
  expect(() => validateArguments(definition!, { count: "1" })).toThrow(
    "INVALID_ARGUMENTS",
  );
});
it.each([true, { type: "array" }, { type: "object", properties: "bad" }])(
  "rejects malformed root schemas atomically",
  async (schema) => {
    await expect(
      checkToolDefinitions([
        tool({ type: "object" }),
        { name: "other", inputSchema: schema },
      ]),
    ).rejects.toThrow("INVALID_CATALOG");
  },
);
it("keeps unsupported schemas discoverable but never executable", async () => {
  for (const schema of [
    {
      type: "object",
      properties: { x: { $ref: "https://other.test/schema" } },
    },
    { type: "object", unknownAssertion: true },
  ]) {
    const [definition] = await checkToolDefinitions([tool(schema)]);
    expect(definition?.supportStatus).toEqual({
      available: false,
      reason: "UNSUPPORTED_SCHEMA",
    });
    expect(() => validateArguments(definition!, {})).toThrow(
      "UNSUPPORTED_SCHEMA",
    );
  }
});
it("rejects duplicate names, oversized definitions and excessive depth", async () => {
  await expect(
    checkToolDefinitions([tool({ type: "object" }), tool({ type: "object" })]),
  ).rejects.toThrow("INVALID_CATALOG");
  await expect(
    checkToolDefinitions([
      { ...tool({ type: "object" }), description: "x".repeat(65536) },
    ]),
  ).rejects.toThrow("INVALID_CATALOG");
  let schema: object = { type: "string" };
  for (let i = 0; i < 40; i++)
    schema = { type: "object", properties: { nested: schema } };
  await expect(checkToolDefinitions([tool(schema)])).rejects.toThrow(
    "INVALID_CATALOG",
  );
});
it("rejects non-JSON and oversized arguments before dispatch", async () => {
  const [definition] = await checkToolDefinitions([tool({ type: "object" })]);
  expect(() => validateArguments(definition!, { x: Infinity })).toThrow(
    "INVALID_ARGUMENTS",
  );
  expect(() =>
    validateArguments(definition!, { x: "x".repeat(16384) }),
  ).toThrow("INVALID_ARGUMENTS");
});
it("validates supported date-time and date formats", async () => {
  const [definition] = await checkToolDefinitions([
    tool({
      type: "object",
      properties: {
        start: { type: "string", format: "date-time" },
        day: { type: "string", format: "date" },
      },
      required: ["start", "day"],
    }),
  ]);
  expect(definition?.supportStatus.available).toBe(true);
  expect(() =>
    validateArguments(definition!, {
      start: "2026-09-09T00:00:00Z",
      day: "2026-09-09",
    }),
  ).not.toThrow();
  expect(() =>
    validateArguments(definition!, { start: "tomorrow", day: "2026-09-09" }),
  ).toThrow("INVALID_ARGUMENTS");
});
it("validates supported uuid, email and uri formats", async () => {
  const [definition] = await checkToolDefinitions([
    tool({
      type: "object",
      properties: {
        id: { type: "string", format: "uuid" },
        contact: { type: "string", format: "email" },
        page: { type: "string", format: "uri" },
      },
      required: ["id", "contact", "page"],
    }),
  ]);
  expect(definition?.supportStatus.available).toBe(true);
  expect(() =>
    validateArguments(definition!, {
      id: "123e4567-e89b-12d3-a456-426614174000",
      contact: "user@example.com",
      page: "https://example.com/path",
    }),
  ).not.toThrow();
  expect(() =>
    validateArguments(definition!, {
      id: "not-a-uuid",
      contact: "user@example.com",
      page: "https://example.com/path",
    }),
  ).toThrow("INVALID_ARGUMENTS");
});
it("marks tools with an unregistered format as unsupported", async () => {
  const [definition] = await checkToolDefinitions([
    tool({
      type: "object",
      properties: { host: { type: "string", format: "hostname" } },
    }),
  ]);
  expect(definition?.supportStatus).toEqual({
    available: false,
    reason: "UNSUPPORTED_SCHEMA",
  });
});
it("does not mistake const data for schema keywords", async () => {
  const [definition] = await checkToolDefinitions([
    tool({
      type: "object",
      properties: {
        literal: { const: { pattern: "data", $ref: "also data" } },
      },
    }),
  ]);
  expect(definition?.supportStatus.available).toBe(true);
});
it("rejects malformed schemas even with an unsupported dialect", async () => {
  await expect(
    checkToolDefinitions([
      tool({
        type: "object",
        $schema: "https://unknown.test/dialect",
        properties: "invalid",
      }),
    ]),
  ).rejects.toThrow("INVALID_CATALOG");
});

it("validates catastrophic-backtracking patterns in linear time", async () => {
  const [definition] = await checkToolDefinitions([
    tool({
      type: "object",
      properties: { trigger: { type: "boolean" }, value: { type: "string" } },
      dependencies: {
        trigger: {
          properties: { value: { type: "string", pattern: "^(a+)+$" } },
        },
      },
    }),
  ]);
  expect(definition?.supportStatus).toEqual({ available: true });
  const started = Date.now();
  expect(() =>
    validateArguments(definition!, {
      trigger: true,
      value: "a".repeat(5000) + "!",
    }),
  ).toThrow("INVALID_ARGUMENTS");
  expect(Date.now() - started).toBeLessThan(1000);
  expect(() =>
    validateArguments(definition!, { trigger: true, value: "aaa" }),
  ).not.toThrow();
});
it("validates patterns and patternProperties", async () => {
  const [definition] = await checkToolDefinitions([
    tool({
      type: "object",
      properties: { id: { type: "string", pattern: "^APP-\\d{3,}$" } },
      patternProperties: { "^x-": { type: "integer" } },
    }),
  ]);
  expect(definition?.supportStatus).toEqual({ available: true });
  expect(() =>
    validateArguments(definition!, { id: "APP-123", "x-n": 1 }),
  ).not.toThrow();
  expect(() => validateArguments(definition!, { id: "APP-12" })).toThrow(
    "INVALID_ARGUMENTS",
  );
  expect(() => validateArguments(definition!, { "x-n": "1" })).toThrow(
    "INVALID_ARGUMENTS",
  );
});
it("keeps patterns that need backtracking features unavailable", async () => {
  expect(
    (
      await checkToolDefinitions([
        tool({
          type: "object",
          properties: { x: { type: "string", pattern: "^(a)\\1$" } },
        }),
      ])
    )[0]?.supportStatus,
  ).toEqual({ available: false, reason: "UNSUPPORTED_SCHEMA" });
});
it("accepts union types", async () => {
  const [definition] = await checkToolDefinitions([
    tool({
      type: "object",
      properties: { cell: { type: ["string", "number", "null"] } },
    }),
  ]);
  expect(definition?.supportStatus).toEqual({ available: true });
  expect(() => validateArguments(definition!, { cell: 1 })).not.toThrow();
  expect(() => validateArguments(definition!, { cell: true })).toThrow(
    "INVALID_ARGUMENTS",
  );
});
it("preserves and validates draft-07 property-name dependencies", async () => {
  const [definition] = await checkToolDefinitions([
    tool({
      type: "object",
      properties: { trigger: { type: "boolean" }, value: { type: "string" } },
      dependencies: { trigger: ["value"] },
    }),
  ]);
  expect(definition?.supportStatus.available).toBe(true);
  expect(() => validateArguments(definition!, { trigger: true })).toThrow(
    "INVALID_ARGUMENTS",
  );
  expect(() =>
    validateArguments(definition!, { trigger: true, value: "present" }),
  ).not.toThrow();
});

it("bounds discovered descriptions and removes control characters", async () => {
  const [definition] = await checkToolDefinitions([
    {
      name: "safe",
      description: "\u0000\u001b" + "x".repeat(5000),
      inputSchema: { type: "object" },
    },
  ]);
  expect(definition?.description?.length).toBeLessThanOrEqual(2000);
  expect(definition?.description).not.toMatch(/[\u0000-\u001f\u007f-\u009f]/);
});

// Support status only: never validate against a schema that is expected to be rejected.
const unavailable = { available: false, reason: "UNSUPPORTED_SCHEMA" };
const status = async (schema: unknown) =>
  (await checkToolDefinitions([tool(schema)]))[0]?.supportStatus;
it("rejects reference chains whose expansion doubles per level", async () => {
  const $defs: Record<string, unknown> = { d20: { type: "string" } };
  for (let i = 0; i < 20; i++)
    $defs[`d${i}`] = {
      allOf: [{ $ref: `#/$defs/d${i + 1}` }, { $ref: `#/$defs/d${i + 1}` }],
    };
  expect(
    await status({
      type: "object",
      properties: { x: { $ref: "#/$defs/d0" } },
      $defs,
    }),
  ).toEqual(unavailable);
});
it("rejects cycles that never descend into the instance", async () => {
  expect(
    await status({
      type: "object",
      properties: { x: { $ref: "#/$defs/a" } },
      $defs: {
        a: { anyOf: [{ $ref: "#/$defs/b" }, { type: "null" }] },
        b: { allOf: [{ $ref: "#/$defs/a" }] },
      },
    }),
  ).toEqual(unavailable);
  expect(
    await status({ type: "object", dependencies: { x: { $ref: "#" } } }),
  ).toEqual(unavailable);
});
it("resolves JSON-pointer references anywhere in the root schema", async () => {
  const [definition] = await checkToolDefinitions([
    tool({
      type: "object",
      properties: {
        a: { type: "string", maxLength: 3 },
        b: { $ref: "#/properties/a" },
        c: { anyOf: [{ type: "integer" }, { type: "null" }] },
        d: { $ref: "#/properties/c/anyOf/0" },
      },
    }),
  ]);
  expect(definition?.supportStatus).toEqual({ available: true });
  expect(() =>
    validateArguments(definition!, { b: "abc", d: 1 }),
  ).not.toThrow();
  expect(() => validateArguments(definition!, { b: "abcd" })).toThrow(
    "INVALID_ARGUMENTS",
  );
  expect(() => validateArguments(definition!, { d: "1" })).toThrow(
    "INVALID_ARGUMENTS",
  );
});
it("rejects missing and self-referencing pointer targets", async () => {
  expect(
    await status({
      type: "object",
      properties: { b: { $ref: "#/properties/a" } },
    }),
  ).toEqual(unavailable);
  expect(
    await status({
      type: "object",
      properties: { a: { $ref: "#/properties/a" } },
    }),
  ).toEqual(unavailable);
  expect(
    await status({
      type: "object",
      properties: { a: { $ref: "#/properties/__proto__" } },
    }),
  ).toEqual(unavailable);
});
it("keeps reused nullable definitions available", async () => {
  const nullable = { anyOf: [{ $ref: "#/$defs/T" }, { type: "null" }] };
  const [definition] = await checkToolDefinitions([
    tool({
      type: "object",
      properties: { first: nullable, second: nullable, third: nullable },
      $defs: {
        T: {
          type: "object",
          properties: { id: { type: "integer" } },
          required: ["id"],
        },
      },
    }),
  ]);
  expect(definition?.supportStatus).toEqual({ available: true });
  expect(() =>
    validateArguments(definition!, { first: { id: 1 }, second: null }),
  ).not.toThrow();
  expect(() => validateArguments(definition!, { first: {} })).toThrow(
    "INVALID_ARGUMENTS",
  );
  expect(() =>
    validateArguments(definition!, { first: { id: 2 } }),
  ).not.toThrow();
});
it("keeps single-recursion trees available", async () => {
  const [definition] = await checkToolDefinitions([
    tool({
      type: "object",
      properties: { root: { $ref: "#/$defs/node" } },
      $defs: {
        node: {
          type: "object",
          properties: {
            name: { type: "string" },
            children: { type: "array", items: { $ref: "#/$defs/node" } },
          },
          required: ["name"],
        },
      },
    }),
  ]);
  expect(definition?.supportStatus).toEqual({ available: true });
  expect(() =>
    validateArguments(definition!, {
      root: { name: "a", children: [{ name: "b", children: [{}] }] },
    }),
  ).toThrow("INVALID_ARGUMENTS");
});
it("supports required properties that a referenced definition describes", async () => {
  const [definition] = await checkToolDefinitions([
    tool({
      type: "object",
      allOf: [{ $ref: "#/$defs/base" }, { required: ["id"] }],
      $defs: {
        base: { type: "object", properties: { id: { type: "integer" } } },
      },
    }),
  ]);
  expect(definition?.supportStatus).toEqual({ available: true });
  expect(() => validateArguments(definition!, { id: 1 })).not.toThrow();
  for (const args of [{}, { id: "1" }])
    expect(() => validateArguments(definition!, args)).toThrow(
      "INVALID_ARGUMENTS",
    );
});
it("rejects definitions that recurse into their cycle more than once", async () => {
  const branch = { type: "array", items: { $ref: "#/$defs/filter" } };
  expect(
    await status({
      type: "object",
      properties: { filter: { $ref: "#/$defs/filter" } },
      $defs: {
        filter: { type: "object", properties: { and: branch, or: branch } },
      },
    }),
  ).toEqual(unavailable);
  expect(
    await status({
      type: "object",
      properties: { a: { $ref: "#/$defs/a" } },
      $defs: {
        a: {
          type: "object",
          properties: { x: { $ref: "#/$defs/b" }, y: { $ref: "#/$defs/b" } },
        },
        b: { type: "object", properties: { back: { $ref: "#/$defs/a" } } },
      },
    }),
  ).toEqual(unavailable);
});
it("supports uniqueItems only for scalar item types", async () => {
  const list = (items: unknown) => ({
    type: "object",
    properties: { list: { type: "array", uniqueItems: true, items } },
  });
  expect(await status(list({ type: "string" }))).toEqual({ available: true });
  expect(await status(list({ type: "object" }))).toEqual(unavailable);
  expect(
    await status({
      type: "object",
      properties: { list: { uniqueItems: true } },
    }),
  ).toEqual(unavailable);
  expect(
    await status({
      type: "object",
      properties: { uniqueItems: { type: "boolean" } },
    }),
  ).toEqual({ available: true });
});
it("inspects pointer targets in data locations like any other subschema", async () => {
  expect(
    await status({
      type: "object",
      properties: {
        a: { $ref: "#/properties/b/default" },
        b: {
          type: "string",
          default: {
            type: "array",
            uniqueItems: true,
            items: { type: "object" },
          },
        },
      },
    }),
  ).toEqual(unavailable);
  for (const hidden of [
    { $id: "x" },
    { $async: true },
    { $dynamicRef: "#x" },
    { $recursiveRef: "#" },
  ])
    expect(
      await status({
        type: "object",
        properties: {
          a: { $ref: "#/properties/b/default" },
          b: { type: "string", default: hidden },
        },
      }),
    ).toEqual(unavailable);
  expect(
    await status({
      type: "object",
      properties: {
        a: { $ref: "#/properties/b/examples/0" },
        b: { type: "string", examples: [{ $ref: "#/properties/a" }] },
      },
    }),
  ).toEqual(unavailable);
  expect(
    await status({
      type: "object",
      properties: {
        a: { type: "integer", minimum: 0 },
        b: { $ref: "#/properties/a" },
      },
    }),
  ).toEqual({ available: true });
});

// Schemas of nearly 64 KB that took the old settings up to five seconds each.
const costly = {
  references: () => ({
    type: "object",
    properties: Object.fromEntries(
      Array.from({ length: 2_000 }, (_, i) => [`f${i}`, { $ref: "#/$defs/x" }]),
    ),
    $defs: {
      x: {
        type: "object",
        properties: { a: { type: "string" }, b: { type: "number" } },
      },
    },
  }),
  alternatives: () => ({
    type: "object",
    properties: {
      x: {
        oneOf: Array.from({ length: 1_600 }, (_, i) => ({
          type: "string",
          const: `v${i}`,
        })),
      },
    },
  }),
  values: () => ({
    type: "object",
    properties: {
      x: { enum: Array.from({ length: 5_000 }, (_, a) => ({ a })) },
    },
  }),
};
const repeated = (times: number) => `^${"(?:a?){1000}".repeat(times)}b$`;
async function longestPause(work: () => Promise<unknown>) {
  let last = performance.now();
  let longest = 0;
  const tick = () => {
    const now = performance.now();
    longest = Math.max(longest, now - last);
    last = now;
  };
  const timer = setInterval(tick, 1);
  try {
    await work();
  } finally {
    clearInterval(timer);
  }
  tick();
  return longest;
}

it("checks a list of costly schemas in short steps", async () => {
  const tools = [...Object.values(costly), ...Object.values(costly)].map(
    (schema, i) => ({ name: `tool_${i}`, inputSchema: schema() }),
  );
  const started = performance.now();
  const pause = await longestPause(() => checkToolDefinitions(tools));
  // The costliest schema alone takes about a sixth of the time, on any machine.
  expect(pause).toBeLessThan((performance.now() - started) / 4);
}, 60_000);
it("gives up on a list that takes too long to check", async () => {
  const tools = ["a", "b", "c"].map((name) => ({
    name,
    inputSchema: costly.alternatives(),
  }));
  await expect(checkToolDefinitions(tools, { budgetMs: 1 })).rejects.toThrow(
    "INVALID_CATALOG",
  );
});
it("refuses patterns that expand into huge programs", async () => {
  const started = performance.now();
  for (const pattern of [
    repeated(600),
    `^(?:${"a?".repeat(500)}){1000}$`,
    `^${"[a-z]{900}".repeat(1_000)}$`,
  ])
    expect(
      await status({
        type: "object",
        properties: { x: { type: "string", pattern } },
      }),
    ).toEqual(unavailable);
  expect(performance.now() - started).toBeLessThan(2_000);
});
it("counts a pattern once however many fields use it", async () => {
  const field = { type: "string", pattern: "^.{1,1000}$" };
  expect(
    await status({
      type: "object",
      properties: Object.fromEntries(
        Array.from({ length: 200 }, (_, i) => [`f${i}`, field]),
      ),
    }),
  ).toEqual({ available: true });
});
it("stops arguments and results that take too long to validate", async () => {
  const schema = {
    type: "object",
    properties: {
      x: { type: "string", pattern: `${"a.{1000}".repeat(10)}b$` },
    },
  };
  const [definition] = await checkToolDefinitions([
    {
      name: "test",
      inputSchema: schema,
      outputSchema: schema,
    },
  ]);
  expect(definition?.supportStatus).toEqual({ available: true });
  const pause = await longestPause(async () => {
    expect(() =>
      validateArguments(definition!, { x: "a".repeat(15_000) + "bcd" }),
    ).toThrow("INVALID_ARGUMENTS");
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect(() =>
      validateOutput(definition!, { x: "a".repeat(250_000) + "bcd" }),
    ).toThrow("INVALID_RESULT");
  });
  expect(pause).toBeLessThan(1_000);
});
it("marks a schema that compiles into a program too deep to run as unsupported", async () => {
  expect(await status(costly.references())).toEqual(unavailable);
});
it("writes nothing to the log for a schema that cannot be compiled", async () => {
  const log = (["error", "warn", "log"] as const).map((level) =>
    vi.spyOn(console, level).mockImplementation(() => undefined),
  );
  try {
    expect(
      await status({
        type: "object",
        dependencies: Object.fromEntries(
          Array.from({ length: 2_500 }, (_, i) => [`d${i}`, [`e${i}`]]),
        ),
      }),
    ).toEqual(unavailable);
    for (const spy of log) expect(spy).not.toHaveBeenCalled();
  } finally {
    for (const spy of log) spy.mockRestore();
  }
});
it("lists definitions without looking into their schemas", () => {
  const [definition] = listToolDefinitions([
    { ...tool({ type: "object", unknownAssertion: true }), title: "ignored" },
  ]);
  expect(definition).toEqual({
    name: "test",
    inputSchema: { type: "object", unknownAssertion: true },
  });
});
it("reads a stored definition with the support status it was saved with", async () => {
  const [checked] = await checkToolDefinitions([tool({ type: "object" })]);
  expect(storedToolDefinition(structuredClone(checked))).toEqual(checked);
  expect(
    storedToolDefinition({
      ...tool({ type: "object" }),
      supportStatus: unavailable,
    }).supportStatus,
  ).toEqual(unavailable);
  expect(storedToolDefinition(tool({ type: "object" })).supportStatus).toEqual(
    unavailable,
  );
  expect(() => storedToolDefinition(null)).toThrow("INVALID_CATALOG");
});
it("refuses a call when only the result schema is unsupported", async () => {
  const [definition] = await checkToolDefinitions([
    {
      ...tool({ type: "object" }),
      outputSchema: { type: "object", unknownAssertion: true },
    },
  ]);
  expect(definition?.supportStatus).toEqual(unavailable);
  expect(() => validateArguments(definition!, {})).toThrow(
    "UNSUPPORTED_SCHEMA",
  );
});
