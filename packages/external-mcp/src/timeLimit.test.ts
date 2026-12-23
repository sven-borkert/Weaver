import { expect, it } from "vitest";
import { withinTime } from "./timeLimit";

function endless(): never {
  for (;;);
}

it("returns what the work returns and passes its errors on", () => {
  expect(withinTime(1_000, () => 42)).toBe(42);
  expect(() =>
    withinTime(1_000, () => {
      throw new RangeError("own error");
    }),
  ).toThrow("own error");
});

it("stops synchronous work that takes too long and stays usable", () => {
  const started = performance.now();
  expect(() => withinTime(50, endless)).toThrow("timed out");
  expect(performance.now() - started).toBeLessThan(1_000);
  expect(withinTime(1_000, () => "next")).toBe("next");
});

it("keeps both limits when one runs inside the other", () => {
  const inner = withinTime(5_000, () => {
    try {
      return withinTime(20, endless);
    } catch {
      return "only the inner work stopped";
    }
  });
  expect(inner).toBe("only the inner work stopped");
  const started = performance.now();
  expect(() => withinTime(50, () => withinTime(10_000, endless))).toThrow(
    "timed out",
  );
  expect(performance.now() - started).toBeLessThan(1_000);
});
