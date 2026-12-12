import { randomUUID } from "node:crypto";

import type { JSONContent } from "@tiptap/core";
import type {
  Prisma,
  PrismaClient,
  ProjectLogSettings,
} from "@weaver/db/client";
import { openProjectRepo, type ProjectRepoWriter } from "@weaver/git-store";

import { emitDiagnostic } from "../diagnostics/writer";
import {
  isValidLogDate,
  logDayFolder,
  logPageTitle,
  normalizeLogText,
} from "../documents/log";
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
import { withProjectRepo } from "./projectRepo";
import { untrackedFolderExists } from "./untrackedDocuments";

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

const SETTINGS_LOCK_MS = 10_000;

/** Membership changes and merging pulls can hold the locks this waits for. */
async function settingsTransaction<T>(
  db: PrismaClient,
  fn: (tx: Prisma.TransactionClient) => Promise<T>,
): Promise<T> {
  try {
    return await db.$transaction(fn, {
      maxWait: SETTINGS_LOCK_MS,
      timeout: 3 * SETTINGS_LOCK_MS,
    });
  } catch (error) {
    const { code, meta } = (error ?? {}) as {
      code?: string;
      meta?: { driverAdapterError?: { cause?: { originalCode?: string } } };
    };
    if (
      code === "P2028" ||
      meta?.driverAdapterError?.cause?.originalCode === "55P03"
    )
      throw new CoreError(
        "CONFLICT",
        "The project is busy. Wait a moment and try again.",
        { retryable: true, reason: "BUSY" },
      );
    throw error;
  }
}

async function lockSettingsForOwner(
  tx: Prisma.TransactionClient,
  actor: Actor,
  projectId: string,
): Promise<void> {
  await tx.$queryRaw`SELECT set_config('lock_timeout', ${String(SETTINGS_LOCK_MS)}, true)`;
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

/** Committed folders, read without the project lock. */
async function trackedFolders(projectId: string): Promise<string[]> {
  const repo = await openProjectRepo(projectId);
  return repo
    ? listScopeDirsAt(repo, "documents", await repo.resolveHead())
    : [];
}

async function folderExists(
  projectId: string,
  folderPath: string,
): Promise<boolean> {
  return (
    folderPath === "" || (await trackedFolders(projectId)).includes(folderPath)
  );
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
  await settingsTransaction(db, async (tx) => {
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
  changed(input.projectId, "enabled", input.expectedRevision + 1);
  return currentView(db, input.projectId);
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
  const updated = await settingsTransaction(db, async (tx) => {
    await lockSettingsForOwner(tx, actor, input.projectId);
    const row = await requireRow(tx, input.projectId, input.expectedRevision);
    const folderPath = input.folderPath ?? row.folderPath;
    const yearMonth = input.yearMonth ?? row.yearMonth;
    if (folderPath !== row.folderPath || yearMonth !== row.yearMonth)
      assertLogFolderDepth(folderPath, yearMonth);
    const next = {
      folderPath,
      yearMonth,
      timestamps: input.timestamps ?? row.timestamps,
      includeAuthor: input.includeAuthor ?? row.includeAuthor,
      correctWithAi: input.correctWithAi ?? row.correctWithAi,
    };
    // A new revision would stop appends in flight and drafts of other Owners.
    if (
      (Object.keys(next) as (keyof typeof next)[]).every(
        (key) => next[key] === row[key],
      )
    )
      return false;
    await guarded(tx, input.projectId, input.expectedRevision, next);
    return true;
  });
  if (updated) changed(input.projectId, "settings", input.expectedRevision + 1);
  return currentView(db, input.projectId);
}

export async function disableProjectLog(
  db: PrismaClient,
  actor: Actor,
  input: { projectId: string; expectedRevision: number },
): Promise<ProjectLogSettingsView> {
  await requireRole(db, actor, input.projectId, "Owner", true);
  await settingsTransaction(db, async (tx) => {
    await lockSettingsForOwner(tx, actor, input.projectId);
    await requireRow(tx, input.projectId, input.expectedRevision);
    await guarded(tx, input.projectId, input.expectedRevision, {
      enabled: false,
    });
  });
  changed(input.projectId, "disabled", input.expectedRevision + 1);
  return currentView(db, input.projectId);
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

function missingLogFolder(): CoreError {
  return new CoreError(
    "PRECONDITION_FAILED",
    "The log folder is missing; an Owner must choose a new one",
  );
}

async function assertFolderNotOutsideGit(
  db: PrismaClient,
  projectId: string,
  segments: string[],
): Promise<void> {
  if (await untrackedFolderExists(db, projectId, segments))
    throw new CoreError(
      "PRECONDITION_FAILED",
      `The log needs the folder "${segments.join("/")}", but a folder kept out of Git has that name. Rename that folder, or ask an Owner to change the log's folder settings.`,
    );
}

/** Refuses a day that cannot get a page, before a correction is paid for. */
async function assertDayFolderAvailable(
  db: PrismaClient,
  settings: ProjectLogSettings,
  date: string,
): Promise<void> {
  const { projectId, folderPath, yearMonth } = settings;
  const row = await db.projectLogDay.findUnique({
    where: { projectId_date: { projectId, date } },
    select: { id: true },
  });
  if (row) return;
  const tracked = new Set(await trackedFolders(projectId));
  if (folderPath && !tracked.has(folderPath)) throw missingLogFolder();
  const folder = logDayFolder(folderPath, date, yearMonth);
  for (let length = 1; length <= folder.length; length++) {
    const segments = folder.slice(0, length);
    if (!tracked.has(segments.join("/")))
      await assertFolderNotOutsideGit(db, projectId, segments);
  }
}

// Both lists would read back as one, renumbering the new entry.
function needsDivider(
  last: JSONContent | undefined,
  first: JSONContent | undefined,
): boolean {
  const lists = ["bulletList", "taskList", "orderedList"];
  return (
    lists.includes(last?.type ?? "") &&
    lists.includes(first?.type ?? "") &&
    (last?.type === "orderedList") === (first?.type === "orderedList")
  );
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
    await assertFolderNotOutsideGit(db, projectId, segments);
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
    fetchImpl: typeof fetch;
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
    text: normalizeLogText(input.text),
    localTime: input.localTime,
    authorName: documentAuthorForContent(actor).name,
    timestamps: settings.timestamps,
    includeAuthor: settings.includeAuthor,
  };
  const original = parseLogEntry(entry);
  const checkRequest = async () => {
    // The browser keeps the draft after a lost connection, so saving here would duplicate it.
    if (deps.signal?.aborted)
      throw new CoreError(
        "CONFLICT",
        "The request was cancelled before the entry was saved",
      );
    await enabledSettings(db, projectId, settings.revision);
  };
  if (settings.correctWithAi)
    await assertDayFolderAvailable(db, settings, localDate);
  const correction = settings.correctWithAi
    ? await correctLogEntry(db, projectId, entry.text, deps)
    : null;
  if (correction) await checkRequest();

  const { written, corrected } = await withProjectRepo(
    projectId,
    async (repo) => {
      await checkRequest();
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
          throw missingLogFolder();
        await ensureDayFolders(
          db,
          repo,
          projectId,
          folder,
          actor,
          checkRequest,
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
                content: [
                  ...previous,
                  ...(needsDivider(previous.at(-1), blocks.content?.[0])
                    ? [{ type: "horizontalRule" }]
                    : []),
                  ...(blocks.content ?? []),
                ],
              },
              ...(target && {
                preserve: { body: target.body, blocks: previous.length },
              }),
            },
          },
          actor,
          {
            operation: request.kind,
            beforeCommit: async () => {
              committing = true;
              await checkRequest();
            },
          },
        );

      let corrected = correction?.corrected ?? false;
      let written;
      try {
        const blocks = correction?.corrected
          ? parseLogEntry({ ...entry, text: correction.text })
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
