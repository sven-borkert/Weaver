import { z } from "zod";
import { folderPathSchema } from "./folder";
import { zUuid } from "@weaver/core/security/uuid";

export const remoteInstanceIdInput = z.object({ id: zUuid() });
export const remoteInstanceRefInput = z.object({ remoteInstanceId: zUuid() });
export const createRemoteInstanceInput = z.object({
  name: z.string().min(1).max(120),
  baseUrl: z.string().min(1).max(2048),
  enabled: z.boolean().optional(),
});
export const updateRemoteInstanceInput = z.object({
  id: zUuid(),
  expectedRevision: z.number().int().positive(),
  patch: createRemoteInstanceInput.partial(),
});
export const revisionRemoteInstanceInput = z.object({
  id: zUuid(),
  expectedRevision: z.number().int().positive(),
});
export const remoteTargetFoldersInput = z.object({
  remoteInstanceId: zUuid(),
  projectId: zUuid(),
});
export const sendDocumentInput = z.object({
  remoteInstanceId: zUuid(),
  projectId: zUuid(),
  documentId: zUuid(),
  targetProjectId: zUuid(),
  targetFolderPath: folderPathSchema,
});
export const sendTableInput = z.object({
  remoteInstanceId: zUuid(),
  projectId: zUuid(),
  tableId: zUuid(),
  targetProjectId: zUuid(),
  targetFolderPath: folderPathSchema,
});
