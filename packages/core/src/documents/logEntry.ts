import type { JSONContent } from "@tiptap/core";

import {
  parseBodyKeepingStatusLines,
  parseDocumentBody,
  serializeDocumentBody,
  validateDocumentContent,
} from "../editor/markdown";
import { CoreError } from "../errors";
import { MAX_LOG_ENTRY_CHARS, normalizeLogText } from "./log";
import { isPlainText } from "./text";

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

export function parseLogEntry(input: FormatLogEntryInput): JSONContent {
  const text = normalizeLogText(input.text);
  if (!text.trim() || text.length > MAX_LOG_ENTRY_CHARS)
    throw new CoreError(
      "BAD_REQUEST",
      text.trim() ? "The update is too long" : "Enter an update",
      { field: "text" },
    );
  if (!isPlainText(text))
    throw new CoreError(
      "BAD_REQUEST",
      "The update contains a null character. Remove it and try again.",
      { field: "text" },
    );
  try {
    // "[14:30]: restart" looks like a link definition, which renders as nothing.
    const body = parseBodyKeepingStatusLines(text).content;
    if (!body?.length) throw new Error("Empty update");
    const lead = body[0]!.type === "paragraph" && body[0]!.content?.[0];
    if (lead && lead.type === "text") lead.text = lead.text?.trimStart();
    const entry = { type: "doc", content: [...entryPrefix(input), ...body] };
    validateDocumentContent(entry);
    // An entry that does not read back would block every later append to the page.
    validateDocumentContent(parseDocumentBody(serializeDocumentBody(entry)));
    return entry;
  } catch {
    throw new CoreError(
      "BAD_REQUEST",
      "The update contains unsupported Markdown",
      { field: "text" },
    );
  }
}
