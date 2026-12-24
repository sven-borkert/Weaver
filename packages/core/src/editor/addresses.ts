import type { JSONContent } from "@tiptap/core";
import { INLINE_RULES, trimAddress } from "./boundedRules";

/** An open attribute of a tag that is text; saved, its `<` is a character reference. */
const OPEN_ATTRIBUTE_RE =
  /^(?:<|&lt;)[a-z](?:(?!&gt;)[^<>])*=["'](?:(?!&gt;)[^"'<>])*$/i;
const MAX_TAG_LENGTH = 1_000;

/** Whether `at` stands in an attribute of a tag that is text; a link there would tear it apart. */
export function isInTagText(text: string, at: number): boolean {
  const before = text.slice(Math.max(0, at - MAX_TAG_LENGTH), at);
  const start = Math.max(before.lastIndexOf("<"), before.lastIndexOf("&lt;"));
  return start >= 0 && OPEN_ATTRIBUTE_RE.test(before.slice(start));
}

/** Where an address may start: also in the middle of a word, unless it is one of mail. */
const START_RE =
  /(?:https?|ftp):\/\/|www\.|(?<![\w.!#$%&'*+/=?^`{|}~-])[\w.+-]+@/gi;
/** What ends an address or gets a backslash, which would then belong to it. */
const UNSAFE_RE = /[\\`*_[\]~$<]|\+(?:\+|$)/;
/** How far addresses in one text are searched for their ends, each up to the next space. */
const MAX_SEARCHED = 5_000_000;

/** The address the plain `text` starts with, and its target. */
function addressAt(text: string): { length: number; href: string } | undefined {
  const match = INLINE_RULES.url.exec(text);
  if (!match) return undefined;
  if (match[2]) return { length: match[0].length, href: `mailto:${match[0]}` };
  const address = trimAddress(match[0].replace(/>.*/, ""));
  const href = match[1] === "www." ? `http://${address}` : address;
  return { length: address.length, href };
}

export type FoundAddress = {
  start: number;
  end: number;
  href: string;
  /** What stands around it without a space, from the first possible address on. */
  word: string;
  wordEnd: number;
};

/** The web and mail addresses that the reader finds in the plain `text`. */
export function* addressesIn(text: string): Generator<FoundAddress> {
  const starts = new RegExp(START_RE);
  let word = "";
  let wordEnd = 0;
  let searched = 0;
  for (let match; searched < MAX_SEARCHED && (match = starts.exec(text));) {
    const start = match.index;
    if (start >= wordEnd) {
      word = /^\S*/.exec(text.slice(start))![0];
      wordEnd = start + word.length;
    }
    searched += wordEnd - start;
    const address = addressAt(text.slice(start, wordEnd));
    const end = start + (address?.length ?? 1);
    starts.lastIndex = end;
    if (address && !isInTagText(text, start))
      yield { start, end, href: address.href, word, wordEnd };
  }
}

/** The text `node` in parts, with a link on each address that would not be read as it is
 *  written; `goesOn` when something stands right behind it. */
function linkAddresses(node: JSONContent, goesOn: boolean): JSONContent[] {
  const { text = "", marks = [] } = node;
  if (marks.some(({ type }) => type === "link" || type === "code"))
    return [node];
  const parts: JSONContent[] = [];
  let done = 0;
  let checkedEnd = 0;
  let isUnsafe = false;
  for (const { start, end, href, word, wordEnd } of addressesIn(text)) {
    if (checkedEnd !== wordEnd) {
      checkedEnd = wordEnd;
      isUnsafe = UNSAFE_RE.test(word) || (goesOn && wordEnd === text.length);
    }
    if (!isUnsafe) continue;
    if (start > done) parts.push({ ...node, text: text.slice(done, start) });
    done = end;
    const link = { type: "link", attrs: { href } };
    parts.push({
      ...node,
      text: text.slice(start, done),
      marks: [link, ...marks],
    });
  }
  if (done === 0) return [node];
  if (done < text.length) parts.push({ ...node, text: text.slice(done) });
  return parts;
}

/** `node` with a link on each address in its text that would not be read as it is written.
 *  The reader makes links of the others. */
export function withAddressLinks(node: JSONContent): JSONContent {
  if (!node.content || node.type === "codeBlock") return node;
  const content = node.content.flatMap((child, index) => {
    if (child.type !== "text") return withAddressLinks(child);
    const next = node.content![index + 1];
    const goesOn =
      !!next && next.type !== "hardBreak" && !/^\s/.test(next.text ?? "");
    return linkAddresses(child, goesOn);
  });
  return { ...node, content };
}
