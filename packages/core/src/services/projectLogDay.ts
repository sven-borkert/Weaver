import type { PrismaClient } from "@weaver/db/client";
import type { ProjectRepoReader } from "@weaver/git-store";

import { captureError } from "../diagnostics/writer";
import { FrontmatterError, parseDocumentFile } from "../documents/frontmatter";
import { documentKindFromPath } from "../documents/kinds";
import { logPageFileName, logPageTitle } from "../documents/log";
import {
  repairDocumentProjectionInRepo,
  type DocumentResult,
} from "./documents";

type DayPage = {
  documentId: string;
  path: string;
  title: string;
  body: string;
  baseCommitSha: string;
};

async function readPage(
  repo: ProjectRepoReader,
  path: string,
): Promise<DayPage | null> {
  if (documentKindFromPath(path) !== "markdown") return null;
  const file = await repo.readCommittedFile(path);
  if (!file) return null;
  try {
    const { meta, body } = parseDocumentFile(file.content, "markdown");
    return {
      documentId: meta.id,
      path,
      title: meta.title,
      body,
      baseCommitSha: file.baseCommitSha,
    };
  } catch (error) {
    if (error instanceof FrontmatterError) return null;
    throw error;
  }
}

async function claimedByAnotherDate(
  db: PrismaClient,
  projectId: string,
  date: string,
  documentId: string,
) {
  // Keep the first association if older releases linked several dates to one page.
  const first = await db.projectLogDay.findFirst({
    where: { projectId, documentId },
    orderBy: [{ createdAt: "asc" }, { date: "asc" }],
    select: { date: true },
  });
  return first !== null && first.date !== date;
}

async function projectedPage(
  db: PrismaClient,
  repo: ProjectRepoReader,
  projectId: string,
  documentId: string,
  hintPath: string,
  candidate?: DayPage,
): Promise<DayPage | null> {
  const doc = await db.document.findFirst({
    where: { id: documentId, projectId },
    select: { path: true },
  });
  if (doc) {
    if (candidate?.path === doc.path) return candidate;
    const page = await readPage(repo, doc.path);
    if (page?.documentId === documentId) return page;
  }
  const repaired = await repairDocumentProjectionInRepo(
    db,
    repo,
    projectId,
    documentId,
    hintPath,
  );
  if (!repaired) {
    // Otherwise every append repeats the repair scan until a page is written.
    await db.projectLogDay.deleteMany({ where: { projectId, documentId } });
    return null;
  }
  if (candidate?.path === repaired.path) return candidate;
  const page = await readPage(repo, repaired.path);
  return page?.documentId === documentId ? page : null;
}

/** Resolve and record days under the same exclusive project lock as the document write. */
export async function resolveLogDay(
  db: PrismaClient,
  repo: ProjectRepoReader,
  projectId: string,
  date: string,
  folder: string[],
): Promise<DayPage | null> {
  const row = await db.projectLogDay.findUnique({
    where: { projectId_date: { projectId, date } },
  });
  if (
    row &&
    !(await claimedByAnotherDate(db, projectId, date, row.documentId))
  ) {
    const page = await projectedPage(
      db,
      repo,
      projectId,
      row.documentId,
      row.documentPath,
    );
    if (page) return page;
  }

  const canonical = [...folder, logPageFileName(date)].join("/");
  const prefix = folder.length ? `${folder.join("/")}/` : "";
  const suffixed = new RegExp(`^log-${date}-\\d+\\.md$`);
  const paths = (await repo.listTrackedFiles())
    .filter(
      (path) =>
        path.startsWith(prefix) && suffixed.test(path.slice(prefix.length)),
    )
    .sort((a, b) => a.localeCompare(b, "en", { numeric: true }));
  for (const path of [canonical, ...paths]) {
    const page = await readPage(repo, path);
    if (page?.title !== logPageTitle(date)) continue;
    if (await claimedByAnotherDate(db, projectId, date, page.documentId))
      continue;
    const target = await projectedPage(
      db,
      repo,
      projectId,
      page.documentId,
      path,
      page,
    );
    if (target?.path === path) return target;
  }
  return null;
}

export async function recordLogDay(
  db: PrismaClient,
  projectId: string,
  date: string,
  result: DocumentResult,
): Promise<void> {
  const page = { documentId: result.id, documentPath: result.path };
  try {
    await db.projectLogDay.upsert({
      where: { projectId_date: { projectId, date } },
      create: { projectId, date, ...page },
      update: page,
    });
  } catch (error) {
    // The entry is committed. A retry would append it twice.
    captureError({
      event: "content.projection.failed",
      message: "Failed to record the log day after a Git commit",
      projectId,
      documentId: result.id,
      details: { kind: "projectLogDay", headCommitSha: result.headCommitSha },
      error,
    });
  }
}
