import { z } from "zod";
import { zUuid } from "@weaver/core/security/uuid";

export const knowledgeProjectInput = z.object({
  projectId: zUuid(),
});

export const knowledgeDocumentInput = knowledgeProjectInput.extend({
  documentId: zUuid(),
});

export const knowledgeRetryInput = knowledgeProjectInput.extend({
  cursor: z
    .object({
      generationId: zUuid(),
      documentId: zUuid(),
    })
    .optional(),
});
