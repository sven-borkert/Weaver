import { describe, expect, it } from "vitest";
import {
  columnShapeIssue,
  dateTimeInstant,
  isRoundTrippingNumber,
  isValidDateTimeCell,
  isValidUrlCell,
  normalizeDateTimeCell,
} from "./validation";

describe("columnShapeIssue", () => {
  const column = { id: "c", name: "State", type: "text" as const };
  const select = { ...column, type: "select" as const };

  it("refuses null characters in names and options", () => {
    expect(columnShapeIssue(column)).toBeNull();
    expect(
      columnShapeIssue({ ...select, options: [{ id: "o", label: "Open" }] }),
    ).toBeNull();
    for (const bad of [
      { ...column, name: "Sta\0te" },
      { ...select, options: [{ id: "o", label: "Op\0en" }] },
    ])
      expect(columnShapeIssue(bad)).toBe("null character in column c");
  });
});

describe("datetime cells", () => {
  it("requires a zone designator and a real calendar date", () => {
    expect(isValidDateTimeCell("2026-09-18T14:30:00+02:00")).toBe(true);
    expect(isValidDateTimeCell("2026-09-18T14:30Z")).toBe(true);
    expect(isValidDateTimeCell("2026-09-18T14:30:00.250Z")).toBe(true);
    expect(isValidDateTimeCell("2026-09-18T14:30:00")).toBe(false);
    expect(isValidDateTimeCell("2026-02-30T00:00:00Z")).toBe(false);
    expect(isValidDateTimeCell("2026-09-18")).toBe(false);
    expect(isValidDateTimeCell("2026-09-18T24:00:00Z")).toBe(false);
  });
  it("normalises missing seconds and compares instants", () => {
    expect(normalizeDateTimeCell("2026-09-18T14:30Z")).toBe(
      "2026-09-18T14:30:00Z",
    );
    expect(normalizeDateTimeCell("2026-09-18T14:30:05+02:00")).toBe(
      "2026-09-18T14:30:05+02:00",
    );
    expect(dateTimeInstant("2026-09-18T14:30:00+02:00")).toBe(
      dateTimeInstant("2026-09-18T12:30:00Z"),
    );
  });
});
describe("url cells", () => {
  it("accepts http(s) without whitespace up to 2048 chars", () => {
    expect(isValidUrlCell("https://example.test/a?b=1#c")).toBe(true);
    expect(isValidUrlCell("http://example.test")).toBe(true);
    expect(isValidUrlCell("HTTPS://x.test")).toBe(true);
    expect(isValidUrlCell("ftp://example.test")).toBe(false);
    expect(isValidUrlCell("https://exa mple.test")).toBe(false);
    expect(isValidUrlCell("https://" + "a".repeat(2_041))).toBe(false);
    expect(isValidUrlCell("javascript:alert(1)")).toBe(false);
  });
});

describe("isRoundTrippingNumber", () => {
  it.each([
    "0",
    "-0.0",
    "+7",
    "1.",
    ".5",
    "-.5e-3",
    "1.500",
    "1e21",
    "9007199254740992",
    "0.1",
  ])("takes %s", (text) => {
    expect(isRoundTrippingNumber(text)).toBe(true);
  });

  it.each([
    "",
    ".",
    "-",
    "1.2.3",
    "1e",
    "1 ",
    "0x10",
    "1e400",
    "12345678901234567890",
    "0.12345678901234567890",
  ])("leaves %j as text", (text) => {
    expect(isRoundTrippingNumber(text)).toBe(false);
  });

  it.each([
    ["digits before a letter", `${"1".repeat(100_000)}x`, false],
    ["zeros before a digit", `1.${"0".repeat(100_000)}1`, false],
    ["zeros at the end", `1.${"0".repeat(100_000)}`, true],
  ])("reads a long cell in time: %s", (_name, text, expected) => {
    const start = performance.now();
    expect(isRoundTrippingNumber(text)).toBe(expected);
    expect(performance.now() - start).toBeLessThan(500);
  });
});
