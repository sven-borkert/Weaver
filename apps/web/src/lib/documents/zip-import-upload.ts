import type { FolderMetadata } from "@weaver/core/documents/folderMetadata";
import type { DocumentKind } from "@weaver/core/documents/kinds";
import { withBasePath } from "~/lib/basePath";

export type ArchiveUploadTarget =
  | { mode: "create" }
  | { mode: "replace"; documentId: string; expectedHeadCommitSha: string };

type ArchiveRequest = {
  projectId: string;
  signal?: AbortSignal;
  /** `busy` tells a wait for other imports from a wait for the upload limit. */
  onWait?: (seconds: number, busy: boolean) => void;
};

// Other imports can run for minutes.
const MAX_WAIT_SECONDS = 120;
const MAX_RETRIES = 24;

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
  let response = await post();
  let waited = 0;
  for (let retry = 0; retry < MAX_RETRIES; retry++) {
    // Only the route's explicit refusals before any write are safe to retry.
    const marker = response.headers.get("x-weaver-archive");
    const busy = response.status === 503 && marker === "busy";
    const seconds = Number(response.headers.get("retry-after"));
    if (
      !(busy || (response.status === 429 && marker === "rate-limited")) ||
      !Number.isInteger(seconds) ||
      seconds < 1 ||
      seconds > 60 ||
      waited + seconds > MAX_WAIT_SECONDS
    )
      break;
    waited += seconds;
    await response.body?.cancel();
    signal?.throwIfAborted();
    onWait?.(seconds, busy);
    await pause(seconds, signal);
    signal?.throwIfAborted();
    onWait?.(0, busy);
    response = await post();
  }
  return response;
}

function pause(seconds: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const finish = () => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", finish);
      resolve();
    };
    const timer = setTimeout(finish, seconds * 1000);
    signal?.addEventListener("abort", finish, { once: true });
  });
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
): Promise<{ id: string; title: string; path: string; warnings?: string[] }> {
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
    warnings?: string[];
  } | null;
  if (!response.ok || !body?.id || !body.title || !body.path)
    throw new Error(body?.error ?? `import failed (${response.status})`);
  return {
    id: body.id,
    title: body.title,
    path: body.path,
    ...(body.warnings && { warnings: body.warnings }),
  };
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
