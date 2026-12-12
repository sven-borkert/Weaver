import { randomUUID } from "node:crypto";

import type {
  Prisma,
  PrismaClient,
  ProjectLogSettings,
} from "@weaver/db/client";
import type { ProjectRepoWriter } from "@weaver/git-store";

import { emitDiagnostic } from "../diagnostics/writer";
import { parseDocumentFile } from "../documents/frontmatter";
import {
  formatLogEntry,
  isValidLogDate,
  logDayFolder,
  logPageFileName,
  logPageTitle,
} from "../documents/log";
import { assertSafeSegments } from "../documents/paths";
import { parseDocumentBody } from "../editor/markdown";
import { CoreError } from "../errors";
import type { UserSecurityContext } from "../security/context";
import type { EncryptionKeyRing } from "../security/encryption";
import { assertOutsideTablesRoot } from "../tables/paths";
import { gitAuthorForContent } from "./contentAuthor";
import {
  repairDocumentProjectionInRepo,
  writeDocumentInRepo,
  type EnrichedActor,
} from "./documents";
import { listScopeDirsAt, stageFolderInRepo } from "./folders";
import { resolveLlmRoute } from "./llmRoutes";
import { notifyProjectContentChanged } from "./projectGitRemoteJobs";
import { assertProjectRole } from "./projectAccess";
import { correctLogEntry } from "./projectLogAi";
import {
  withExistingProjectRepoReader,
  withProjectRepo,
} from "./projectRepo";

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

type DayTarget = { documentId: string; path: string };

function parseEntryBody(markdown: string) {
  try {
    return parseDocumentBody(markdown);
  } catch {
    throw new CoreError(
      "BAD_REQUEST",
      "The update contains unsupported Markdown",
      { field: "text" },
    );
  }
}

async function ensureDayFolders(
  db: PrismaClient,
  repo: ProjectRepoWriter,
  projectId: string,
  folder: string[],
  actor: EnrichedActor,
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
    );
}

async function resolveDayTarget(
  db: PrismaClient,
  repo: ProjectRepoWriter,
  projectId: string,
  date: string,
  settings: ProjectLogSettings,
): Promise<DayTarget | null> {
  const row = await db.projectLogDay.findUnique({
    where: { projectId_date: { projectId, date } },
  });
  if (row) {
    const doc = await db.document.findFirst({
      where: { id: row.documentId, projectId },
      select: { id: true, path: true },
    });
    if (doc) return { documentId: doc.id, path: doc.path };
    const repaired = await repairDocumentProjectionInRepo(
      db,
      repo,
      projectId,
      row.documentId,
      row.documentPath,
    );
    if (repaired) return { documentId: repaired.id, path: repaired.path };
    await db.projectLogDay.deleteMany({ where: { id: row.id } });
  }

  const folder = logDayFolder(settings.folderPath, date, settings.yearMonth);
  const canonical = [...folder, logPageFileName(date)].join("/");
  const file = await repo.readCommittedFile(canonical);
  if (file) {
    try {
      const parsed = parseDocumentFile(file.content, "markdown");
      if (parsed.meta.title === logPageTitle(date)) {
        const doc = await db.document.findFirst({
          where: { id: parsed.meta.id, projectId },
          select: { id: true, path: true },
        });
        if (doc) return { documentId: doc.id, path: doc.path };
        const repaired = await repairDocumentProjectionInRepo(
          db,
          repo,
          projectId,
          parsed.meta.id,
          canonical,
        );
        if (repaired) return { documentId: repaired.id, path: repaired.path };
      }
    } catch {
      // An unreadable file at the canonical path is not adopted.
    }
  }

  const candidates = await db.document.findMany({
    where: { projectId, title: logPageTitle(date) },
    select: { id: true, path: true },
    orderBy: { path: "asc" },
  });
  const dir = folder.join("/");
  const prefix = dir === "" ? "" : `${dir}/`;
  const filename = new RegExp(`^log-${date}(?:-\\d+)?\\.md$`);
  for (const candidate of candidates) {
    if (!candidate.path.startsWith(prefix)) continue;
    if (!filename.test(candidate.path.slice(prefix.length))) continue;
    return { documentId: candidate.id, path: candidate.path };
  }
  return null;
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
  const settings = await db.projectLogSettings.findUnique({
    where: { projectId: input.projectId },
  });
  if (!settings?.enabled)
    throw new CoreError(
      "PRECONDITION_FAILED",
      "The log is not enabled for this project",
    );
  const text = input.text.trim();
  if (text.length === 0)
    throw new CoreError("BAD_REQUEST", "Enter an update", { field: "text" });
  if (text.length > 20_000)
    throw new CoreError("BAD_REQUEST", "The update is too long", {
      field: "text",
    });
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

  let entryText = text;
  let corrected = false;
  let correctionWarning = false;
  if (settings.correctWithAi) {
    const correction = await correctLogEntry(db, input.projectId, text, {
      ring: deps.ring,
      fetchImpl: deps.fetchImpl,
      signal: deps.signal,
    });
    entryText = correction.text;
    corrected = correction.corrected;
    correctionWarning = !correction.corrected;
  }

  const entry = formatLogEntry({
    text: entryText,
    localTime: input.localTime,
    authorName:
      actor.name?.trim() && actor.name.trim().length > 0
        ? actor.name.trim()
        : actor.email,
    timestamps: settings.timestamps,
    includeAuthor: settings.includeAuthor,
  });

  const written = await withProjectRepo(
    input.projectId,
    async (repo) => {
      const target = await resolveDayTarget(
        db,
        repo,
        input.projectId,
        input.localDate,
        settings,
      );
      let result;
      if (target) {
        const file = await repo.readCommittedFile(target.path);
        if (!file)
          throw new CoreError(
            "PRECONDITION_FAILED",
            "The log page is missing",
          );
        const parsed = parseDocumentFile(file.content, "markdown");
        const body = parsed.body.trimEnd();
        result = await writeDocumentInRepo(
          db,
          repo,
          input.projectId,
          {
            kind: "update",
            documentId: target.documentId,
            baseCommitSha: file.baseCommitSha,
            content: {
              kind: "markdown",
              contentJson: parseEntryBody(
                body.length > 0 ? `${body}\n\n${entry}\n` : `${entry}\n`,
              ),
            },
            changeSummary: "log entry",
          },
          actor,
          { operation: "update" },
        );
      } else {
        if (
          settings.folderPath !== "" &&
          !(await repo.fileExistsInWorktree(settings.folderPath))
        )
          throw new CoreError(
            "PRECONDITION_FAILED",
            "The log folder is missing; an Owner must choose a new one",
          );
        const folder = logDayFolder(
          settings.folderPath,
          input.localDate,
          settings.yearMonth,
        );
        await ensureDayFolders(db, repo, input.projectId, folder, actor);
        result = await writeDocumentInRepo(
          db,
          repo,
          input.projectId,
          {
            kind: "create",
            id: randomUUID(),
            folderPath: folder,
            title: logPageTitle(input.localDate),
            content: {
              kind: "markdown",
              contentJson: parseEntryBody(`${entry}\n`),
            },
            createdAt: new Date().toISOString(),
          },
          actor,
          { operation: "create" },
        );
      }
      await db.projectLogDay.upsert({
        where: {
          projectId_date: { projectId: input.projectId, date: input.localDate },
        },
        create: {
          projectId: input.projectId,
          date: input.localDate,
          documentId: result.id,
          documentPath: result.path,
        },
        update: { documentId: result.id, documentPath: result.path },
      });
      return result;
    },
    { db, actor, min: "Editor" },
  );

  void notifyProjectContentChanged(db, input.projectId);
  return {
    documentId: written.id,
    documentPath: written.path,
    title: written.title,
    date: input.localDate,
    corrected,
    correctionWarning,
  };
}
