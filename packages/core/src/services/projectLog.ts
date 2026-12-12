import type {
  Prisma,
  PrismaClient,
  ProjectLogSettings,
} from "@weaver/db/client";

import { emitDiagnostic } from "../diagnostics/writer";
import { assertSafeSegments } from "../documents/paths";
import { CoreError } from "../errors";
import type { UserSecurityContext } from "../security/context";
import { assertOutsideTablesRoot } from "../tables/paths";
import { resolveLlmRoute } from "./llmRoutes";
import { assertProjectRole } from "./projectAccess";
import { withExistingProjectRepoReader } from "./projectRepo";
import { listScopeDirsAt } from "./folders";

type Actor = UserSecurityContext;

export type ProjectLogSettingsView = {
  projectId: string;
  enabled: boolean;
  revision: number;
  folderPath: string;
  yearMonth: boolean;
  timestamps: boolean;
  includeAuthor: boolean;
  correctWithAi: boolean;
  enabledAt: Date | null;
  routeReady: boolean;
  folderExists: boolean;
};

export type EnableProjectLogInput = {
  projectId: string;
  expectedRevision: number;
  folderPath: string;
};

export type UpdateProjectLogInput = {
  projectId: string;
  expectedRevision: number;
  folderPath?: string;
  yearMonth?: boolean;
  timestamps?: boolean;
  includeAuthor?: boolean;
  correctWithAi?: boolean;
};

function sessionOnly(actor: Actor): void {
  if (
    (actor as { kind?: string }).kind !== "user" ||
    actor.authenticationMethod !== "session"
  )
    throw new CoreError("FORBIDDEN");
}

async function requireRole(
  db: PrismaClient | Prisma.TransactionClient,
  actor: Actor,
  projectId: string,
  role: "Owner" | "Maintainer",
  write: boolean,
): Promise<void> {
  sessionOnly(actor);
  await assertProjectRole(db, projectId, actor, role, {
    capability: write ? "content:write" : "content:read",
  });
}

function stale(): CoreError {
  return new CoreError(
    "CONFLICT",
    "Log settings changed. Reload before saving.",
    { reason: "STALE_REVISION" },
  );
}

async function guarded(
  db: PrismaClient | Prisma.TransactionClient,
  projectId: string,
  expectedRevision: number,
  data: Prisma.ProjectLogSettingsUncheckedUpdateManyInput,
): Promise<void> {
  const { count } = await db.projectLogSettings.updateMany({
    where: { projectId, revision: expectedRevision },
    data: { ...data, revision: { increment: 1 } },
  });
  if (count === 0) throw stale();
}

async function lockSettingsRow(
  tx: Prisma.TransactionClient,
  projectId: string,
): Promise<void> {
  await tx.$queryRaw`SELECT 1 FROM "ProjectLogSettings" WHERE "projectId" = ${projectId}::uuid FOR UPDATE`;
}

async function requireRow(
  db: PrismaClient | Prisma.TransactionClient,
  projectId: string,
  expectedRevision: number,
): Promise<ProjectLogSettings> {
  const row = await db.projectLogSettings.findUnique({ where: { projectId } });
  if (!row) throw new CoreError("NOT_FOUND", "The log has not been enabled");
  if (row.revision !== expectedRevision) throw stale();
  return row;
}

async function folderExists(
  projectId: string,
  folderPath: string,
): Promise<boolean> {
  if (folderPath === "") return true;
  const dirs = await withExistingProjectRepoReader(projectId, async (repo) => {
    const head = await repo.resolveHead();
    return listScopeDirsAt(repo, "documents", head);
  });
  return dirs?.includes(folderPath) === true;
}

async function assertLogFolder(
  projectId: string,
  folderPath: string,
): Promise<void> {
  if (folderPath === "") return;
  try {
    const segments = folderPath.split("/");
    assertSafeSegments(segments);
    assertOutsideTablesRoot(segments);
  } catch {
    throw new CoreError("BAD_REQUEST", "Choose a folder inside Documents", {
      field: "folderPath",
    });
  }
  if (!(await folderExists(projectId, folderPath)))
    throw new CoreError(
      "BAD_REQUEST",
      "The folder does not exist in Documents",
      { field: "folderPath" },
    );
}

async function currentView(
  db: PrismaClient,
  projectId: string,
): Promise<ProjectLogSettingsView> {
  const row = await db.projectLogSettings.findUnique({ where: { projectId } });
  const [route, exists] = await Promise.all([
    resolveLlmRoute(db, "assistant"),
    folderExists(projectId, row?.folderPath ?? ""),
  ]);
  return {
    projectId,
    enabled: row?.enabled ?? false,
    revision: row?.revision ?? 0,
    folderPath: row?.folderPath ?? "",
    yearMonth: row?.yearMonth ?? true,
    timestamps: row?.timestamps ?? true,
    includeAuthor: row?.includeAuthor ?? false,
    correctWithAi: row?.correctWithAi ?? false,
    enabledAt: row?.enabledAt ?? null,
    routeReady: route !== null,
    folderExists: exists,
  };
}

function changed(projectId: string, change: string, revision: number): void {
  emitDiagnostic({
    event: "log.settings.changed",
    message: "Project log settings changed",
    projectId,
    details: { change, revision },
  });
}

export async function getProjectLogSettings(
  db: PrismaClient,
  actor: Actor,
  projectId: string,
): Promise<ProjectLogSettingsView> {
  await requireRole(db, actor, projectId, "Maintainer", false);
  return currentView(db, projectId);
}

export async function enableProjectLog(
  db: PrismaClient,
  actor: Actor,
  input: EnableProjectLogInput,
): Promise<ProjectLogSettingsView> {
  await requireRole(db, actor, input.projectId, "Owner", true);
  await assertLogFolder(input.projectId, input.folderPath);
  const now = new Date();
  await db.$transaction(async (tx) => {
    await lockSettingsRow(tx, input.projectId);
    const existing = await tx.projectLogSettings.findUnique({
      where: { projectId: input.projectId },
    });
    if ((existing?.revision ?? 0) !== input.expectedRevision) throw stale();
    if (!existing) {
      try {
        await tx.projectLogSettings.create({
          data: {
            projectId: input.projectId,
            enabled: true,
            folderPath: input.folderPath,
            enabledById: actor.userId,
            enabledAt: now,
          },
        });
      } catch (error) {
        if ((error as { code?: string }).code === "P2002") throw stale();
        throw error;
      }
      return;
    }
    await guarded(tx, input.projectId, input.expectedRevision, {
      enabled: true,
      folderPath: input.folderPath,
      enabledById: actor.userId,
      enabledAt: now,
    });
  });
  const result = await currentView(db, input.projectId);
  changed(input.projectId, "enabled", result.revision);
  return result;
}

export async function updateProjectLogSettings(
  db: PrismaClient,
  actor: Actor,
  input: UpdateProjectLogInput,
): Promise<ProjectLogSettingsView> {
  await requireRole(db, actor, input.projectId, "Owner", true);
  if (
    input.folderPath === undefined &&
    input.yearMonth === undefined &&
    input.timestamps === undefined &&
    input.includeAuthor === undefined &&
    input.correctWithAi === undefined
  )
    throw new CoreError("BAD_REQUEST", "Nothing to update");
  const existing = await db.projectLogSettings.findUnique({
    where: { projectId: input.projectId },
  });
  if (!existing) throw new CoreError("NOT_FOUND", "The log has not been enabled");
  if (
    input.folderPath !== undefined &&
    input.folderPath !== existing.folderPath
  )
    await assertLogFolder(input.projectId, input.folderPath);
  await db.$transaction(async (tx) => {
    await lockSettingsRow(tx, input.projectId);
    await requireRow(tx, input.projectId, input.expectedRevision);
    await guarded(tx, input.projectId, input.expectedRevision, {
      ...(input.folderPath !== undefined
        ? { folderPath: input.folderPath }
        : {}),
      ...(input.yearMonth !== undefined ? { yearMonth: input.yearMonth } : {}),
      ...(input.timestamps !== undefined
        ? { timestamps: input.timestamps }
        : {}),
      ...(input.includeAuthor !== undefined
        ? { includeAuthor: input.includeAuthor }
        : {}),
      ...(input.correctWithAi !== undefined
        ? { correctWithAi: input.correctWithAi }
        : {}),
    });
  });
  const result = await currentView(db, input.projectId);
  changed(input.projectId, "settings", result.revision);
  return result;
}

export async function disableProjectLog(
  db: PrismaClient,
  actor: Actor,
  input: { projectId: string; expectedRevision: number },
): Promise<ProjectLogSettingsView> {
  await requireRole(db, actor, input.projectId, "Owner", true);
  await db.$transaction(async (tx) => {
    await lockSettingsRow(tx, input.projectId);
    await requireRow(tx, input.projectId, input.expectedRevision);
    await guarded(tx, input.projectId, input.expectedRevision, {
      enabled: false,
    });
  });
  const result = await currentView(db, input.projectId);
  changed(input.projectId, "disabled", result.revision);
  return result;
}
