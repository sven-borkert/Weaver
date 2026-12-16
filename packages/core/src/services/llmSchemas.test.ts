import { expect, it } from "vitest";
import {
  createLlmModelInput,
  llmModelCapabilities,
  updateLlmModelInput,
  importLlmModelsInput,
} from "./llmSchemas";
const id = "00000000-0000-4000-8000-000000000001";
const model = {
  providerModelId: "test",
  displayName: "Test",
  capabilities: ["chat"],
};
it("caps model capability arrays before validating individual entries", () => {
  expect(
    createLlmModelInput.safeParse({
      connectionId: id,
      ...model,
      capabilities: llmModelCapabilities,
    }).success,
  ).toBe(true);
  const result = importLlmModelsInput.safeParse({
    connectionId: id,
    updateExisting: true,
    models: [{ ...model, capabilities: Array<null>(1_000).fill(null) }],
  });
  expect(result.error?.issues).toMatchObject([
    {
      code: "too_big",
      maximum: llmModelCapabilities.length,
      path: ["models", 0, "capabilities"],
    },
  ]);
});

it.each(["contextWindow", "maxOutputTokens"])(
  "rejects zero %s across model entry points",
  (field) => {
    expect(
      createLlmModelInput.safeParse({ connectionId: id, ...model, [field]: 0 })
        .success,
    ).toBe(false);
    expect(
      updateLlmModelInput.safeParse({ modelId: id, [field]: 0 }).success,
    ).toBe(false);
    expect(
      importLlmModelsInput.safeParse({
        connectionId: id,
        updateExisting: true,
        models: [{ ...model, [field]: 0 }],
      }).success,
    ).toBe(false);
    expect(
      createLlmModelInput.safeParse({ connectionId: id, ...model, [field]: 1 })
        .success,
    ).toBe(true);
  },
);
