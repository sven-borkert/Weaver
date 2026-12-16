import { expect, it, vi } from "vitest";
import { archiveImportBudget } from "./archiveImportBudget";

const unit = 512 * 1024;

it("charges only new units and reserves only additional bytes for copied images", async () => {
  const charge = vi.fn(async () => ({ allowed: true as const }));
  const admit = archiveImportBudget(charge, async () => 10 * unit);
  expect(await admit(1024)).toBe(2048);
  expect(await admit(unit - 1024)).toBe(2 * (unit - 1024));
  expect(charge.mock.calls).toEqual([[1]]);
  expect(await admit(unit + 1)).toBe(2 * (unit + 1));
  expect(charge.mock.calls).toEqual([[1], [2]]);
});

it("rechecks current free space for both the upload and copies even within one unit", async () => {
  const available = vi
    .fn<() => Promise<number>>()
    .mockResolvedValueOnce(10 * unit)
    .mockResolvedValueOnce(2 * unit - 1);
  const admit = archiveImportBudget(async () => ({ allowed: true }), available);
  await admit(1024);
  await expect(admit(unit - 1024)).rejects.toMatchObject({ status: 507 });
});

it("propagates the retry delay if copied images exhaust the allowance", async () => {
  const admit = archiveImportBudget(
    async (units) =>
      units === 1
        ? { allowed: true }
        : { allowed: false, retryAfterSeconds: 60 },
    async () => 10 * unit,
  );
  await admit(1024);
  await expect(admit(2 * unit)).rejects.toMatchObject({
    retryAfterSeconds: 60,
  });
});
