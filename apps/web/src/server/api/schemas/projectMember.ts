import { z } from "zod";
import { zUuid } from "@weaver/core/security/uuid";

export const projectRoleEnum = z.enum([
  "Owner",
  "Maintainer",
  "Editor",
  "Viewer",
]);

export const listMembersInput = z.object({ projectId: zUuid() });

export const addMemberInput = z.object({
  projectId: zUuid(),
  // Better Auth stores emails lowercased; normalise so lookups match.
  email: z.string().trim().toLowerCase().pipe(z.email()),
  role: projectRoleEnum,
});

export const updateMemberRoleInput = z.object({
  projectId: zUuid(),
  userId: zUuid(),
  role: projectRoleEnum,
});

export const removeMemberInput = z.object({
  projectId: zUuid(),
  userId: zUuid(),
});

export const setTrainingRoleInput = z.object({
  projectId: zUuid(),
  userId: zUuid(),
  role: z.enum(["trainer", "trainee"]).nullable(),
});
