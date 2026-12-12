import { describe, expect, it } from "vitest";

import {
  formatLogEntry,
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
    expect(
      isValidLogDate("2027-01-01", new Date("2026-12-31T23:00:00Z")),
    ).toBe(true);
  });
});

describe("formatLogEntry", () => {
  it("writes the timestamp, author and text in separate blocks", () => {
    expect(
      formatLogEntry({
        text: "  First line\nSecond line  ",
        localTime: "14:32",
        authorName: "Alice *Admin*",
        timestamps: true,
        includeAuthor: true,
      }),
    ).toBe("## 14:32\n\n**Alice \\*Admin\\*:**\n\nFirst line\nSecond line");
  });

  it("omits the timestamp when it is off", () => {
    expect(
      formatLogEntry({
        text: "Entry",
        localTime: "14:32",
        authorName: "Alice",
        timestamps: false,
        includeAuthor: true,
      }),
    ).toBe("**Alice:**\n\nEntry");
  });

  it("omits the author when it is off", () => {
    expect(
      formatLogEntry({
        text: "Entry",
        localTime: "14:32",
        authorName: "Alice",
        timestamps: true,
        includeAuthor: false,
      }),
    ).toBe("## 14:32\n\nEntry");
  });

  it("writes the text alone when both options are off", () => {
    expect(
      formatLogEntry({
        text: "Entry",
        localTime: "14:32",
        authorName: "Alice",
        timestamps: false,
        includeAuthor: false,
      }),
    ).toBe("Entry");
  });

  it("omits the author block when the name is unknown", () => {
    expect(
      formatLogEntry({
        text: "Entry",
        localTime: "14:32",
        authorName: null,
        timestamps: false,
        includeAuthor: true,
      }),
    ).toBe("Entry");
  });

  it("escapes Markdown punctuation in the author name", () => {
    expect(
      formatLogEntry({
        text: "Entry",
        localTime: "14:32",
        authorName: "A\\B*C_D[E]F<G&H",
        timestamps: false,
        includeAuthor: true,
      }),
    ).toBe("**A\\\\B\\*C\\_D\\[E\\]F\\<G\\&H:**\n\nEntry");
  });
});
