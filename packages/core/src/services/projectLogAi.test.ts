import { describe, expect, it } from "vitest";

import { logCorrectionPrompt, normalizeLogCorrection } from "./projectLogAi";

describe("logCorrectionPrompt", () => {
  it("wraps the entry in data tags", () => {
    const prompt = logCorrectionPrompt("Teh cat sat.");
    expect(prompt).toContain("<entry>\nTeh cat sat.\n</entry>");
    expect(prompt.toLowerCase()).toContain("data");
  });
});

describe("normalizeLogCorrection", () => {
  it("strips one surrounding code fence", () => {
    expect(normalizeLogCorrection("```\nFixed text\n```")).toBe("Fixed text");
    expect(normalizeLogCorrection("```markdown\nFixed text\n```")).toBe(
      "Fixed text",
    );
  });

  it("trims the output and rejects empty text", () => {
    expect(normalizeLogCorrection("Fixed text\n")).toBe("Fixed text");
    expect(normalizeLogCorrection("  \n ")).toBeNull();
  });
});
