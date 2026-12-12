import { randomUUID } from "node:crypto";

import type { JSONContent } from "@tiptap/core";
import type {
  Prisma,
  PrismaClient,
  ProjectLogSettings,
} from "@weaver/db/client";
import type { ProjectRepoWriter } from "@weaver/git-store";

import { emitDiagnostic } from "../diagnostics/writer";
import { isValidLogDate, logDayFolder, logPageTitle } from "../documents/log";
import { parseLogEntry } from "../documents/logEntry";
import { assertSafeSegments, MAX_FOLDER_DEPTH } from "../documents/paths";
import { parseDocumentBody } from "../editor/markdown";
import { CoreError, isCoreError } from "../errors";
import type { UserSecurityContext } from "../security/context";
import type { EncryptionKeyRing } from "../security/encryption";
import { assertOutsideTablesRoot } from "../tables/paths";
import { documentAuthorForContent, gitAuthorForContent } from "./contentAuthor";
import { writeDocumentInRepo, type EnrichedActor } from "./documents";
import { listScopeDirsAt, stageFolderInRepo } from "./folders";
import { resolveLlmRoute } from "./llmRoutes";
import { notifyProjectContentChanged } from "./projectGitRemoteJobs";
import { assertProjectRole } from "./projectAccess";
import { correctLogEntry } from "./projectLogAi";
import { recordLogDay, resolveLogDay } from "./projectLogDay";
import { lockProjectMembershipWrites } from "./projectMembers";
import { withExistingProjectRepoReader, withProjectRepo } from "./projectRepo";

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

async function lockSettingsForOwner(
  tx: Prisma.TransactionClient,
  actor: Actor,
  projectId: string,
): Promise<void> {
  await lockProjectMembershipWrites(tx, projectId.toLowerCase());
  await tx.$queryRaw`SELECT 1 FROM "ProjectLogSettings" WHERE "projectId" = ${projectId}::uuid FOR UPDATE`;
  await requireRole(tx, actor, projectId, "Owner", true);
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

function assertLogFolderDepth(folderPath: string, yearMonth: boolean): void {
  if (!yearMonth || !folderPath) return;
  const maxDepth = MAX_FOLDER_DEPTH - 2;
  if (folderPath.split("/").length > maxDepth)
    throw new CoreError(
      "BAD_REQUEST",
      `Choose a folder at most ${maxDepth} levels deep to leave room for the year and month`,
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
    await lockSettingsForOwner(tx, actor, input.projectId);
    const existing = await tx.projectLogSettings.findUnique({
      where: { projectId: input.projectId },
    });
    if ((existing?.revision ?? 0) !== input.expectedRevision) throw stale();
    assertLogFolderDepth(input.folderPath, existing?.yearMonth ?? true);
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
  if (!existing)
    throw new CoreError("NOT_FOUND", "The log has not been enabled");
  if (
    input.folderPath !== undefined &&
    input.folderPath !== existing.folderPath
  )
    await assertLogFolder(input.projectId, input.folderPath);
  await db.$transaction(async (tx) => {
    await lockSettingsForOwner(tx, actor, input.projectId);
    const row = await requireRow(tx, input.projectId, input.expectedRevision);
    const folderPath = input.folderPath ?? row.folderPath;
    const yearMonth = input.yearMonth ?? row.yearMonth;
    if (folderPath !== row.folderPath || yearMonth !== row.yearMonth)
      assertLogFolderDepth(folderPath, yearMonth);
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
    await lockSettingsForOwner(tx, actor, input.projectId);
    await requireRow(tx, input.projectId, input.expectedRevision);
    await guarded(tx, input.projectId, input.expectedRevision, {
      enabled: false,
    });
  });
  const result = await currentView(db, input.projectId);
  changed(input.projectId, "disabled", result.revision);
  return result;
}

export type ProjectLogAppendInput = {
  projectId: string;
  text: string;
  localDate: string;
  localTime: string;
};

export type ProjectLogAppendResult = {
  documentId: string;
  documentPath: string;
  title: string;
  date: string;
  corrected: boolean;
  correctionWarning: boolean;
};

async function enabledSettings(
  db: PrismaClient,
  projectId: string,
  expectedRevision?: number,
): Promise<ProjectLogSettings> {
  const settings = await db.projectLogSettings.findUnique({
    where: { projectId },
  });
  if (!settings?.enabled)
    throw new CoreError(
      "PRECONDITION_FAILED",
      "The log is not enabled for this project",
    );
  if (expectedRevision !== undefined && expectedRevision !== settings.revision)
    throw new CoreError(
      "CONFLICT",
      "Log settings changed. Review them before submitting again.",
      {
        reason: "STALE_REVISION",
      },
    );
  return settings;
}

async function ensureDayFolders(
  db: PrismaClient,
  repo: ProjectRepoWriter,
  projectId: string,
  folder: string[],
  actor: EnrichedActor,
  beforeCommit: () => Promise<void>,
): Promise<void> {
  if (folder.length === 0) return;
  let created = false;
  for (let i = 0; i < folder.length; i++) {
    const segments = folder.slice(0, i + 1);
    if (await repo.fileExistsInWorktree(segments.join("/"))) continue;
    await stageFolderInRepo(
      db,
      repo,
      projectId,
      { segments, name: segments.at(-1)! },
      actor,
      "documents",
    );
    created = true;
  }
  if (created)
    await repo.commitAll(
      `create: ${folder.join("/")}/`,
      gitAuthorForContent(actor),
      { beforeCommit },
    );
}

export async function appendProjectLogEntry(
  db: PrismaClient,
  input: ProjectLogAppendInput,
  actor: EnrichedActor,
  deps: {
    ring: EncryptionKeyRing | null;
    fetchImpl?: typeof fetch;
    signal?: AbortSignal;
  },
): Promise<ProjectLogAppendResult> {
  await assertProjectRole(db, input.projectId, actor, "Editor", {
    capability: "content:write",
  });
  const { projectId, localDate } = input;
  const settings = await enabledSettings(db, projectId);
  if (!isValidLogDate(input.localDate, new Date()))
    throw new CoreError(
      "BAD_REQUEST",
      "Choose a date within one day of today",
      { field: "localDate" },
    );
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(input.localTime))
    throw new CoreError("BAD_REQUEST", "Enter a valid local time", {
      field: "localTime",
    });

  const entry = {
    text: input.text.trim(),
    localTime: input.localTime,
    authorName: documentAuthorForContent(actor).name,
    timestamps: settings.timestamps,
    includeAuthor: settings.includeAuthor,
  };
  const original = parseLogEntry(entry);
  const correction = settings.correctWithAi
    ? await correctLogEntry(db, projectId, entry.text, deps)
    : null;
  const checkSettings = async () => {
    await enabledSettings(db, projectId, settings.revision);
  };

  const { written, corrected } = await withProjectRepo(
    projectId,
    async (repo) => {
      await checkSettings();
      const folder = logDayFolder(
        settings.folderPath,
        localDate,
        settings.yearMonth,
      );
      const target = await resolveLogDay(
        db,
        repo,
        projectId,
        localDate,
        folder,
      );
      if (!target) {
        if (
          settings.folderPath &&
          !(await repo.fileExistsInWorktree(settings.folderPath))
        )
          throw new CoreError(
            "PRECONDITION_FAILED",
            "The log folder is missing; an Owner must choose a new one",
          );
        await ensureDayFolders(
          db,
          repo,
          projectId,
          folder,
          actor,
          checkSettings,
        );
      }

      const previous = target
        ? (parseDocumentBody(target.body).content ?? [])
        : [];
      const request = target
        ? {
            kind: "update" as const,
            documentId: target.documentId,
            baseCommitSha: target.baseCommitSha,
            changeSummary: "log entry",
          }
        : {
            kind: "create" as const,
            id: randomUUID(),
            folderPath: folder,
            title: logPageTitle(localDate),
            createdAt: new Date().toISOString(),
          };
      let committing = false;
      const write = (blocks: JSONContent) =>
        writeDocumentInRepo(
          db,
          repo,
          projectId,
          {
            ...request,
            content: {
              kind: "markdown",
              contentJson: {
                type: "doc",
                content: [...previous, ...(blocks.content ?? [])],
              },
            },
          },
          actor,
          {
            operation: request.kind,
            beforeCommit: async () => {
              committing = true;
              await checkSettings();
            },
          },
        );

      let corrected = correction?.corrected ?? false;
      let written;
      try {
        const blocks = correction?.corrected
          ? parseLogEntry(
              { ...entry, text: correction.text },
              { allowLiteralFallback: false },
            )
          : original;
        written = await write(blocks);
      } catch (error) {
        // Only a rejected correction may fall back, never a possibly published write.
        if (
          !corrected ||
          committing ||
          !isCoreError(error) ||
          error.code !== "BAD_REQUEST"
        )
          throw error;
        corrected = false;
        written = await write(original);
      }
      await recordLogDay(db, projectId, localDate, written);
      return { written, corrected };
    },
    { db, actor, min: "Editor" },
  );

  void notifyProjectContentChanged(db, projectId);
  return {
    documentId: written.id,
    documentPath: written.path,
    title: written.title,
    date: localDate,
    corrected,
    correctionWarning: settings.correctWithAi && !corrected,
  };
}
