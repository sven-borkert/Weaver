import path from "node:path";

import { UUID_RE } from "../security/uuid";

export { UUID_RE };
export const DIGEST_RE = /^[0-9a-f]{64}$/;

function assertUuid(label: string, value: string): void {
  if (!UUID_RE.test(value)) throw new Error(`invalid ${label}`);
}

export function projectFilesDir(dataDir: string, projectId: string): string {
  assertUuid("projectId", projectId);
  return path.join(dataDir, "files", projectId.toLowerCase());
}

export function blobPath(
  dataDir: string,
  projectId: string,
  digest: string,
): string {
  if (!DIGEST_RE.test(digest)) throw new Error("invalid digest");
  return path.join(
    projectFilesDir(dataDir, projectId),
    digest.slice(0, 2),
    digest,
  );
}

export function tmpDir(dataDir: string, projectId: string): string {
  return path.join(projectFilesDir(dataDir, projectId), "tmp");
}

export function tmpPath(
  dataDir: string,
  projectId: string,
  uploadId: string,
): string {
  assertUuid("uploadId", uploadId);
  return path.join(tmpDir(dataDir, projectId), uploadId);
}
