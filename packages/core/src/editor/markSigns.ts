import type { JSONContent } from "@tiptap/core";
import type { Token, Tokens } from "marked";

type MarkJSON = NonNullable<JSONContent["marks"]>[number];

/** The sign and the tag of each mark that can be written with either, and the token both are read as. */
const SIGNED_MARKS = new Map([
  ["bold", { sign: "**", tag: "strong", token: "strong" }],
  ["italic", { sign: "*", tag: "em", token: "em" }],
  ["strike", { sign: "~~", tag: "del", token: "del" }],
  ["underline", { sign: "++", tag: "u", token: "underline" }],
]);

/** The tokens the opening tags stand for. */
export const MARK_TAGS = new Map(
  [...SIGNED_MARKS.values()].map(({ tag, token }) => [`<${tag}>`, token]),
);
const MARK_OF_TOKEN = new Map(
  [...SIGNED_MARKS].map(([type, { token }]) => [token, type]),
);

/** Marks that reach equally far, from the outermost to the innermost. */
const NESTING = ["link", ...SIGNED_MARKS.keys(), "code"];

const LETTER_RE = /[\p{L}\p{N}]/u;
/** Underlined text right behind a letter or digit: a whole word, or anything without a space that
 *  ends with a sign. `C++11 and C++14` and `g++/clang++` are text. */
const JOINED_UNDERLINE_RE =
  /^\+\+(?:[\p{L}\p{N}]+|[^\s+]*[^\s+\p{L}\p{N}])\+\+/u;

/** Underlined text the way it is read; `masked` text has no signs inside code, links and escapes. */
export function matchUnderline(
  masked: string,
  previous: string,
): string | undefined {
  if (LETTER_RE.test(previous)) return JOINED_UNDERLINE_RE.exec(masked)?.[0];
  // It may itself start with plus signs, as in `+++49 30++`, but only behind the first two of a run.
  const start = previous === "+" ? /^\+\+(?![\s+])/ : /^\+\+(?!\+*(?:\s|$))/;
  return start.test(masked)
    ? /^\+\+[^]*?[^\s+]\+\+/.exec(masked)?.[0]
    : undefined;
}

/** `encoded` with the plus signs escaped that would underline text; `goesOn` when more of them
 *  follow it, and `isBeforeUnderlined` when they do so directly. */
export function escapePlusSigns(
  encoded: string,
  isUnderlined: boolean,
  goesOn: boolean,
  isBeforeUnderlined: boolean,
): string {
  if (isUnderlined) return encoded.replace(/^\+|\+(?=\+|$)/g, "\\+");
  const last = encoded.lastIndexOf("++");
  const opens = [...encoded.matchAll(/\+\+(?![\s+])/g)].some(({ index }) => {
    if (!LETTER_RE.test(encoded[index - 1] ?? ""))
      return goesOn || index < last;
    const rest = encoded.slice(index);
    return (
      JOINED_UNDERLINE_RE.test(rest) ||
      (goesOn && /^\+\+[^\s+]*\+?$/.test(rest))
    );
  });
  // One escaped alone would let the signs before it reach the text behind it.
  if (opens) return encoded.replace(/\+(?=\+|$)|(?<=\+)\+/g, "\\+");
  return isBeforeUnderlined ? encoded.replace(/\+$/, "\\+") : encoded;
}

const marksOf = (node: JSONContent): Map<string, MarkJSON> =>
  new Map(
    node.type === "text"
      ? node.marks?.map((mark) => [JSON.stringify(mark), mark])
      : undefined,
  );

/** A sign that starts or ends the text of a mark. */
type Sign = { type: string; text: string; isStart: boolean; pair: number };
type Piece = string | Sign;

/** The texts of `nodes` and the signs of their marks, which nest: the mark that reaches furthest starts first. */
function piecesOf(
  nodes: JSONContent[],
  signsOf: (mark: MarkJSON) => [string, string],
  write: (node: JSONContent, index: number) => string,
): Piece[] {
  const marks = nodes.map(marksOf);
  const ends: Map<string, number>[] = [];
  for (let index = nodes.length - 1; index >= 0; index--) {
    const next = ends[index + 1];
    const keys = [...marks[index]!.keys()];
    ends[index] = new Map(keys.map((key) => [key, next?.get(key) ?? index]));
  }
  const pieces: Piece[] = [];
  const open: { key: string; end: Sign }[] = [];
  let pair = 0;
  nodes.forEach((node, index) => {
    const here = marks[index]!;
    const first = open.findIndex(({ key }) => !here.has(key));
    if (first >= 0)
      pieces.push(
        ...open
          .splice(first)
          .map(({ end }) => end)
          .reverse(),
      );
    const reach = (key: string) => ends[index]!.get(key)!;
    const rank = (key: string) => NESTING.indexOf(here.get(key)!.type);
    const starting = [...here.keys()]
      .filter((key) => !open.some((other) => other.key === key))
      .sort((a, b) => reach(b) - reach(a) || rank(a) - rank(b));
    for (const key of starting) {
      const mark = here.get(key)!;
      const { type } = mark;
      const [start, end] = signsOf(mark);
      pieces.push({ type, text: start, isStart: true, pair });
      open.push({
        key,
        end: { type, text: end, isStart: false, pair: pair++ },
      });
    }
    pieces.push(write(node, index));
  });
  return [...pieces, ...open.map(({ end }) => end).reverse()];
}

const textOf = (piece: Piece | undefined): string =>
  typeof piece === "object" ? piece.text : (piece ?? "");

/** The marks whose signs could be taken for text, or for the other end of a mark: all but those
 *  between a space on the outside, or punctuation on the outside and a letter on the inside.
 *  Signs in the target or title of a link make all of them unclear. */
function unclearPairs(pieces: Piece[]): Set<number> {
  const unclear = new Set<number>();
  const pairs = new Set<number>();
  let hasSigns = false;
  const charBeside = (at: number, step: 1 | -1): string => {
    for (let beside = at + step; beside in pieces; beside += step) {
      const chars = [
        ...textOf(pieces[beside]).slice(...(step > 0 ? [0, 2] : [-2])),
      ];
      if (chars.length > 0) return chars.at(step > 0 ? 0 : -1)!;
    }
    return " ";
  };
  pieces.forEach((piece, at) => {
    if (typeof piece === "string") return;
    if (!SIGNED_MARKS.has(piece.type)) {
      hasSigns ||= /[*~+()]/.test(piece.text.slice(2, -1));
      return;
    }
    pairs.add(piece.pair);
    const outside = charBeside(at, piece.isStart ? -1 : 1);
    const inside = charBeside(at, piece.isStart ? 1 : -1);
    const isBesideStar =
      piece.text.startsWith("*") && [outside, inside].includes("*");
    const isClear =
      piece.type === "underline"
        ? !piece.isStart || !LETTER_RE.test(outside)
        : /\s/.test(outside) ||
          // The reader sees only half of an emoji before a sign, and takes `~` for a letter.
          (/^[\p{P}\p{S}]$/u.test(outside) &&
            outside.length === 1 &&
            outside !== "~" &&
            !/[~\p{P}\p{S}]/u.test(inside));
    if (!isClear || isBesideStar || /\s/.test(inside)) unclear.add(piece.pair);
  });
  return hasSigns ? pairs : unclear;
}

/** The characters of a text without its white space, each run with the marks that have signs. */
function markedText(texts: Iterable<[text: string, types: string[]]>): string {
  let result = "";
  let last = "";
  for (const [text, types] of texts) {
    const visible = text.replace(/\s/g, "");
    if (!visible) continue;
    const key = [...new Set(types)].sort().join();
    result += key === last && result ? visible : `\n${key}\t${visible}`;
    last = key;
  }
  return result;
}

function* textsOf(
  tokens: Token[],
  types: string[] = [],
): Generator<[string, string[]]> {
  for (const token of tokens) {
    const type = MARK_OF_TOKEN.get(token.type);
    const { text = "", tokens: inner } = token as Tokens.Generic;
    if (inner) yield* textsOf(inner, type ? [...types, type] : types);
    else if (/^(?:text|escape|codespan)$/.test(token.type))
      yield [text as string, types];
  }
}

/** Inline `nodes` as Markdown. A sign such as `**` counts as text in some places, as in `a**(b)**c`,
 *  so marks that `read` would not find again are written as tags. */
export function writeInline(
  nodes: JSONContent[],
  signsOf: (mark: MarkJSON) => [string, string],
  write: (node: JSONContent, index: number) => string,
  read: (markdown: string) => Token[],
): string {
  const pieces = piecesOf(nodes, signsOf, write);
  const join = (tagged?: Set<number>) =>
    pieces
      .map((piece) => {
        if (typeof piece === "string") return piece;
        const { type, isStart, text, pair } = piece;
        if (!tagged?.has(pair)) return text;
        return `<${isStart ? "" : "/"}${SIGNED_MARKS.get(type)!.tag}>`;
      })
      .join("");
  const markdown = join();
  const unclear = unclearPairs(pieces);
  if (unclear.size === 0) return markdown;
  const texts = nodes
    .filter(({ type }) => type === "text")
    .map(({ text = "", marks = [] }): [string, string[]] => [
      text,
      marks.map(({ type }) => type).filter((type) => SIGNED_MARKS.has(type)),
    ]);
  return markedText(textsOf(read(markdown))) === markedText(texts)
    ? markdown
    : join(unclear);
}
