import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";

vi.mock("client-only", () => ({}));
vi.mock("@tiptap/react", async (original) => ({
  ...(await original<object>()),
  useEditor: vi.fn(() => null),
}));
vi.mock("./DocumentHeader", () => ({ DocumentHeader: () => null }));

import { useEditor } from "@tiptap/react";
import { DocumentEditor } from "./DocumentEditor";

it("replaces null characters in pasted text, which a save would refuse", () => {
  renderToStaticMarkup(
    <DocumentEditor
      projectId="project"
      document={
        {
          id: "document",
          content: {
            kind: "markdown",
            contentJson: { type: "doc", content: [{ type: "paragraph" }] },
          },
        } as never
      }
      canEdit
      onDirtyChange={() => undefined}
    />,
  );
  const { editorProps } = vi.mocked(useEditor).mock.calls[0]![0];
  expect(
    editorProps?.transformPastedText?.("a\0b", false, undefined as never),
  ).toBe("a\uFFFDb");
});
