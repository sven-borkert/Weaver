import { beforeEach, describe, expect, it } from "vitest";

import {
  addMembership,
  callerFor,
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
});
