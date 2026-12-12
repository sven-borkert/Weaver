import * as projectLog from "@weaver/core/services/projectLog";
import {
  enableProjectLogInput,
  logProjectInput,
  logRevisionInput,
  updateProjectLogSettingsInput,
} from "~/server/api/schemas/log";
import { authedProcedure, createTRPCRouter } from "~/server/api/trpc";

export const logRouter = createTRPCRouter({
  settings: authedProcedure
    .input(logProjectInput)
    .query(({ ctx, input }) =>
      projectLog.getProjectLogSettings(ctx.db, ctx.security, input.projectId),
    ),
  enable: authedProcedure
    .input(enableProjectLogInput)
    .mutation(({ ctx, input }) =>
      projectLog.enableProjectLog(ctx.db, ctx.security, input),
    ),
  update: authedProcedure
    .input(updateProjectLogSettingsInput)
    .mutation(({ ctx, input }) =>
      projectLog.updateProjectLogSettings(ctx.db, ctx.security, input),
    ),
  disable: authedProcedure
    .input(logRevisionInput)
    .mutation(({ ctx, input }) =>
      projectLog.disableProjectLog(ctx.db, ctx.security, input),
    ),
});
