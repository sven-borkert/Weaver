import type { PrismaClient } from "@weaver/db/client";
import { describe, expect, it, vi } from "vitest";

import {
  correctLogEntry,
  logCorrectionBudget,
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

describe("normalizeLogCorrection divergence", () => {
  const original = "Restarted the databse";

  it.each([
    "I'm sorry, but I can't help with that request.",
    "Here is the corrected text:\nRestarted the database",
    "Here is the corrected text: Restarted the database",
    "Restarted.",
    "Restarted the database\n\nLet me know if you need anything else.",
  ])("rejects %j", (reply) => {
    expect(normalizeLogCorrection(reply, original)).toBeNull();
  });

  it("removes echoed entry tags unless the author wrote them", () => {
    expect(
      normalizeLogCorrection(
        "<entry>\nRestarted the database\n</entry>",
        original,
      ),
    ).toBe("Restarted the database");
    const tagged = "<entry>\nvalue\n</entry>";
    expect(normalizeLogCorrection(tagged, tagged)).toBe(tagged);
  });

  it.each([
    ["teh server dont start", "The server doesn't start"],
    ["i has restart it alot", "I have restarted it a lot"],
    [
      "[14:30]: restart\n\nTeh server is back.",
      "[14:30]: restart\n\nThe server is back.",
    ],
    ["サーバーを再起動しまた", "サーバーを再起動しました"],
    ["- fixd build\n- deployd", "- Fixed build\n- Deployed"],
  ])("accepts the correction of %j", (text, reply) => {
    expect(normalizeLogCorrection(reply, text)).toBe(reply);
  });

  it("rejects changed numbers and text lost from a long entry", () => {
    expect(
      normalizeLogCorrection("Restart at 15:30", "Restart at 14:30"),
    ).toBeNull();
    const words = Array.from({ length: 100 }, (_, i) =>
      String.fromCharCode(97 + (i % 26)).repeat(5),
    );
    expect(
      normalizeLogCorrection(words.slice(0, 90).join(" "), words.join(" ")),
    ).toBeNull();
    const lines = words.join("\n");
    expect(
      normalizeLogCorrection(words.slice(10).join("\n"), lines),
    ).toBeNull();
  });

  it("compares a maximum-length line quickly", () => {
    const line = (word: string) => `start ${`${word} `.repeat(2_800)}end`;
    const started = performance.now();
    expect(normalizeLogCorrection(line("abcdef"), line("uvwxyz"))).toBeNull();
    expect(performance.now() - started).toBeLessThan(2_000);
  });
});

describe("logCorrectionBudget", () => {
  it("skips an entry whose correction cannot fit the reply or the context", () => {
    const open = { contextWindow: null, maxOutputTokens: null };
    expect(logCorrectionBudget("Short entry", open)).toBe(4_096);
    expect(logCorrectionBudget("x".repeat(20_000), open)).toBeNull();
    const entry = "x".repeat(3_000);
    expect(
      logCorrectionBudget(entry, { ...open, maxOutputTokens: 500 }),
    ).toBeNull();
    expect(
      logCorrectionBudget(entry, { ...open, contextWindow: 2_000 }),
    ).toBeNull();
  });
});

it("keeps the original when the AI route lookup fails", async () => {
  const findUnique = vi.fn().mockRejectedValue(new Error("route unavailable"));
  const db = { llmRoute: { findUnique } } as unknown as PrismaClient;
  await expect(
    correctLogEntry(db, "project", "Original", {
      ring: null,
      fetchImpl: vi.fn(),
    }),
  ).resolves.toEqual({
    text: "Original",
    corrected: false,
  });
  expect(findUnique).toHaveBeenCalledOnce();
});
