import { scopeRequestSchema } from "@weaver/core/assistant/scopeSchema";
import {
  connectionCreateSchema,
  connectionUpdateSchema,
  toolBulkReviewSchema,
  toolFilterSchema,
} from "@weaver/core/externalMcp/schema";
import { zUuid } from "@weaver/core/security/uuid";
import { z } from "zod";

export const externalConnectionIdInput = z.object({ id: zUuid() });
export const externalConnectionListInput = z.object({
  cursor: z.string().max(2048).optional(),
  limit: z.number().int().min(1).max(100).default(25),
  search: z.string().max(120).optional(),
});
export const createExternalConnectionInput = connectionCreateSchema;
export const updateExternalConnectionInput = z.object({
  id: zUuid(),
  expectedRevision: z.number().int().positive(),
  patch: connectionUpdateSchema,
});
export const revisionExternalConnectionInput = z.object({
  id: zUuid(),
  expectedRevision: z.number().int().positive(),
});
export const externalToolsInput = toolFilterSchema.extend({
  cursor: z.string().max(2048).optional(),
  limit: z.number().int().min(1).max(100).default(25),
});
export const externalToolKeysInput = toolFilterSchema;
export const reviewExternalToolsInput = toolBulkReviewSchema;
export const externalAvailabilityInput = z.object({
  scope: scopeRequestSchema,
  conversationId: zUuid().optional(),
});
export const externalApprovalListInput = z.object({ runId: zUuid() });
export const externalApprovalInput = z.object({ id: zUuid() });
export const externalApprovalDecisionInput = z.object({
  id: zUuid(),
  decision: z.enum(["approve", "deny"]),
});

export const externalCallListInput = z.object({
  runId: zUuid(),
  after: zUuid().optional(),
});
