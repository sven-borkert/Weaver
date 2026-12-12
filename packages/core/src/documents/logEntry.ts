import type { JSONContent } from "@tiptap/core";

import {
  markdownBlocks,
  parseDocumentBody,
  validateDocumentContent,
} from "../editor/markdown";
import { CoreError } from "../errors";
import { MAX_LOG_ENTRY_CHARS } from "./log";
import { assertPlainText } from "./text";

export type FormatLogEntryInput = {
  text: string;
  localTime: string;
  authorName: string | null;
  timestamps: boolean;
  includeAuthor: boolean;
};

function entryPrefix(input: FormatLogEntryInput): JSONContent[] {
  const blocks: JSONContent[] = [];
  if (input.timestamps)
    blocks.push({
      type: "heading",
      attrs: { level: 2 },
      content: [{ type: "text", text: input.localTime }],
    });
  const author = input.authorName?.trim().replace(/[\r\n\u2028\u2029]+/g, " ");
  if (input.includeAuthor && author)
    blocks.push({
      type: "paragraph",
      content: [
        { type: "text", text: `${author}:`, marks: [{ type: "bold" }] },
      ],
    });
  return blocks;
}

// A status such as "[14:30]: restart" looks like a Markdown link definition.
function preserveStatusLines(text: string): string | null {
  if (!text.includes("]:")) return text;
  const blocks = markdownBlocks(text);
  if (!blocks.some(({ type }) => type === "def")) return text;
  // The lexer may omit duplicate definitions. Keep the entire source in that case.
  if (blocks.map(({ raw }) => raw).join("") !== text) return null;
  const prose = blocks
    .filter(({ type }) => type !== "def" && type !== "code")
    .map(({ raw }) => raw)
    .join("\n")
    .toLowerCase()
    .replace(/\s+/g, " ");
  return blocks
    .map(({ type, raw }) => {
      if (type !== "def") return raw;
      const label = raw
        .slice(0, raw.indexOf("]:") + 1)
        .trim()
        .toLowerCase()
        .replace(/\s+/g, " ");
      return prose.includes(label) ? raw : raw.replace("[", "\\[");
    })
    .join("");
}

export function parseLogEntry(
  input: FormatLogEntryInput,
  { allowLiteralFallback = true } = {},
): JSONContent {
  const text = input.text.trim().replace(/\r\n?/g, "\n");
  if (!text || text.length > MAX_LOG_ENTRY_CHARS)
    throw new CoreError(
      "BAD_REQUEST",
      text ? "The update is too long" : "Enter an update",
      { field: "text" },
    );
  assertPlainText(text);
  try {
    const source = preserveStatusLines(text);
    if (!allowLiteralFallback && source !== text)
      throw new Error("Unusable correction");
    const body =
      source === null
        ? [{ type: "paragraph", content: [{ type: "text", text }] }]
        : parseDocumentBody(source).content;
    if (!body?.length) throw new Error("Empty update");
    const entry = { type: "doc", content: [...entryPrefix(input), ...body] };
    validateDocumentContent(entry);
    return entry;
  } catch {
    throw new CoreError(
      "BAD_REQUEST",
      "The update contains unsupported Markdown",
      {
        field: "text",
      },
    );
  }
}
