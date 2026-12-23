import { validateDocumentContent } from "@weaver/core/editor/markdown";
import { documentTitleSchema } from "@weaver/core/documents/title";
import { DOCUMENT_KIND_NAMES } from "@weaver/core/documents/kinds";
import {
  MAX_DOCUMENT_ASSISTANT_CONTEXT_CHARS,
  MAX_DOCUMENT_ASSISTANT_SELECTION_CHARS,
  MAX_DOCUMENT_ASSISTANT_TURN_CHARS,
  MAX_DOCUMENT_ASSISTANT_TURNS,
  MAX_DOCUMENT_GENERATION_INSTRUCTION_CHARS,
  MAX_MARKDOWN_CHARS,
} from "@weaver/core/documents/limits";
import { zUuid } from "@weaver/core/security/uuid";
import { wikiPagePropertiesInputSchema } from "@weaver/core/wiki/properties";
import { z } from "zod";
import { isSingleLineChangeSummary } from "~/lib/documents/change-summary";
import { folderPathSchema } from "./folder";

const title = documentTitleSchema;

// The validator's own reason (e.g. merged cells) is what the editor shows on a failed save.
const contentJson = z.unknown().superRefine((content, ctx) => {
  try {
    validateDocumentContent(content);
  } catch (error) {
    ctx.addIssue({
      code: "custom",
      message:
        error instanceof Error && error.message
          ? error.message
          : "invalid document content",
    });
  }
});

const changeSummary = z
  .string()
  .refine(isSingleLineChangeSummary, {
    message: "changeSummary must be a single line",
  })
  .trim()
  .min(1)
  .max(120);

// A 2 MB document cannot contain 25,000 minimal serialized UUID crossrefs.
export const RESOLVE_REFS_MAX_IDS = 25_000;

export const documentIdInput = z.object({
  projectId: zUuid(),
  documentId: zUuid(),
});

/** The revision is required for documents kept out of Git, which have no history to recover from. */
export const deleteDocumentInput = documentIdInput.extend({
  expectedHeadCommitSha: z
    .string()
    .regex(/^[0-9a-f]{40}$/)
    .optional(),
});

export const generateDocumentContentInput = documentIdInput.extend({
  instruction: z
    .string()
    .trim()
    .min(1)
    .max(MAX_DOCUMENT_GENERATION_INSTRUCTION_CHARS),
  /** The editor's draft text around and inside the selection. */
  context: z
    .object({
      before: z.string().max(MAX_DOCUMENT_ASSISTANT_CONTEXT_CHARS),
      selection: z.string().max(MAX_DOCUMENT_ASSISTANT_SELECTION_CHARS),
      after: z.string().max(MAX_DOCUMENT_ASSISTANT_CONTEXT_CHARS),
    })
    .optional(),
  /** Earlier messages of this conversation, oldest first. */
  history: z
    .array(
      z.object({
        role: z.enum(["user", "assistant"]),
        text: z.string().max(MAX_DOCUMENT_ASSISTANT_TURN_CHARS),
      }),
    )
    .max(MAX_DOCUMENT_ASSISTANT_TURNS)
    .optional(),
});

export const rebuildIndexInput = z.object({
  projectId: zUuid(),
});

export const createDocumentInput = z.object({
  projectId: zUuid(),
  folderPath: folderPathSchema,
  title,
  contentJson,
  properties: wikiPagePropertiesInputSchema.optional(),
  /** Keep the document out of Git (Git-ignored). */
  untracked: z.boolean().optional(),
});

export const updateDocumentInput = z.object({
  projectId: zUuid(),
  documentId: zUuid(),
  baseCommitSha: z.string().regex(/^[0-9a-f]{40}$/),
  title: title.optional(),
  content: z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("markdown"), contentJson }),
    z.object({
      kind: z.literal("python"),
      text: z.string().max(MAX_MARKDOWN_CHARS),
    }),
  ]),
  changeSummary: changeSummary.optional(),
  properties: wikiPagePropertiesInputSchema.optional(),
});

export const setPropertiesInput = z.object({
  projectId: zUuid(),
  documentId: zUuid(),
  expectedHeadCommitSha: z.string().regex(/^[0-9a-f]{40}$/),
  properties: wikiPagePropertiesInputSchema,
});

export const importFileInput = z.object({
  projectId: zUuid(),
  folderPath: folderPathSchema,
  fileName: z.string().trim().min(1).max(255),
  text: z.string().max(MAX_MARKDOWN_CHARS),
});

export const moveDocumentInput = z.object({
  projectId: zUuid(),
  documentId: zUuid(),
  folderPath: folderPathSchema,
});

export const historyInput = z.object({
  projectId: zUuid(),
  documentId: zUuid(),
  offset: z.number().int().min(0).max(1000).default(0),
  limit: z.number().int().min(1).max(100).default(20),
});

export const diffInput = z.object({
  projectId: zUuid(),
  documentId: zUuid(),
  fromSha: z.string().regex(/^[0-9a-f]{40}$/),
  toSha: z.string().regex(/^[0-9a-f]{40}$/),
});

export const restoreInput = z.object({
  projectId: zUuid(),
  documentId: zUuid(),
  sha: z.string().regex(/^[0-9a-f]{40}$/),
  expectedHeadCommitSha: z.string().regex(/^[0-9a-f]{40}$/),
});

export const resolveRefsInput = z.object({
  projectId: zUuid(),
  ids: z.array(zUuid()).max(RESOLVE_REFS_MAX_IDS),
});

export const listDocumentsInput = z.object({
  projectId: zUuid(),
  folderPath: folderPathSchema.optional(),
  page: z.number().int().min(1).default(1),
  pageSize: z.number().int().min(0).max(200).default(50),
  search: z
    .string()
    .trim()
    .max(200)
    .describe("Case-insensitive document title substring")
    .optional(),
  type: z.string().trim().min(1).max(40).optional(),
  kind: z.enum(DOCUMENT_KIND_NAMES).optional(),
  tag: z.string().trim().min(1).max(40).optional(),
  includeSummary: z.boolean().default(false),
  sort: z
    .enum(["title", "lastEditedAt", "createdAt", "updatedAt"])
    .default("lastEditedAt"),
  dir: z.enum(["asc", "desc"]).default("desc"),
});

export const pageIndexInput = z.object({
  projectId: zUuid(),
  cursor: z.string().max(1000).optional(),
  limit: z.number().int().min(1).max(50).default(50),
});

export const documentBacklinksInput = documentIdInput.extend({
  cursor: zUuid().optional(),
  limit: z.number().int().min(1).max(100).default(50),
});
