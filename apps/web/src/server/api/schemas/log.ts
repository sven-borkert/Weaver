import {
  MAX_LOG_ENTRY_CHARS,
  normalizeLogText,
} from "@weaver/core/documents/log";
import { zUuid } from "@weaver/core/security/uuid";
import { z } from "zod";

export const logProjectInput = z.object({ projectId: zUuid() });

export const logRevisionInput = logProjectInput.extend({
  expectedRevision: z.number().int().min(0),
});

export const enableProjectLogInput = logRevisionInput.extend({
  folderPath: z.string().max(1000),
});

export const updateProjectLogSettingsInput = logRevisionInput
  .extend({
    folderPath: z.string().max(1000).optional(),
    yearMonth: z.boolean().optional(),
    timestamps: z.boolean().optional(),
    includeAuthor: z.boolean().optional(),
    correctWithAi: z.boolean().optional(),
  })
  .refine(
    (value) =>
      value.folderPath !== undefined ||
      value.yearMonth !== undefined ||
      value.timestamps !== undefined ||
      value.includeAuthor !== undefined ||
      value.correctWithAi !== undefined,
    { message: "Nothing to update" },
  );

export const logAppendInput = z.object({
  projectId: zUuid(),
  text: z
    .string()
    .transform(normalizeLogText)
    .pipe(z.string().min(1).max(MAX_LOG_ENTRY_CHARS)),
  localDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  localTime: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/),
});
