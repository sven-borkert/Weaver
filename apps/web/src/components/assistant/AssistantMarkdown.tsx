"use client";

import { useMemo } from "react";
import { normalizeLatexDelimiters } from "@weaver/core/editor/latex-delimiters";
import { parseDocumentBody } from "@weaver/core/editor/markdown";
import { useStableDocumentBlocks } from "~/lib/editor/use-stable-document-blocks";

/**
 * Tool results link to app-relative paths (`/projects/<id>/artifacts?file=…`):
 * a tool has no base path to build an absolute link with, so the transcript
 * adds the deployment's own. `withBasePath` is idempotent and leaves absolute,
 * protocol-relative and already-prefixed hrefs alone.
 */
export { withDocumentBasePath as withAssistantBasePath } from "~/lib/editor/link-base-path";

/**
 * Assistant text is Markdown; render it through the same static renderer as
 * documents. `prose-weaver` doesn't exist — `document-prose` (DocumentViewer.tsx)
 * is the class that gives headings, lists, and code blocks their typography,
 * so the content is wrapped the same way here. Formulas in `\(…\)` or `\[…\]`
 * render like `$…$` and `$$…$$`, unless the server already converted them.
 */
export function AssistantMarkdown({
  text,
  normalized = false,
}: {
  text: string;
  normalized?: boolean;
}) {
  const content = useStableDocumentBlocks(
    useMemo(
      () =>
        parseDocumentBody(normalized ? text : normalizeLatexDelimiters(text)),
      [text, normalized],
    ),
  );
  return (
    <div className="document-prose text-text text-[14px] leading-relaxed">
      <div>{content}</div>
    </div>
  );
}
