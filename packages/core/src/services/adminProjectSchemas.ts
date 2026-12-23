import { z } from "zod";
import { zUuid } from "../security/uuid";

export const listAdminProjectsInput = z.object({
  search: z.string().trim().max(200).optional(),
  limit: z.number().int().min(1).max(200).optional(),
  cursor: z.string().max(2048).optional(),
});

export const adminProjectIdInput = z.object({ projectId: zUuid() });
