import { z } from "zod";
import type { AppearancePatch } from "@weaver/core/appearance/metadata";
import { zUuid } from "@weaver/core/security/uuid";
import { folderPathSchema } from "./folder";

const projectId = zUuid();
const item = { projectId, id: zUuid() };
export const appearanceTarget = z.discriminatedUnion("kind", [
  z.object({ ...item, kind: z.literal("document") }).strict(),
  z.object({ ...item, kind: z.literal("table") }).strict(),
  z
    .object({
      projectId,
      kind: z.literal("folder"),
      scope: z.enum(["documents", "tables"]),
      path: folderPathSchema,
    })
    .strict(),
]);
export const getAppearanceInput = z.object({ target: appearanceTarget });
export const setAppearanceInput = getAppearanceInput.extend({
  expectedRevision: z.string().regex(/^[a-f0-9]{40}$/),
  patch: z.unknown().transform((value) => value as AppearancePatch),
});
