import type { FolderMetadata } from "@weaver/core/documents/folderMetadata";
import type { DocumentKind } from "@weaver/core/documents/kinds";
import { withBasePath } from "~/lib/basePath";

export type ArchiveUploadTarget =
  | { mode: "create" }
  | { mode: "replace"; documentId: string; expectedHeadCommitSha: string };

type ArchiveRequest = {
  projectId: string;
  signal?: AbortSignal;
  onWait?: (seconds: number) => void;
};

async function postArchive(
  { projectId, signal, onWait }: ArchiveRequest,
  body: FormData,
) {
  const post = () =>
    fetch(withBasePath(`/api/projects/${projectId}/documents/import`), {
      method: "POST",
      body,
      signal,
    });
  const response = await post();
  // Only the route's explicit refusal before any write is safe to retry.
  const seconds = Number(response.headers.get("retry-after"));
  if (
    response.status !== 429 ||
    response.headers.get("x-weaver-archive") !== "rate-limited" ||
    !Number.isInteger(seconds) ||
    seconds < 1 ||
    seconds > 60
  )
    return response;
  await response.body?.cancel();
  signal?.throwIfAborted();
  onWait?.(seconds);
  await new Promise<void>((resolve) => {
    const finish = () => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", finish);
      resolve();
    };
    const timer = setTimeout(finish, seconds * 1000);
    signal?.addEventListener("abort", finish, { once: true });
  });
  signal?.throwIfAborted();
  onWait?.(0);
  return post();
}

/** Sends one previewed document with its images; rejects with the server's message. */
export async function uploadArchiveDocument(
  input: ArchiveRequest & {
    folderPath: string[];
    folderNames: Record<string, string>;
    folderMetadata?: Record<string, FolderMetadata>;
    icons?: Array<{ name: string; blob: Blob }>;
    kind: DocumentKind;
    fileName: string;
    text: string;
    images: Array<{ name: string; blob: Blob }>;
    target: ArchiveUploadTarget;
  },
): Promise<{ id: string; title: string; path: string }> {
  const form = new FormData();
  form.set("folderPath", JSON.stringify(input.folderPath));
  form.set("folderNames", JSON.stringify(input.folderNames));
  form.set("mode", input.target.mode);
  if (input.folderMetadata)
    form.set("folderMetadata", JSON.stringify(input.folderMetadata));
  for (const icon of input.icons ?? [])
    form.append("icon", new File([icon.blob], icon.name));
  if (input.target.mode === "replace") {
    form.set("targetDocumentId", input.target.documentId);
    form.set("expectedHeadCommitSha", input.target.expectedHeadCommitSha);
  }
  form.set(input.kind, new File([input.text], input.fileName));
  for (const image of input.images)
    form.append("image", new File([image.blob], image.name));
  const response = await postArchive(input, form);
  const body = (await response.json().catch(() => null)) as {
    error?: string;
    id?: string;
    title?: string;
    path?: string;
  } | null;
  if (!response.ok || !body?.id || !body.title || !body.path)
    throw new Error(body?.error ?? `import failed (${response.status})`);
  return { id: body.id, title: body.title, path: body.path };
}

export async function uploadArchiveFolders(
  input: ArchiveRequest & {
    folderPath: string[];
    folderMetadata: Record<string, FolderMetadata>;
    icons: Array<{ name: string; blob: Blob }>;
  },
): Promise<void> {
  const form = new FormData();
  form.set("mode", "folders");
  form.set("folderPath", JSON.stringify(input.folderPath));
  form.set("folderNames", "{}");
  form.set("folderMetadata", JSON.stringify(input.folderMetadata));
  for (const icon of input.icons)
    form.append("icon", new File([icon.blob], icon.name));
  const response = await postArchive(input, form);
  if (!response.ok) {
    const body = (await response.json().catch(() => null)) as {
      error?: string;
    } | null;
    throw new Error(body?.error ?? `import failed (${response.status})`);
  }
}
