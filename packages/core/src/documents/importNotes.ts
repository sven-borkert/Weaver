import type { JSONContent } from "@tiptap/core";

const NOTES: Array<[RegExp, string]> = [
  [
    /<(?:!--|\/?[a-z][a-z0-9-]*(?:\s+[a-z_:][^<>]*|\s*\/?)>)/i,
    "HTML tags and comments are shown as text.",
  ],
  [/\[\^[^[\]\s]+\]/, "Footnotes are shown as text."],
];

/** What an imported document shows as text because Weaver has nothing for it. */
export function importNotes(content: JSONContent): string[] {
  const found = new Set<string>();
  const pending = [content];
  while (pending.length && found.size < NOTES.length) {
    const node = pending.pop()!;
    if (node.type === "codeBlock") continue;
    if (node.text && !node.marks?.some((mark) => mark.type === "code"))
      for (const [pattern, note] of NOTES)
        if (!found.has(note) && pattern.test(node.text)) found.add(note);
    for (const child of node.content ?? []) pending.push(child);
  }
  return NOTES.flatMap(([, note]) => (found.has(note) ? [note] : []));
}
