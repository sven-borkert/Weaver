import { Lexer } from "marked";

const { emStrongLDelim, delLDelim, punctuation } = Lexer.rules.inline.gfm;

const LETTER_RE = /[\p{L}\p{N}]/u;
const SIGN_RE = /[\p{P}\p{S}]/u;

const STARTS = 1;
const ENDS = 2;
const EITHER = STARTS | ENDS;
/** What a run of signs can do between a space, a sign or another character and one of them. */
const ROLES = [
  [0, STARTS, STARTS],
  [ENDS, EITHER, STARTS],
  [ENDS, ENDS, EITHER],
];

/** marked passes over a single sign of one kind in a mark of the other, as in `__a*b__`. */
const ORPHAN_RE: Record<string, RegExp> = {
  "*": /^[^_*]*?__[^_*]*?\*[^_*]*?(?=__)/,
  _: /^[^_*]*?\*\*[^_*]*?_[^_*]*?(?=\*\*)/,
};

type Runs = {
  starts: number[];
  sizes: number[];
  roles: number[];
  /** Where the last run starts that can end a mark. */
  lastEnd: number;
  /** The first run behind the place that was asked for last. */
  next: number;
};

export type FoundMark = {
  type: "em" | "strong" | "del";
  length: number;
  /** How many signs stand before and behind its text. */
  signs: number;
};

/** Row and column of a character in `ROLES`; the edge of the text counts as a space. */
function charClass(char: string, sign: string): number {
  if (!char || /\s/.test(char)) return 0;
  return SIGN_RE.test(char) && !(sign === "*" && char === "~") ? 1 : 2;
}

function roleOf(
  sign: string,
  length: number,
  before: string,
  behind: string,
): number {
  if (sign === "~" && length > 2) return 0;
  const [row, column] = [charClass(before, sign), charClass(behind, sign)];
  // An underscore inside a word is text.
  if (sign === "_" && row === 2 && column === 2) return 0;
  return ROLES[row]![column]!;
}

/**
 * The signs of a text that can start or end a mark. It finds the same marks as marked, which
 * searches the text anew from every sign that could start one.
 */
export class MarkRuns {
  /** How many runs were looked at so far to find the end of a mark. */
  visited = 0;
  private readonly runs = new Map<string, Runs>();

  /** `covered` has no signs inside links, code and tags. */
  constructor(private readonly covered: string) {}

  /** The mark at `at` of `source` if it ends before `limit`; the places asked for must ascend. */
  markAt(
    source: string,
    at: number,
    before: string,
    limit = source.length,
  ): FoundMark | undefined {
    const isStrike = source[at] === "~";
    const opener = isStrike ? delLDelim : emStrongLDelim;
    const start = opener.exec(source.slice(at, limit));
    if (!start) return undefined;
    const [text, signOrStrike, other, lowSign, lowOther] = start;
    if (!isStrike && !(signOrStrike || other || lowSign || lowOther))
      return undefined;
    if (lowOther && LETTER_RE.test(before)) return undefined;
    if ((signOrStrike || lowSign) && before && !punctuation.test(before))
      return undefined;
    return this.endOf(source[at]!, at, [...text].length - 1, limit);
  }

  private endOf(
    sign: string,
    at: number,
    size: number,
    limit: number,
  ): FoundMark | undefined {
    const runs = this.runsOf(sign);
    if (runs.lastEnd < at + size) return undefined;
    const { starts, sizes, roles } = runs;
    while (runs.next < starts.length && starts[runs.next]! < at + size)
      runs.next++;
    let index = runs.next;
    const orphan = ORPHAN_RE[sign]?.exec(this.covered.slice(at + size, limit));
    if (orphan) while (starts[index]! < at + size + orphan[0].length) index++;
    const isStrike = sign === "~";
    const first = index;
    let open = size;
    let passed = 0;
    let mark: FoundMark | undefined;
    for (; !mark && index < starts.length; index++) {
      const length = sizes[index]!;
      if (starts[index]! + length > limit) break;
      const role = roles[index]!;
      if (role === 0 || (isStrike && length !== size)) continue;
      if (role === STARTS) {
        open += length;
        continue;
      }
      // Rules 9 and 10 of CommonMark on emphasis.
      if (
        role === EITHER &&
        !isStrike &&
        size % 3 !== 0 &&
        (size + length) % 3 === 0
      ) {
        passed += length;
        continue;
      }
      open -= length;
      if (open > 0) continue;
      const used = Math.min(length, length + open + passed);
      const isStrong = Math.min(size, used) % 2 === 0;
      mark = {
        type: isStrike ? "del" : isStrong ? "strong" : "em",
        length: starts[index]! + used - at,
        signs: isStrike ? size : isStrong ? 2 : 1,
      };
    }
    this.visited += index - first;
    return mark;
  }

  private runsOf(sign: string): Runs {
    let runs = this.runs.get(sign);
    if (runs) return runs;
    runs = { starts: [], sizes: [], roles: [], lastEnd: -1, next: 0 };
    this.runs.set(sign, runs);
    const runRe = new RegExp(`([^${sign}]?)([${sign}]+)(?=(.?))`, "gsu");
    for (const match of this.covered.matchAll(runRe)) {
      const [, before = "", { length } = "", behind = ""] = match;
      const start = match.index + before.length;
      const role = roleOf(sign, length, before, behind);
      runs.starts.push(start);
      runs.sizes.push(length);
      runs.roles.push(role);
      if (role & ENDS) runs.lastEnd = start;
    }
    return runs;
  }
}
