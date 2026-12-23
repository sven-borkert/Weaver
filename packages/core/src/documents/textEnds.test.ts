import { describe, expect, it } from "vitest";
import { cutWhole, withoutClosingHashes, withoutEnd } from "./textEnds";

describe("withoutEnd", () => {
  it.each([
    ["a  ", " ", "a"],
    ["a \t\n", " \t\n", "a"],
    ["a \t\n", " ", "a \t\n"],
    [" a", " ", " a"],
    ["   ", " ", ""],
    ["", " ", ""],
  ])("%j without %j", (text, chars, expected) => {
    expect(withoutEnd(text, chars)).toBe(expected);
  });
});

describe("withoutClosingHashes", () => {
  it.each([
    ["a", "a"],
    ["a ##  ", "a"],
    ["a##", "a##"],
    ["a # #", "a #"],
    ["#", "#"],
    ["## ", "##"],
    ["", ""],
    ["a\t#", "a\t#"],
  ])("%j", (text, expected) => {
    expect(withoutClosingHashes(text, " ")).toBe(expected);
  });

  it("accepts tabs where they count as space", () => {
    expect(withoutClosingHashes("a\t#\t", " \t")).toBe("a");
  });
});

describe("cutWhole", () => {
  it.each([
    ["abc", 2, "ab"],
    ["abc", 3, "abc"],
    ["a😀", 2, "a"],
    ["a😀", 3, "a😀"],
    ["😀", 1, ""],
    ["a😀b", 3, "a😀"],
    ["", 2, ""],
  ])("%j to %i", (text, max, expected) => {
    expect(cutWhole(text, max)).toBe(expected);
  });
});
