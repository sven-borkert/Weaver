import { Lexer } from "marked";

// marked's rules without the splits of a long run that they try one after the other.

/** marked looks for the `@` of an address through any run of its characters, at each of them. */
const boundedAddress = ({ source, flags }: RegExp): RegExp =>
  new RegExp(source.replace(/\]\+(?=\(?@)/g, "]{1,256}"), flags);

/** `address` without what does not belong to it: signs at its end, a reference there, and
 *  everything from a bracket that is not closed. marked takes off one of them at a time. */
export function trimAddress(address: string): string {
  let end = address.length;
  /** Where the last closed bracket ends; what stands in it stays. */
  let closed = 0;
  for (let open = address.indexOf("("); open >= 0;) {
    const close = address.indexOf(")", open);
    if (close < 0) {
      end = open;
      break;
    }
    closed = close + 1;
    open = address.indexOf("(", closed);
  }
  while (end > closed && "?!.,:;*_'\"~)".includes(address[end - 1]!)) {
    end--;
    if (address[end] !== ";") continue;
    let name = end;
    while (name > closed && /[a-z\d]/i.test(address[name - 1]!)) name--;
    if (name < end && name > closed && address[name - 1] === "&")
      end = name - 1;
  }
  return address.slice(0, end);
}

const { gfm } = Lexer.rules.inline;
export const INLINE_RULES = {
  text: boundedAddress(gfm.text),
  url: boundedAddress(gfm.url),
  _backpedal: {
    exec: (address: string) => [trimAddress(address)],
  } as unknown as RegExp,
  // The stock rule tries each split of the white space around the target, and takes backticks
  // right before the closing bracket for the start of code if there are more behind it.
  link: new RegExp(
    gfm.link.source
      .replace(
        /(`\+\(\?!`\)\S*?`\+\(\?!`\))\|(``\+\(\?=\\\]\))/,
        (_match, code: string, end: string) => `${end}|${code}`,
      )
      .replace(String.raw`\]\(\s*`, String.raw`\]\(\s{0,99}`)
      .replace(
        String.raw`|[^ \t\n\x00-\x1f]*)`,
        String.raw`|(?!\s)[^ \t\n\x00-\x1f]*|)`,
      )
      .replace(/\\s\*\\\)$/, String.raw`(?:(?<!\s)\s*)?\)`),
    gfm.link.flags,
  ),
  // The stock rule also searches for text behind it; see `readInline`.
  br: /^( {2,}|\\)\n/,
};

/** `rule` without a split of each run of tildes that no line follows. */
const withWholeFences = ({ source, flags }: RegExp): RegExp =>
  new RegExp(source.replace("~{3,})", "~{3,}(?!~))"), flags);

export const BLOCK_RULES = {
  // The GFM rule reads all rows of a table, and of what only looks like one; see `nextBlock`.
  paragraph: withWholeFences(Lexer.rules.block.normal.paragraph),
  table: withWholeFences(Lexer.rules.block.gfm.table),
};

// What starts one of these has been searched for its end through all text when it is none.
export const LINK_START_RE = new RegExp(
  gfm.link.source.split(String.raw`\s*`)[0]!,
);
export const TAG_START_RE = /^<(?:[!?]|[a-z][^<>]*=\s*["'])/i;
const MARK_START_RE =
  /^(?:\*+(?!\*)|(?<low>_+)(?!_)|~~?(?!~))(?:(?<sign>[\p{P}\p{S}])|\S)/u;

/** Whether marked looks for the end of the mark that the signs at the start of `src` could open. */
export function opensMark(src: string, previous: string): boolean {
  const start = MARK_START_RE.exec(src)?.groups;
  if (!start) return false;
  if (start.sign) return !previous || gfm.punctuation.test(previous);
  return !(start.low && /[\p{L}\p{N}]/u.test(previous));
}

/** The signs of a long run without its last ones, as only so many can nest. */
export const SURPLUS_SIGNS_RE = /^(?:\*+(?=\*{64})|_+(?=_{64})|\++(?=\+{64}))/;
