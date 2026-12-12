import { describe, expect, it } from "vitest";

import {
  isValidLogDate,
  logDayFolder,
  logPageFileName,
  logPageTitle,
} from "./log";

describe("log page identity", () => {
  it("uses the date for the day page title and file name", () => {
    expect(logPageTitle("2026-12-12")).toBe("Log 2026-12-12");
    expect(logPageFileName("2026-12-12")).toBe("log-2026-12-12.md");
  });
});

describe("logDayFolder", () => {
  it("builds year/month folders under the target", () => {
    expect(logDayFolder("", "2026-12-12", true)).toEqual(["2026", "12"]);
    expect(logDayFolder("logs", "2026-12-12", true)).toEqual([
      "logs",
      "2026",
      "12",
    ]);
  });

  it("keeps flat pages in the target folder or the root", () => {
    expect(logDayFolder("", "2026-12-12", false)).toEqual([]);
    expect(logDayFolder("logs", "2026-12-12", false)).toEqual(["logs"]);
  });
});

describe("isValidLogDate", () => {
  const now = new Date("2026-12-12T12:00:00Z");

  it("accepts a real date within one day of now", () => {
    expect(isValidLogDate("2026-12-12", now)).toBe(true);
    expect(isValidLogDate("2026-12-11", now)).toBe(true);
    expect(isValidLogDate("2026-12-13", now)).toBe(true);
  });

  it("rejects a date two days away, an impossible date, or a bad format", () => {
    expect(isValidLogDate("2026-12-14", now)).toBe(false);
    expect(isValidLogDate("2026-12-10", now)).toBe(false);
    expect(isValidLogDate("2026-02-30", now)).toBe(false);
    expect(isValidLogDate("2026-1-2", now)).toBe(false);
  });

  it("accepts the adjacent date across a year boundary", () => {
    expect(isValidLogDate("2027-01-01", new Date("2026-12-31T23:00:00Z"))).toBe(
      true,
    );
  });
});
