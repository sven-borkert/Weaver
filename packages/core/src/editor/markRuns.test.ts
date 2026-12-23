import { Lexer } from "marked";
import { describe, expect, it } from "vitest";
import { MarkRuns } from "./markRuns";

const stock = new Lexer().options.tokenizer!;

/** What marked finds itself; `covered` has no signs inside links, code and tags. */
function stockMark(
  source: string,
  covered: string,
  at: number,
  before: string,
) {
  const args = [source.slice(at), covered.slice(at), before] as const;
  const token = stock.emStrong(...args) ?? stock.del(...args);
  return token && { type: token.type, raw: token.raw, text: token.text };
}

function ownMark(runs: MarkRuns, source: string, at: number, before: string) {
  const mark = runs.markAt(source, at, before);
  if (!mark) return undefined;
  const raw = source.slice(at, at + mark.length);
  return { type: mark.type, raw, text: raw.slice(mark.signs, -mark.signs) };
}

/** Numbers below one that are the same in each run. */
function randomNumbers(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state * 1_103_515_245 + 12_345) % 2_147_483_648;
    return state / 2_147_483_648;
  };
}

describe("the end of a mark", () => {
  const signs = ["*", "*", "**", "***", "_", "_", "__", "~", "~~", "~~~"];
  const others = ["a", "a", "1", " ", "\n", "\u00a0", ",", "(", "+", "\u0301"];
  const pieces = [...signs, ...others, "\u200b", "漢", "😀", "$"];

  it("is where marked finds it", () => {
    const random = randomNumbers(7);
    let found = 0;
    for (let round = 0; round < 4_000; round++) {
      const parts = Array.from(
        { length: 2 + Math.floor(random() * 14) },
        () => pieces[Math.floor(random() * pieces.length)]!,
      );
      const source = parts.join("");
      const covered = parts
        .map((part) => (random() < 0.1 ? "a".repeat(part.length) : part))
        .join("");
      const runs = new MarkRuns(covered);
      for (let at = 0; at < source.length; at++) {
        if (!"*_~".includes(source[at]!)) continue;
        const before = random() < 0.2 ? "" : (source[at - 1] ?? "");
        const expected = stockMark(source, covered, at, before);
        if (expected) found++;
        const where = JSON.stringify({ source, covered, at, before });
        expect(ownMark(runs, source, at, before), where).toEqual(expected);
      }
    }
    expect(found).toBeGreaterThan(2_000);
  });

  it("is not beyond the limit", () => {
    const text = "**a** *b*";
    expect(new MarkRuns(text).markAt(text, 0, "", 4)).toBeUndefined();
    expect(new MarkRuns(text).markAt(text, 0, "", 5)).toEqual({
      type: "strong",
      length: 5,
      signs: 2,
    });
  });

  it("is not looked for where nothing can end a mark", () => {
    const text = ",*a".repeat(1_000);
    const runs = new MarkRuns(text);
    for (let at = 1; at < text.length; at += 3)
      expect(runs.markAt(text, at, ",")).toBeUndefined();
    expect(runs.visited).toBe(0);
  });
});
