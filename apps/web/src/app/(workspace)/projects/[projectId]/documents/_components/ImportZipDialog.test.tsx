import JSZip from "jszip";
import type { ReactNode } from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, expect, it, vi } from "vitest";

vi.mock("~/components/ui/dialog", () => {
  const Container = ({ children }: { children?: ReactNode }) => (
    <div>{children}</div>
  );
  return {
    Dialog: Container,
    DialogContent: Container,
    DialogHeader: Container,
    DialogTitle: Container,
    DialogDescription: Container,
    DialogFooter: Container,
  };
});
vi.mock("~/lib/documents/document-cache-invalidation", () => ({
  invalidateDocumentReferenceCaches: vi.fn(),
}));
vi.mock("~/trpc/react", () => ({
  api: {
    useUtils: () => ({
      folder: { tree: { invalidate: vi.fn() } },
      document: { invalidate: vi.fn() },
    }),
    folder: {
      tree: {
        useQuery: () => ({ data: { documents: [] }, refetch: vi.fn() }),
      },
    },
  },
}));

import { ImportZipDialog } from "./ImportZipDialog";

vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);

let renderer: ReactTestRenderer;
const shown = () => JSON.stringify(renderer.toJSON());
const button = (label: RegExp) =>
  renderer.root
    .findAllByType("button")
    .find((node) => label.test([node.props.children].flat(9).join("")));
const until = (condition: () => boolean) =>
  vi.waitFor(async () => {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 5));
    });
    if (!condition()) throw new Error("not yet");
  });

afterEach(() => {
  act(() => renderer.unmount());
  vi.unstubAllGlobals();
});

it("names the documents each import warning is about", async () => {
  const zip = new JSZip();
  for (const name of ["a.md", "b.md", "c.md"]) zip.file(name, `# ${name}`);
  const file = new File(
    [await zip.generateAsync({ type: "arraybuffer" })],
    "notes.zip",
  );
  vi.stubGlobal("fetch", async (_: string, init: RequestInit) => {
    const { name } = (init.body as FormData).get("markdown") as File;
    return Response.json(
      {
        id: name,
        title: name,
        path: name,
        ...(name !== "b.md" && { warnings: ["Footnotes are shown as text."] }),
      },
      { status: 201 },
    );
  });
  await act(async () => {
    renderer = create(
      <ImportZipDialog
        projectId="p1"
        folderPath={[]}
        file={file}
        onClose={vi.fn()}
      />,
    );
  });
  await until(() => button(/^Import 3 documents/) !== undefined);
  const { onClick } = button(/^Import 3 documents/)!.props as {
    onClick: () => void;
  };
  await act(async () => onClick());
  await until(() => shown().includes("Imported "));
  expect(shown()).toContain("Footnotes are shown as text: a.md, c.md");
});
