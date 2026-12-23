import { describe, expect, it } from "vitest";
import { isRefusedData } from "./sql";

describe("isRefusedData", () => {
  const failed = (originalCode: unknown) =>
    Object.assign(new Error("Database error"), {
      code: "P2039",
      meta: { driverAdapterError: { cause: { originalCode } } },
    });

  it.each(["22021", "22P02", "22P05", "54000"])(
    "is true for the data error %s",
    (code) => expect(isRefusedData(failed(code))).toBe(true),
  );

  it.each([
    ["a lock timeout", failed("55P03")],
    ["a deadlock", failed("40P01")],
    ["a unique index", failed("23505")],
    ["a lost connection", failed(undefined)],
    ["another error", new RangeError("too long")],
    ["no error", undefined],
  ])("is false for %s", (_, error) => expect(isRefusedData(error)).toBe(false));
});
