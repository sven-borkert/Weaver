import { z } from "zod";
import {
  examDefinitionInputSchema,
  examAnswerInputSchema,
  examStatusSchema,
  attemptListStatusSchema,
  gradeAttemptInputSchema,
} from "@weaver/core/exams/schema";
import { zUuid } from "@weaver/core/security/uuid";
export const examIdInput = z.object({ examId: zUuid() });
export const attemptIdInput = z.object({ attemptId: zUuid() });
export const examListInput = z.object({
  projectId: zUuid(),
  status: examStatusSchema.optional(),
  limit: z.number().int().min(1).max(100).optional(),
  cursor: z.string().max(1000).optional(),
});
export const examCreateInput = examDefinitionInputSchema.safeExtend({
  projectId: zUuid(),
  status: z.enum(["draft", "published"]).optional(),
});
export const examUpdateInput = z
  .object(examDefinitionInputSchema.shape)
  .partial()
  .extend({
    instructions: z.string().max(20_000).optional(),
    examId: zUuid(),
    expectedRevision: z.number().int().min(1),
    status: examStatusSchema.optional(),
  });
export const attemptListInput = z.object({
  projectId: zUuid(),
  examId: zUuid().optional(),
  status: attemptListStatusSchema.optional(),
  cursor: z.string().max(600).optional(),
  limit: z.number().int().min(1).max(100).optional(),
});
export const examGradeInput = gradeAttemptInputSchema.extend({
  attemptId: zUuid(),
  expectedRevision: z.number().int().min(1),
});
export const saveAnswerInput = examAnswerInputSchema.extend({
  attemptId: zUuid(),
});
export const projectIdInput = z.object({ projectId: zUuid() });
