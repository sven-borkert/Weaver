import { observeContentTransaction } from "../diagnostics/transactionTiming";
import { trainingRoleFor } from "./projectTraining";
import { withProjectRepo } from "./projectRepo";
import { rm } from "node:fs/promises";
import { repoDir } from "@weaver/git-store";
import { parseServerEnv } from "@weaver/config/server";
import { randomUUID } from "node:crypto";
import { CoreError } from "@weaver/core/errors";
import {
  fromOrganizationRole,
  toOrganizationRole,
  type ProjectRoleName,
} from "@weaver/core/roles";
import {
  hasCapability,
  type SecurityContext,
} from "@weaver/core/security/context";
import type {
  Prisma,
  PrismaClient,
  Project,
  TrainingRole,
} from "@weaver/db/client";
import {
  assertProjectRole,
  notDeleted,
  resolveProjectAccess,
} from "./projectAccess";
import type { ProjectActor } from "./projectAccess";
import {
  syncProjectMetadata,
  syncProjectMetadataQuietly,
} from "./projectMetadata";

type Db = PrismaClient | Prisma.TransactionClient;

export function organizationSlugForProject(projectId: string): string {
  return `project-${projectId}`;
}

export async function listProjectsForUser(
  db: Db,
  actor: SecurityContext,
  options?: { limit: number },
): Promise<Array<Project & { myRole: ProjectRoleName }>> {
  if (!hasCapability(actor, "content:read")) {
    throw new CoreError("FORBIDDEN");
  }
  return listProjectMembershipsForActor(db, actor, options);
}

// Enumerate membership/restrictions without imposing an operation capability.
export async function listProjectMembershipsForActor(
  db: Db,
  actor: SecurityContext,
  options?: { limit: number },
): Promise<Array<Project & { myRole: ProjectRoleName }>> {
  if (actor.kind === "wikiAgent") {
    try {
      const access = await resolveProjectAccess(db, actor.projectId, actor);
      return [{ ...access.project, myRole: access.effectiveRole }];
    } catch (error) {
      if (error instanceof CoreError && error.code === "NOT_FOUND") return [];
      throw error;
    }
  }
  const projects = await db.project.findMany({
    where: {
      ...notDeleted,
      organization: { members: { some: { userId: actor.userId } } },
      ...(actor.allowedProjectIds === "all-accessible"
        ? {}
        : { id: { in: [...actor.allowedProjectIds] } }),
    },
    include: {
      organization: {
        include: {
          members: { where: { userId: actor.userId }, select: { role: true } },
        },
      },
    },
    orderBy: [{ updatedAt: "desc" }, { id: "asc" }],
    ...(options
      ? { take: Math.max(1, Math.min(1000, Math.trunc(options.limit))) }
      : {}),
  });
  return projects.map(({ organization, ...project }) => {
    const member = organization.members[0];
    if (!member) throw new CoreError("NOT_FOUND");
    return {
      ...project,
      myRole: fromOrganizationRole(member.role),
    };
  });
}

export async function getProjectForActor(
  db: Db,
  projectId: string,
  actor: ProjectActor,
): Promise<
  Project & {
    myRole: ProjectRoleName;
    myTrainingRole: TrainingRole | null;
    wikiEnabled: boolean;
    logEnabled: boolean;
    logAiCorrection: boolean;
  }
> {
  const access = await assertProjectRole(db, projectId, actor, "Viewer");
  const myTrainingRole = await trainingRoleFor(db, projectId, actor.userId);
  const wikiSettings = await db.projectWikiSettings.findUnique({
    where: { projectId },
    select: { enabled: true },
  });
  const logSettings = await db.projectLogSettings.findUnique({
    where: { projectId },
    select: { enabled: true, correctWithAi: true },
  });
  return {
    ...access.project,
    myRole: access.effectiveRole,
    myTrainingRole,
    wikiEnabled: wikiSettings?.enabled === true,
    logEnabled: logSettings?.enabled === true,
    logAiCorrection: logSettings?.correctWithAi === true,
  };
}

export async function createProject(
  db: PrismaClient,
  actor: ProjectActor,
  input: { name: string; description?: string },
  options?: { personal?: true },
): Promise<Project> {
  if (!hasCapability(actor, "content:write")) {
    throw new CoreError("FORBIDDEN");
  }
  // A restricted credential cannot create projects outside its restriction.
  if (actor.allowedProjectIds !== "all-accessible") {
    throw new CoreError("FORBIDDEN");
  }
  const projectId = randomUUID();
  const { WEAVER_GIT_LOCK_TIMEOUT_MS: lockTimeout } = parseServerEnv(
    process.env,
  );
  try {
    return await observeContentTransaction("project.create", projectId, () =>
      db.$transaction(
        async (tx) => {
          if (options?.personal) {
            await tx.$queryRaw`
              SELECT pg_advisory_xact_lock(hashtextextended(${`weaver:personal-workspace:${actor.userId}`}, 0))::text
            `;
            const existing = await tx.project.findFirst({
              where: { personalOwnerId: actor.userId, ...notDeleted },
            });
            if (existing) return existing;
            await tx.project.updateMany({
              where: {
                personalOwnerId: actor.userId,
                deletedAt: { not: null },
              },
              data: { personalOwnerId: null },
            });
          }
          const organization = await tx.organization.create({
            data: {
              name: input.name,
              slug: organizationSlugForProject(projectId),
            },
          });
          const project = await tx.project.create({
            data: {
              id: projectId,
              name: input.name,
              description: input.description,
              organizationId: organization.id,
              personalOwnerId: options?.personal ? actor.userId : null,
            },
          });
          await tx.member.create({
            data: {
              organizationId: organization.id,
              userId: actor.userId,
              role: toOrganizationRole("Owner"),
            },
          });
          await tx.projectDefaultReviewer.create({
            data: { projectId, userId: actor.userId },
          });
          // Git storage is part of creation: a failed init rolls the rows back.
          await syncProjectMetadata(tx, projectId, actor, { dispatch: false });
          return project;
        },
        { maxWait: lockTimeout, timeout: lockTimeout + 60_000 },
      ),
    );
  } catch (error) {
    // Preserve storage if a lost commit acknowledgement leaves the DB outcome uncertain.
    const persisted = await db.project
      .findFirst({ where: { id: projectId }, select: { id: true } })
      .catch(() => undefined);
    if (persisted === null)
      await rm(repoDir(projectId), { recursive: true, force: true }).catch(
        () => undefined,
      );
    throw error;
  }
}

export async function updateProject(
  db: Db,
  projectId: string,
  actor: ProjectActor,
  input: { name?: string; description?: string | null },
): Promise<Project> {
  await assertProjectRole(db, projectId, actor, "Editor");
  const project = await db.project.update({
    where: { id: projectId },
    data: {
      ...(input.name !== undefined
        ? { name: input.name, organization: { update: { name: input.name } } }
        : {}),
      ...(input.description !== undefined
        ? { description: input.description }
        : {}),
    },
  });
  await syncProjectMetadataQuietly(db, projectId, actor);
  return project;
}

function assertDeletable(project: Project): void {
  if (project.personalOwnerId)
    throw new CoreError(
      "PRECONDITION_FAILED",
      "Personal workspaces cannot be deleted",
    );
}

export async function softDeleteProject(
  db: PrismaClient,
  projectId: string,
  actor: ProjectActor,
): Promise<void> {
  const access = await assertProjectRole(db, projectId, actor, "Owner");
  assertDeletable(access.project);
  await withProjectRepo(projectId, () =>
    db.$transaction(async (tx) => {
      const access = await assertProjectRole(tx, projectId, actor, "Owner");
      assertDeletable(access.project);
      const deleted = await tx.project.updateMany({
        where: { id: projectId, personalOwnerId: null, ...notDeleted },
        data: { deletedAt: new Date() },
      });
      if (!deleted.count) {
        const current = await assertProjectRole(tx, projectId, actor, "Owner");
        assertDeletable(current.project);
        throw new CoreError(
          "CONFLICT",
          "Project changed while it was being deleted",
        );
      }
      await tx.scheduledTask.updateMany({
        where: { outputProjectId: projectId, status: "active" },
        data: { status: "paused", pauseReason: "manual", nextRunAt: null },
      });
    }),
  );
}
