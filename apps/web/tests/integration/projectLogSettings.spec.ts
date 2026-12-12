import { beforeEach, describe, expect, it, vi } from "vitest";

import { MAX_FOLDER_DEPTH } from "@weaver/core/documents/paths";
import { toOrganizationRole } from "@weaver/core/roles";
import { withProjectRepo } from "@weaver/core/services/projectRepo";
import { lockProjectMembershipWrites } from "@weaver/core/services/projectMembers";
import {
  addMembership,
  callerFor,
  getPrisma,
  makeProject,
  makeUser,
  resetDb,
} from "./_harness";

const TIMEOUT = 60_000;

async function expectFailure(
  promise: Promise<unknown>,
): Promise<Error & { code?: string }> {
  try {
    await promise;
  } catch (error) {
    return error as Error & { code?: string };
  }
  throw new Error("Expected the call to fail");
}

async function setup() {
  const owner = await makeUser("User", "log-settings-owner");
  const maintainer = await makeUser("User", "log-settings-maintainer");
  const editor = await makeUser("User", "log-settings-editor");
  const viewer = await makeUser("User", "log-settings-viewer");
  const project = await makeProject("Log settings project");
  await addMembership(project.id, owner.id, "Owner");
  await addMembership(project.id, maintainer.id, "Maintainer");
  await addMembership(project.id, editor.id, "Editor");
  await addMembership(project.id, viewer.id, "Viewer");
  return {
    project,
    owner: callerFor(owner),
    maintainer: callerFor(maintainer),
    editor: callerFor(editor),
    viewer: callerFor(viewer),
  };
}

describe("project log settings", () => {
  beforeEach(resetDb, TIMEOUT);

  it(
    "enables with the project root and exposes the flags",
    async () => {
      const { project, owner, viewer } = await setup();
      const view = await owner.log.enable({
        projectId: project.id,
        expectedRevision: 0,
        folderPath: "",
      });
      expect(view).toMatchObject({
        projectId: project.id,
        enabled: true,
        revision: 1,
        folderPath: "",
        yearMonth: true,
        timestamps: true,
        includeAuthor: false,
        correctWithAi: false,
        folderExists: true,
      });
      await expect(
        viewer.project.get({ projectId: project.id }),
      ).resolves.toMatchObject({
        logEnabled: true,
        logAiCorrection: false,
      });
    },
    TIMEOUT,
  );

  it(
    "lets a Maintainer read settings and refuses every non-Owner write",
    async () => {
      const { project, owner, maintainer, editor, viewer } = await setup();
      const view = await owner.log.enable({
        projectId: project.id,
        expectedRevision: 0,
        folderPath: "",
      });
      await expect(
        maintainer.log.settings({ projectId: project.id }),
      ).resolves.toMatchObject({ enabled: true, revision: view.revision });
      await expect(
        maintainer.log.update({
          projectId: project.id,
          expectedRevision: view.revision,
          includeAuthor: true,
        }),
      ).rejects.toMatchObject({ code: "FORBIDDEN" });
      await expect(
        editor.log.enable({
          projectId: project.id,
          expectedRevision: view.revision,
          folderPath: "",
        }),
      ).rejects.toMatchObject({ code: "FORBIDDEN" });
      await expect(
        viewer.log.disable({
          projectId: project.id,
          expectedRevision: view.revision,
        }),
      ).rejects.toMatchObject({ code: "FORBIDDEN" });
      await expect(
        viewer.log.settings({ projectId: project.id }),
      ).rejects.toMatchObject({ code: "FORBIDDEN" });
    },
    TIMEOUT,
  );

  it(
    "rejects a missing folder and the tables root",
    async () => {
      const { project, owner } = await setup();
      const missing = await expectFailure(
        owner.log.enable({
          projectId: project.id,
          expectedRevision: 0,
          folderPath: "missing",
        }),
      );
      expect(missing.code).toBe("BAD_REQUEST");
      expect(missing.cause).toMatchObject({
        details: { field: "folderPath" },
      });
      const reserved = await expectFailure(
        owner.log.enable({
          projectId: project.id,
          expectedRevision: 0,
          folderPath: "tables",
        }),
      );
      expect(reserved.code).toBe("BAD_REQUEST");
      expect(reserved.cause).toMatchObject({
        details: { field: "folderPath" },
      });
    },
    TIMEOUT,
  );

  it.each(["enable", "update", "disable"] as const)(
    "rechecks ownership after a concurrent demotion before %s",
    async (operation) => {
      const { project, owner } = await setup();
      const db = getPrisma();
      const projectId = project.id;
      const other = await makeUser("User", "demoted-owner");
      await addMembership(projectId, other.id, "Owner");
      const caller = callerFor(other);
      const initial =
        operation === "enable"
          ? await owner.log.settings({ projectId })
          : await owner.log.enable({
              projectId,
              expectedRevision: 0,
              folderPath: "",
            });
      const input = { projectId, expectedRevision: initial.revision };
      const write = {
        enable: () => caller.log.enable({ ...input, folderPath: "" }),
        update: () => caller.log.update({ ...input, correctWithAi: true }),
        disable: () => caller.log.disable(input),
      };
      let outcome!: Promise<unknown>;
      await db.$transaction(async (tx) => {
        await lockProjectMembershipWrites(tx, projectId);
        await tx.member.updateMany({
          where: { userId: other.id },
          data: { role: toOrganizationRole("Editor") },
        });
        outcome = write[operation]().catch((error: unknown) => error);
        await vi.waitFor(
          async () => {
            const [row] = await tx.$queryRaw<{ waiting: boolean }[]>`
              SELECT EXISTS (
                SELECT 1 FROM pg_locks WHERE NOT granted
                  AND pg_backend_pid() = ANY(pg_blocking_pids(pid))
              ) AS waiting`;
            expect(row?.waiting).toBe(true);
          },
          { timeout: 2_000, interval: 10 },
        );
      });
      await expect(outcome).resolves.toMatchObject({ code: "FORBIDDEN" });
      await expect(owner.log.settings({ projectId })).resolves.toEqual(initial);
    },
    TIMEOUT,
  );

  it(
    "reserves two folder levels only when year and month are enabled",
    async () => {
      const { project, owner } = await setup();
      const projectId = project.id;
      const path: string[] = [];
      for (let i = 0; i < MAX_FOLDER_DEPTH; i++) {
        const name = `level-${i}`;
        await owner.folder.create({ projectId, parentPath: path, name });
        path.push(name);
      }
      const nested = path.slice(0, -2).join("/");
      const tooDeep = path.slice(0, -1).join("/");
      const deepest = path.join("/");
      const invalid = {
        code: "BAD_REQUEST",
        cause: { details: { field: "folderPath" } },
      };
      await expect(
        owner.log.enable({
          projectId,
          expectedRevision: 0,
          folderPath: tooDeep,
        }),
      ).rejects.toMatchObject(invalid);
      const enabled = await owner.log.enable({
        projectId,
        expectedRevision: 0,
        folderPath: nested,
      });
      const input = { projectId, expectedRevision: enabled.revision };
      await expect(
        owner.log.update({ ...input, folderPath: tooDeep }),
      ).rejects.toMatchObject(invalid);
      const flat = await owner.log.update({
        ...input,
        folderPath: deepest,
        yearMonth: false,
      });
      await expect(
        owner.log.update({
          projectId,
          expectedRevision: flat.revision,
          yearMonth: true,
        }),
      ).rejects.toMatchObject(invalid);
      const disabled = await owner.log.disable({
        projectId,
        expectedRevision: flat.revision,
      });
      const reenabled = await owner.log.enable({
        projectId,
        expectedRevision: disabled.revision,
        folderPath: deepest,
      });
      expect(reenabled).toMatchObject({
        folderPath: deepest,
        yearMonth: false,
      });
      const organized = await owner.log.update({
        projectId,
        expectedRevision: reenabled.revision,
        folderPath: nested,
        yearMonth: true,
      });
      const off = await owner.log.disable({
        projectId,
        expectedRevision: organized.revision,
      });
      await expect(
        owner.log.enable({
          projectId,
          expectedRevision: off.revision,
          folderPath: tooDeep,
        }),
      ).rejects.toMatchObject(invalid);
    },
    TIMEOUT,
  );

  it(
    "guards the revision and disables without deleting the pages",
    async () => {
      const { project, owner } = await setup();
      const enabled = await owner.log.enable({
        projectId: project.id,
        expectedRevision: 0,
        folderPath: "",
      });
      await expect(
        owner.log.update({
          projectId: project.id,
          expectedRevision: 0,
          includeAuthor: true,
        }),
      ).rejects.toMatchObject({ code: "CONFLICT" });
      const updated = await owner.log.update({
        projectId: project.id,
        expectedRevision: enabled.revision,
        includeAuthor: true,
      });
      expect(updated).toMatchObject({
        enabled: true,
        revision: enabled.revision + 1,
        includeAuthor: true,
      });
      const disabled = await owner.log.disable({
        projectId: project.id,
        expectedRevision: updated.revision,
      });
      expect(disabled).toMatchObject({ enabled: false });
      await expect(
        owner.log.settings({ projectId: project.id }),
      ).resolves.toMatchObject({
        enabled: false,
        folderPath: "",
        includeAuthor: true,
      });
    },
    TIMEOUT,
  );

  it(
    "re-enable keeps the checkboxes and applies the chosen folder",
    async () => {
      const { project, owner } = await setup();
      const enabled = await owner.log.enable({
        projectId: project.id,
        expectedRevision: 0,
        folderPath: "",
      });
      const tuned = await owner.log.update({
        projectId: project.id,
        expectedRevision: enabled.revision,
        yearMonth: false,
        correctWithAi: true,
      });
      const disabled = await owner.log.disable({
        projectId: project.id,
        expectedRevision: tuned.revision,
      });
      await owner.folder.create({
        projectId: project.id,
        parentPath: [],
        name: "logs",
      });
      const reenabled = await owner.log.enable({
        projectId: project.id,
        expectedRevision: disabled.revision,
        folderPath: "logs",
      });
      expect(reenabled).toMatchObject({
        enabled: true,
        folderPath: "logs",
        yearMonth: false,
        correctWithAi: true,
        includeAuthor: false,
      });
      await expect(
        owner.project.get({ projectId: project.id }),
      ).resolves.toMatchObject({
        logEnabled: true,
        logAiCorrection: true,
      });
    },
    TIMEOUT,
  );

  it(
    "leaves the revision alone when a save changes nothing",
    async () => {
      const { project, owner } = await setup();
      const projectId = project.id;
      const { revision } = await owner.log.enable({
        projectId,
        expectedRevision: 0,
        folderPath: "",
      });
      const same = { projectId, timestamps: true, yearMonth: true };
      await expect(
        owner.log.update({ ...same, expectedRevision: revision }),
      ).resolves.toMatchObject({ revision });
      await expect(
        owner.log.update({ ...same, expectedRevision: revision + 1 }),
      ).rejects.toMatchObject({ code: "CONFLICT" });
    },
    TIMEOUT,
  );

  it(
    "changes settings while another operation holds the Git lock",
    async () => {
      const { project, owner } = await setup();
      const projectId = project.id;
      await owner.folder.create({ projectId, parentPath: [], name: "logs" });
      await withProjectRepo(projectId, async () => {
        const enabled = await owner.log.enable({
          projectId,
          expectedRevision: 0,
          folderPath: "logs",
        });
        expect(enabled).toMatchObject({ enabled: true, folderExists: true });
      });
    },
    TIMEOUT,
  );

  it(
    "reports a retryable conflict when the membership lock stays held",
    async () => {
      const { project, owner } = await setup();
      const projectId = project.id;
      await getPrisma().$transaction(
        async (tx) => {
          await lockProjectMembershipWrites(tx, projectId);
          await expect(
            owner.log.enable({
              projectId,
              expectedRevision: 0,
              folderPath: "",
            }),
          ).rejects.toMatchObject({
            code: "CONFLICT",
            cause: { details: { reason: "BUSY", retryable: true } },
          });
        },
        { timeout: 30_000 },
      );
      await expect(
        owner.log.enable({ projectId, expectedRevision: 0, folderPath: "" }),
      ).resolves.toMatchObject({ enabled: true });
    },
    TIMEOUT,
  );
});
