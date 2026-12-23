import type { ExternalMcpTool } from "@weaver/db/client";
import type { RemoteToolDefinition } from "@weaver/external-mcp";
import { expect, it } from "vitest";
import { canonicalDigest } from "../../externalMcp/digest";
import { reviewedTool } from "./access";

function row(available: boolean) {
  const definition: RemoteToolDefinition = {
    name: "read",
    description: "Reads a value",
    // Compiling this schema would fail, so it shows whether a listing compiles.
    inputSchema: { type: "object", unknownAssertion: true },
    supportStatus: available
      ? { available: true }
      : { available: false, reason: "UNSUPPORTED_SCHEMA" },
  };
  const digest = canonicalDigest(definition);
  return {
    enabled: true,
    presentInCatalog: true,
    effect: "read",
    reviewedDefinition: definition,
    reviewedRemoteDigest: digest,
    discoveredRemoteDigest: digest,
    reviewDigest: canonicalDigest({ remoteDigest: digest, effect: "read" }),
  } as unknown as ExternalMcpTool;
}

it("lists a reviewed tool without compiling its schema again", () => {
  expect(reviewedTool(row(true))).toMatchObject({
    name: "read",
    description: "Reads a value",
  });
  expect(reviewedTool(row(false))).toBeNull();
});

it("refuses a definition that differs from the reviewed one", () => {
  const changed = row(true);
  changed.reviewedDefinition = {
    ...(changed.reviewedDefinition as object),
    description: "Something else",
  };
  expect(reviewedTool(changed)).toBeNull();
});
