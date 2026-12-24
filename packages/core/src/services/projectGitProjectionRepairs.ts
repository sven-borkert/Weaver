import { Prisma, type PrismaClient } from "@weaver/db/client";
import type { ProjectRepoReader } from "@weaver/git-store";
import { captureError } from "../diagnostics/writer";
import { requestKnowledgeJob, type JobQueue } from "../jobs/queue";
import {
  knowledgeJobSendOptions,
  type KnowledgeJobPayloads,
} from "../jobs/types";
import { toOrganizationRole } from "../roles";
import { createSessionSecurityContext } from "../security/context";
import { rebuildIndex } from "./documents";
import { rebuildTableIndex } from "./tables";
import { notDeleted } from "./projectAccess";
import { followPulledTree, type BeforePublish } from "./projectGitRemoteMerge";
import { lockProjectMembershipWrites } from "./projectMembers";
import { withExistingProjectRepoReader } from "./projectRepo";

const JOB = "project.git-rebuild";
type Repair = KnowledgeJobPayloads[typeof JOB];
const KINDS = ["document", "table"] as const;
const tokenFields = {
  document: "gitDocumentRepairToken",
  table: "gitTableRepairToken",
} as const;

export async function markProjectGitProjectionRepairs(
  db: PrismaClient,
  projectId: string,
  fence: { id: string; revision: number; leaseToken: string },
): Promise<boolean> {
  // Commit the repair intent independently of the pull's outcome transaction.
  const updated = await db.$executeRaw`
    UPDATE "Project"
    SET "gitDocumentRepairToken" = ${fence.leaseToken}::uuid,
        "gitTableRepairToken" = ${fence.leaseToken}::uuid
    WHERE "id" = ${projectId}::uuid AND "deletedAt" IS NULL
      AND EXISTS (
        SELECT 1 FROM "ProjectGitRemote"
        WHERE "id" = ${fence.id}::uuid AND "revision" = ${fence.revision}
          AND "leaseToken" = ${fence.leaseToken}::uuid
      )
  `;
  return updated === 1;
}

/** Longest wait for the project row; its holder may itself wait for the pull. */
const PENDING_LOCK_MS = 5_000;

/** Commits what a pull is about to publish, apart from its outcome transaction:
 * whatever happens to that one, no push starts until the pull is settled. */
export async function recordPendingGitPull(
  db: PrismaClient,
  projectId: string,
  leaseToken: string,
  pull: Parameters<BeforePublish>[0],
): Promise<void> {
  await db.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT set_config('lock_timeout', ${String(PENDING_LOCK_MS)}, true)`;
    const recorded = await tx.$executeRaw`
      UPDATE "Project"
      SET "gitPullBaseSha" = ${pull.baseSha},
          "gitPullMergeSha" = ${pull.mergeSha},
          "gitPullNeedsReview" = ${pull.needsReview}
      WHERE "id" = ${projectId}::uuid AND "deletedAt" IS NULL
        AND "gitDocumentRepairToken" = ${leaseToken}::uuid
    `;
    if (recorded !== 1) throw new Error("The pull could not be recorded");
  });
}

export async function clearPendingGitPull(
  tx: Prisma.TransactionClient,
  projectId: string,
): Promise<void> {
  await tx.$executeRaw`
    UPDATE "Project"
    SET "gitPullBaseSha" = NULL, "gitPullMergeSha" = NULL, "gitPullNeedsReview" = false
    WHERE "id" = ${projectId}::uuid
  `;
}

/**
 * Finishes a pull that lost its outcome transaction: if Git has its commit,
 * content outside Git follows it and pushes pause as after any pull that
 * needs review. Needs the project's repository lock. Returns whether it
 * paused pushes, which raises the settings revision.
 */
export async function settlePendingGitPull(
  db: PrismaClient,
  repo: ProjectRepoReader,
  projectId: string,
): Promise<boolean> {
  const head = await repo.resolveHead();
  return db.$transaction(
    async (tx) => {
      await lockProjectMembershipWrites(tx, projectId);
      await tx.$queryRaw`SELECT "id" FROM "Project" WHERE "id" = ${projectId}::uuid FOR UPDATE`;
      const pending = await tx.project.findUnique({
        where: { id: projectId },
        select: {
          gitPullBaseSha: true,
          gitPullMergeSha: true,
          gitPullNeedsReview: true,
        },
      });
      const mergeSha = pending?.gitPullMergeSha;
      if (!mergeSha) {
        await followPulledTree(tx, repo, projectId, head, head);
        return false;
      }
      const isPublished = await repo.isAncestor(mergeSha, head);
      const needsReview = isPublished && pending.gitPullNeedsReview;
      if (isPublished) {
        await followPulledTree(
          tx,
          repo,
          projectId,
          pending.gitPullBaseSha ?? head,
          head,
        );
        const now = new Date();
        await tx.projectGitRemote.updateMany({
          where: { projectId },
          data: {
            lastPullSha: mergeSha,
            lastPullAt: now,
            lastPullErrorCode: null,
            lastPushedSha: null,
            nextAttemptAt: now,
            ...(needsReview
              ? { enabled: false, revision: { increment: 1 } }
              : {}),
          },
        });
      }
      await clearPendingGitPull(tx, projectId);
      return needsReview;
    },
    { maxWait: 10_000, timeout: 180_000 },
  );
}

export async function runProjectGitProjectionRepair(
  db: PrismaClient,
  repair: Repair,
  signal?: AbortSignal,
): Promise<void> {
  const { projectId, kind, token } = repair;
  const current = await db.project.findFirst({
    where: { id: projectId, ...notDeleted, [tokenFields[kind]]: token },
    select: {
      organization: {
        select: {
          members: {
            where: { role: toOrganizationRole("Owner") },
            orderBy: [{ createdAt: "asc" }, { userId: "asc" }],
            take: 1,
            select: { userId: true, user: { select: { role: true } } },
          },
        },
      },
    },
  });
  if (!current) return;
  const owner = current.organization.members[0];
  if (!owner)
    throw new Error("No project Owner available to rebuild after Git pull");
  signal?.throwIfAborted();
  // First: the rebuild below must read a HEAD that no running pull replaces.
  if (kind === "document")
    await withExistingProjectRepoReader(projectId, (repo) =>
      settlePendingGitPull(db, repo, projectId),
    );
  signal?.throwIfAborted();
  const rebuild = kind === "document" ? rebuildIndex : rebuildTableIndex;
  await rebuild(
    db,
    { projectId },
    createSessionSecurityContext({
      userId: owner.userId,
      globalRole: owner.user.role,
      sessionId: "git-pull",
    }),
  );
  signal?.throwIfAborted();
  const column =
    kind === "document"
      ? Prisma.sql`"gitDocumentRepairToken"`
      : Prisma.sql`"gitTableRepairToken"`;
  await db.$executeRaw`
    UPDATE "Project" SET ${column} = NULL
    WHERE "id" = ${projectId}::uuid AND ${column} = ${token}::uuid
  `;
}

async function publishRepair(
  repair: Repair,
  queue: Pick<JobQueue, "send">,
): Promise<void> {
  try {
    await queue.send(JOB, repair, knowledgeJobSendOptions(JOB, repair));
  } catch (error) {
    captureError({
      event: "git.remote.pull_rebuild_failed",
      message: "Could not queue projection repair after Git pull",
      projectId: repair.projectId,
      error,
      details: { kind: repair.kind },
    });
  }
}

export async function repairProjectAfterGitPull(
  db: PrismaClient,
  projectId: string,
  token: string,
  signal?: AbortSignal,
): Promise<void> {
  await Promise.all(
    KINDS.map(async (kind) => {
      const repair = { projectId, kind, token };
      try {
        await runProjectGitProjectionRepair(db, repair, signal);
      } catch (error) {
        captureError({
          event: "git.remote.pull_rebuild_failed",
          message: "Projection repair after Git pull will retry",
          projectId,
          error,
          details: { kind },
        });
        await publishRepair(repair, { send: requestKnowledgeJob });
      }
    }),
  );
}

export async function discoverProjectGitProjectionRepairs(
  db: PrismaClient,
  queue: Pick<JobQueue, "send">,
): Promise<void> {
  let cursor: string | undefined;
  for (;;) {
    const pending = await db.project.findMany({
      where: {
        ...notDeleted,
        ...(cursor ? { id: { gt: cursor } } : {}),
        OR: [
          { gitDocumentRepairToken: { not: null } },
          { gitTableRepairToken: { not: null } },
        ],
      },
      orderBy: { id: "asc" },
      take: 100,
      select: {
        id: true,
        gitDocumentRepairToken: true,
        gitTableRepairToken: true,
      },
    });
    for (const project of pending)
      for (const kind of KINDS) {
        const token = project[tokenFields[kind]];
        if (token)
          await publishRepair({ projectId: project.id, kind, token }, queue);
      }
    if (pending.length < 100) return;
    cursor = pending.at(-1)!.id;
  }
}
