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

/** The text `node` in parts, with a link on each address that would not be read as it is
 *  written; `goesOn` when something stands right behind it. */
function linkAddresses(node: JSONContent, goesOn: boolean): JSONContent[] {
  const { text = "", marks = [] } = node;
  if (marks.some(({ type }) => type === "link" || type === "code"))
    return [node];
  const parts: JSONContent[] = [];
  const starts = new RegExp(START_RE);
  let done = 0;
  let wordEnd = 0;
  let unsafeEnd = 0;
  let searched = 0;
  for (let match; searched < MAX_SEARCHED && (match = starts.exec(text));) {
    const at = match.index;
    if (at >= wordEnd) {
      const [word] = /^\S*/.exec(text.slice(at))!;
      wordEnd = at + word.length;
      const isUnsafe =
        UNSAFE_RE.test(word) || (goesOn && wordEnd === text.length);
      unsafeEnd = isUnsafe ? wordEnd : 0;
    }
    searched += wordEnd - at;
    const address = addressAt(text.slice(at, wordEnd));
    starts.lastIndex = at + (address?.length ?? 1);
    if (!address || at >= unsafeEnd || isInTagText(text, at)) continue;
    if (at > done) parts.push({ ...node, text: text.slice(done, at) });
    done = starts.lastIndex;
    const link = { type: "link", attrs: { href: address.href } };
    parts.push({
      ...node,
      text: text.slice(at, done),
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
