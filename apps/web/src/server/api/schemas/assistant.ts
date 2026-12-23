import { z } from "zod";
import { scopeRequestSchema } from "@weaver/core/assistant/scope";
import { zUuid } from "@weaver/core/security/uuid";

export const conversationIdInput = z.object({ conversationId: zUuid() });
export const listScopeFoldersInput = z.object({ projectId: zUuid() });
export const listCitationsInput = conversationIdInput.extend({
  messageId: zUuid().optional(),
});
export const getConversationInput = conversationIdInput.extend({
  beforePosition: z.number().int().min(0).max(2_147_483_647).optional(),
});
export const runIdInput = z.object({ runId: zUuid() });
export const proposalIdInput = z.object({ proposalId: zUuid() });
export const listConversationsInput = z.object({
  cursor: zUuid().optional(),
  limit: z.number().int().min(1).max(100).optional(),
});
export const createConversationInput = z.object({
  title: z.string().max(200).optional(),
  pinnedProjectId: zUuid().nullish(),
});
// 400 chars at the transport so the service's 200-char BAD_REQUEST (with
// details.field = "title") is what the form sees, not a Zod shape error.
export const renameConversationInput = conversationIdInput.extend({
  title: z.string().max(400),
});
export const pinConversationInput = conversationIdInput.extend({
  projectId: zUuid().nullable(),
});
export const setAutoApproveChangesInput = conversationIdInput.extend({
  enabled: z.boolean(),
});
export const sendMessageInput = conversationIdInput.extend({
  text: z.string().min(1).max(32_000),
  scope: scopeRequestSchema,
});
export const runEventsInput = runIdInput.extend({
  after: z.number().int().min(-1).max(2_147_483_647),
  limit: z.number().int().min(1).max(500).optional(),
});
