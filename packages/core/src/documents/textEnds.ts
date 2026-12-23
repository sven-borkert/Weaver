/** `text` without any of `chars` at its end; a pattern for a long run of them takes quadratic time. */
export function withoutEnd(text: string, chars: string): string {
  let end = text.length;
  while (end > 0 && chars.includes(text[end - 1]!)) end--;
  return text.slice(0, end);
}

/** The text of a `#` heading without the hashes that close it, which stand behind one of `spaces`. */
export function withoutClosingHashes(text: string, spaces: string): string {
  const trimmed = withoutEnd(text, spaces);
  const open = withoutEnd(trimmed, "#");
  return open !== "" && spaces.includes(open.at(-1)!)
    ? withoutEnd(open, spaces)
    : trimmed;
}

/** At most `max` UTF-16 units of `text`, without half a character at the end. */
export function cutWhole(text: string, max: number): string {
  const cutsPair = text.length > max && /[\uD800-\uDBFF]/.test(text[max - 1]!);
  return text.slice(0, cutsPair ? max - 1 : max);
}
