import { z } from "zod";
import type { KnowledgeJobName } from "./types";
import { zUuid } from "../security/uuid";

const source = {
  projectId: zUuid(),
  sourceCommitSha: z.string().regex(/^[a-f0-9]{40}$/),
  pathAtSha: z
    .string()
    .min(1)
    .max(4096)
    .refine(
      (path) =>
        !path.startsWith("/") &&
        !path.includes("\\") &&
        !path.split("/").some((part) => part === ".." || part === "." || !part),
    ),
};
const document = { ...source, documentId: zUuid() };
const generation = {
  projectId: zUuid(),
  generationId: zUuid(),
  configFingerprint: z.string().trim().min(1).max(256),
};
const schemas: Partial<Record<KnowledgeJobName, z.ZodType>> = {
  "artifact.notebook.prepare": z.strictObject({
    projectId: zUuid(),
    artifactId: zUuid(),
    contentDigest: z.string().regex(/^[a-f0-9]{64}$/),
  }),
  "document.search-sync": z.strictObject(document),
  "document.ai-enrich": z.strictObject({ ...document, ...generation }),
  "document.change-summary": z.strictObject({
    projectId: zUuid(),
    documentId: zUuid(),
    commitSha: source.sourceCommitSha,
    baseCommitSha: source.sourceCommitSha,
    pathAtSha: source.pathAtSha,
  }),
  "table.search-sync": z.strictObject({ ...source, tableId: zUuid() }),
  "content.delete": z.strictObject({
    projectId: zUuid(),
    sourceType: z.enum(["document", "table"]),
    sourceId: zUuid(),
    sourceCommitSha: source.sourceCommitSha,
  }),
  "project.reconcile": z.strictObject({
    projectId: zUuid(),
    repairDocumentIds: z.array(zUuid()).min(1).max(100).optional(),
  }),
  "project.git-rebuild": z.strictObject({
    projectId: zUuid(),
    kind: z.enum(["document", "table"]),
    token: zUuid(),
  }),
  "wiki.run": z.strictObject({ runId: zUuid() }),
  "project.generation-build": z.strictObject({
    ...generation,
    cursor: zUuid().optional(),
  }),
};

export function validKnowledgeJobPayload(
  name: KnowledgeJobName,
  data: unknown,
): boolean {
  return schemas[name]?.safeParse(data).success ?? true;
}
