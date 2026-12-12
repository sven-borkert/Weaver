import type { PrismaClient } from "@weaver/db/client";
import { describe, expect, it, vi } from "vitest";

import {
  correctLogEntry,
  logCorrectionPrompt,
  normalizeLogCorrection,
} from "./projectLogAi";

describe("logCorrectionPrompt", () => {
  it("wraps the entry in data tags", () => {
    const prompt = logCorrectionPrompt("Teh cat sat.");
    expect(prompt).toContain("<entry>\nTeh cat sat.\n</entry>");
    expect(prompt.toLowerCase()).toContain("data");
  });
});

describe("normalizeLogCorrection", () => {
  it.each(["```", "```markdown", "~~~md"])(
    "removes a model-added %s wrapper",
    (open) => {
      const raw = `${open}\r\nFixed text\r\n${open.slice(0, 3)}`;
      expect(normalizeLogCorrection(raw, "Fixd text")).toBe("Fixed text");
    },
  );

  it.each([
    "```sh\n# rollout\n```",
    "```mermaid\ngraph LR\nA-->B\n```",
    "```\n# rollout\n```",
    "```ts\na\n```\n\nDeploy.\n\n```ts\nb\n```",
  ])("preserves the author's fences in an exact echo of %s", (text) => {
    expect(normalizeLogCorrection(text, text)).toBe(text);
  });

  it("preserves both code blocks when the model fixes prose between them", () => {
    const text = "```sh\n# one\n```\n\nFixd.\n\n```sh\n# two\n```";
    const fixed = text.replace("Fixd", "Fixed");
    expect(normalizeLogCorrection(fixed, text)).toBe(fixed);
    expect(normalizeLogCorrection(`~~~~markdown\n${fixed}\n~~~~`, text)).toBe(
      fixed,
    );
  });

  it("rejects a reply that lost or changed the author's fences", () => {
    const text = "```sh\n# rollout\n```";
    expect(normalizeLogCorrection("# rollout", text)).toBeNull();
    expect(normalizeLogCorrection(text.replace("sh", "md"), text)).toBeNull();
  });

  it("trims the output and rejects empty text", () => {
    expect(normalizeLogCorrection("Fixed text\n", "Fixd text")).toBe(
      "Fixed text",
    );
    expect(normalizeLogCorrection("  \n ", "Fixd text")).toBeNull();
    expect(normalizeLogCorrection("```\n\n```", "Fixd text")).toBeNull();
  });
});

it("keeps the original when the AI route lookup fails", async () => {
  const findUnique = vi.fn().mockRejectedValue(new Error("route unavailable"));
  const db = { llmRoute: { findUnique } } as unknown as PrismaClient;
  await expect(
    correctLogEntry(db, "project", "Original", { ring: null }),
  ).resolves.toEqual({
    text: "Original",
    corrected: false,
  });
  expect(findUnique).toHaveBeenCalledOnce();
});
