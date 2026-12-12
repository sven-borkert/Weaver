import { beforeEach, describe, expect, it, vi } from "vitest";
import { openProjectRepo } from "@weaver/git-store";
import { appendProjectLogEntry } from "@weaver/core/services/projectLog";
import { parseDocumentFile } from "@weaver/core/documents/frontmatter";
import { parseDocumentBody } from "@weaver/core/editor/markdown";
import * as projectGitRemoteJobs from "@weaver/core/services/projectGitRemoteJobs";

import {
  addMembership,
  callerFor,
  getPrisma,
  makeProject,
  makeUser,
  resetDb,
  securityContextFor,
  seedTestLlmRouting,
  testEncryptionKeys,
} from "./_harness";

const TIMEOUT = 60_000;
const today = () => new Date().toISOString().slice(0, 10);
const tomorrow = () =>
  new Date(Date.now() + 86_400_000).toISOString().slice(0, 10);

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

async function setup(options: { yearMonth?: boolean } = {}) {
  const owner = await makeUser("User", "log-append-owner");
  const editor = await makeUser("User", "log-append-editor");
  const viewer = await makeUser("User", "log-append-viewer");
  const project = await makeProject("Log append project");
  await addMembership(project.id, owner.id, "Owner");
  await addMembership(project.id, editor.id, "Editor");
  await addMembership(project.id, viewer.id, "Viewer");
  const ownerCaller = callerFor(owner);
  await ownerCaller.folder.create({
    projectId: project.id,
    parentPath: [],
    name: "logs",
  });
  const enabled = await ownerCaller.log.enable({
    projectId: project.id,
    expectedRevision: 0,
    folderPath: "logs",
  });
  if (options.yearMonth === false) {
    await ownerCaller.log.update({
      projectId: project.id,
      expectedRevision: enabled.revision,
      yearMonth: false,
    });
  }
  return {
    owner,
    editor,
    viewer,
    project,
    ownerCaller,
    editorCaller: callerFor(editor),
    viewerCaller: callerFor(viewer),
  };
}

async function readDayDocument(projectId: string, path: string) {
  const repo = await openProjectRepo(projectId);
  expect(repo).not.toBeNull();
  const file = await repo!.readCommittedFile(path);
  expect(file).not.toBeNull();
  return {
    file: file!,
    parsed: parseDocumentFile(file!.content, "markdown"),
  };
}

function logEntry(projectId: string, text: string) {
  return { projectId, text, localDate: today(), localTime: "14:30" };
}

async function setupCorrection() {
  const { project, ownerCaller, editor } = await setup({ yearMonth: false });
  await seedTestLlmRouting();
  const projectId = project.id;
  const settings = await ownerCaller.log.settings({ projectId });
  const { revision } = await ownerCaller.log.update({
    projectId,
    expectedRevision: settings.revision,
    correctWithAi: true,
  });
  const append = (text: string, reply: () => Promise<string> | string) =>
    callerFor(editor, {
      llmFetch: async () =>
        Response.json({
          id: "log-correction",
          choices: [
            {
              index: 0,
              message: { role: "assistant", content: await reply() },
              finish_reason: "stop",
            },
          ],
          usage: { prompt_tokens: 10, completion_tokens: 3, total_tokens: 13 },
        }),
    }).log.append(logEntry(projectId, text));
  return { append, projectId, ownerCaller, revision };
}

describe("project log append", () => {
  beforeEach(resetDb, TIMEOUT);

  it("keeps a standalone bracketed status on both create and update", async () => {
    const { editorCaller, project } = await setup();
    for (const text of ["[14:30]: restart", "[build]: successful"]) {
      const result = await editorCaller.log.append(logEntry(project.id, text));
      const { parsed } = await readDayDocument(project.id, result.documentPath);
      expect(parseDocumentBody(parsed.body).content?.at(-1)).toMatchObject({
        type: "paragraph",
        content: [{ type: "text", text }],
      });
    }
  });

  it("keeps a committed entry successful and recovers after a failed day index write", async () => {
    const { editorCaller, project } = await setup();
    const db = getPrisma();
    const notify = vi
      .spyOn(projectGitRemoteJobs, "notifyProjectContentChanged")
      .mockResolvedValue();
    const upsert = vi
      .spyOn(db.projectLogDay, "upsert")
      .mockRejectedValueOnce(new Error("index unavailable"));
    try {
      const first = await editorCaller.log.append(
        logEntry(project.id, "First"),
      );
      expect(notify).toHaveBeenCalledWith(expect.anything(), project.id);
      expect(
        await db.projectLogDay.count({ where: { projectId: project.id } }),
      ).toBe(0);
      const second = await editorCaller.log.append(
        logEntry(project.id, "Second"),
      );
      expect(second.documentId).toBe(first.documentId);
      const { parsed } = await readDayDocument(project.id, second.documentPath);
      expect(parsed.body.match(/First|Second/g)).toEqual(["First", "Second"]);
      expect(
        await db.projectLogDay.findFirst({ where: { projectId: project.id } }),
      ).toMatchObject({ documentId: first.documentId });
    } finally {
      upsert.mockRestore();
      notify.mockRestore();
    }
  });

  it("does not adopt a page already assigned to another date", async () => {
    const { editorCaller, project } = await setup({ yearMonth: false });
    const projectId = project.id;
    const input = logEntry(projectId, "Today");
    const first = await editorCaller.log.append(input);
    const document = { projectId, documentId: first.documentId };
    const { baseCommitSha, content } =
      await editorCaller.document.get(document);
    const nextDate = tomorrow();
    await editorCaller.document.update({
      ...document,
      baseCommitSha,
      content,
      title: `Log ${nextDate}`,
      changeSummary: "Rename",
    });
    const next = await editorCaller.log.append({
      ...input,
      localDate: nextDate,
      text: "Tomorrow",
    });
    expect(next.documentId).not.toBe(first.documentId);
    expect(next.documentPath).toBe(`logs/log-${nextDate}-2.md`);
    const again = await editorCaller.log.append({
      ...input,
      text: "Today again",
    });
    expect(again.documentId).toBe(first.documentId);
    const { parsed } = await readDayDocument(projectId, again.documentPath);
    expect(parsed.body).not.toContain("Tomorrow");
  });

  it("repairs a stale projection path after a committed move", async () => {
    const { editorCaller, project } = await setup();
    const input = logEntry(project.id, "First");
    const first = await editorCaller.log.append(input);
    await editorCaller.document.move({
      projectId: project.id,
      documentId: first.documentId,
      folderPath: [],
    });
    await getPrisma().document.update({
      where: { id: first.documentId },
      data: { path: first.documentPath },
    });
    const second = await editorCaller.log.append({ ...input, text: "Second" });
    expect(second.documentId).toBe(first.documentId);
    expect(second.documentPath).toBe(`log-${input.localDate}.md`);
    const { parsed } = await readDayDocument(project.id, second.documentPath);
    expect(parsed.body.match(/First|Second/g)).toEqual(["First", "Second"]);
  });

  it("separates dates that were previously mapped to the same page", async () => {
    const { editorCaller, project } = await setup({ yearMonth: false });
    const entry = logEntry(project.id, "First date");
    const first = await editorCaller.log.append(entry);
    const next = { ...entry, localDate: tomorrow(), text: "Next date" };
    await getPrisma().projectLogDay.create({
      data: {
        projectId: project.id,
        date: next.localDate,
        documentId: first.documentId,
        documentPath: first.documentPath,
      },
    });
    const second = await editorCaller.log.append(next);
    expect(second.documentId).not.toBe(first.documentId);
    const again = await editorCaller.log.append({
      ...entry,
      text: "First date again",
    });
    expect(again.documentId).toBe(first.documentId);
    const { parsed } = await readDayDocument(project.id, first.documentPath);
    expect(parsed.body).not.toContain(next.text);
  });

  it("falls back when the correction fails document or relative image validation", async () => {
    const { append, projectId } = await setupCorrection();
    for (const src of ["/invalid.png", "../../outside.png"]) {
      const result = await append(
        "Original notes about the new server room layout today",
        () =>
          `Original notes about the new server room layout today ![](${src})`,
      );
      expect(result).toMatchObject({
        corrected: false,
        correctionWarning: true,
      });
      const { parsed } = await readDayDocument(projectId, result.documentPath);
      expect(parsed.body).toContain("Original");
      expect(parsed.body).not.toContain("png");
    }
  });

  it("preserves the author's fenced code when the provider echoes it", async () => {
    const { append, projectId } = await setupCorrection();
    const text = "```sh\n# rollout\n```";
    const result = await append(text, () => text);
    const { parsed } = await readDayDocument(projectId, result.documentPath);
    expect(parsed.body).toContain(text);
  });

  it.each(["disable", "update"] as const)(
    "rejects an in-flight correction after log.%s",
    async (operation) => {
      const { append, projectId, ownerCaller, revision } =
        await setupCorrection();
      const input = { projectId, expectedRevision: revision };
      const pending = append("Original", async () => {
        if (operation === "disable") await ownerCaller.log.disable(input);
        else await ownerCaller.log.update({ ...input, includeAuthor: true });
        return "Corrected";
      });
      await expect(pending).rejects.toMatchObject({
        code: operation === "disable" ? "PRECONDITION_FAILED" : "CONFLICT",
      });
      expect(await getPrisma().document.count({ where: { projectId } })).toBe(
        0,
      );
      expect(
        await getPrisma().projectLogDay.count({ where: { projectId } }),
      ).toBe(0);
    },
  );

  it(
    "creates the day page in year/month folders",
    async () => {
      const { project, editorCaller } = await setup();
      const date = today();
      const result = await editorCaller.log.append({
        projectId: project.id,
        text: "First entry",
        localDate: date,
        localTime: "14:32",
      });
      expect(result).toMatchObject({
        title: `Log ${date}`,
        date,
        corrected: false,
        correctionWarning: false,
      });
      expect(result.documentPath).toBe(
        `logs/${date.slice(0, 4)}/${date.slice(5, 7)}/log-${date}.md`,
      );
      const { parsed } = await readDayDocument(project.id, result.documentPath);
      expect(parsed.meta.title).toBe(`Log ${date}`);
      expect(parsed.body).toContain("## 14:32");
      expect(parsed.body).toContain("First entry");
      expect(parsed.body).not.toContain("**User test user:**");
      const row = await getPrisma().projectLogDay.findUnique({
        where: { projectId_date: { projectId: project.id, date } },
      });
      expect(row).toMatchObject({
        documentId: result.documentId,
        documentPath: result.documentPath,
      });
    },
    TIMEOUT,
  );

  it(
    "appends without losing the first entry",
    async () => {
      const { project, editorCaller } = await setup();
      const date = today();
      const first = await editorCaller.log.append({
        projectId: project.id,
        text: "First entry",
        localDate: date,
        localTime: "09:00",
      });
      const second = await editorCaller.log.append({
        projectId: project.id,
        text: "Second entry",
        localDate: date,
        localTime: "17:00",
      });
      expect(second.documentId).toBe(first.documentId);
      const { parsed } = await readDayDocument(project.id, second.documentPath);
      expect(parsed.body.indexOf("First entry")).toBeLessThan(
        parsed.body.indexOf("Second entry"),
      );
      const rows = await getPrisma().projectLogDay.count({
        where: { projectId: project.id, date },
      });
      expect(rows).toBe(1);
      const repo = await openProjectRepo(project.id);
      const history = await repo!.logForPath(second.documentPath, {
        skip: 0,
        limit: 10,
      });
      expect(history).toHaveLength(2);
    },
    TIMEOUT,
  );

  it(
    "rejects Viewers and accepts Editors",
    async () => {
      const { project, editorCaller, viewerCaller } = await setup();
      const date = today();
      await expect(
        viewerCaller.log.append({
          projectId: project.id,
          text: "Viewer entry",
          localDate: date,
          localTime: "10:00",
        }),
      ).rejects.toMatchObject({ code: "FORBIDDEN" });
      await expect(
        editorCaller.log.append({
          projectId: project.id,
          text: "Editor entry",
          localDate: date,
          localTime: "10:00",
        }),
      ).resolves.toMatchObject({ date });
    },
    TIMEOUT,
  );

  it(
    "puts flat pages in the folder and prefixes the author",
    async () => {
      const { project, ownerCaller, editorCaller } = await setup({
        yearMonth: false,
      });
      const settings = await ownerCaller.log.settings({
        projectId: project.id,
      });
      await ownerCaller.log.update({
        projectId: project.id,
        expectedRevision: settings.revision,
        includeAuthor: true,
      });
      const date = today();
      const result = await editorCaller.log.append({
        projectId: project.id,
        text: "Flat entry",
        localDate: date,
        localTime: "11:15",
      });
      expect(result.documentPath).toBe(`logs/log-${date}.md`);
      const { parsed } = await readDayDocument(project.id, result.documentPath);
      expect(parsed.body).toContain("**User test user:**");
      expect(parsed.body).toContain("Flat entry");
    },
    TIMEOUT,
  );

  it(
    "rejects dates outside the allowed window",
    async () => {
      const { project, editorCaller } = await setup();
      const failure = await expectFailure(
        editorCaller.log.append({
          projectId: project.id,
          text: "Future entry",
          localDate: new Date(Date.now() + 2 * 86_400_000)
            .toISOString()
            .slice(0, 10),
          localTime: "10:00",
        }),
      );
      expect(failure.code).toBe("BAD_REQUEST");
    },
    TIMEOUT,
  );

  it(
    "follows a moved day page",
    async () => {
      const { project, editorCaller } = await setup();
      const date = today();
      const first = await editorCaller.log.append({
        projectId: project.id,
        text: "First entry",
        localDate: date,
        localTime: "09:00",
      });
      await editorCaller.document.move({
        projectId: project.id,
        documentId: first.documentId,
        folderPath: [],
      });
      const second = await editorCaller.log.append({
        projectId: project.id,
        text: "Second entry",
        localDate: date,
        localTime: "10:00",
      });
      expect(second.documentId).toBe(first.documentId);
      expect(second.documentPath).toBe(`log-${date}.md`);
      const row = await getPrisma().projectLogDay.findUnique({
        where: { projectId_date: { projectId: project.id, date } },
      });
      expect(row?.documentPath).toBe(second.documentPath);
    },
    TIMEOUT,
  );

  it(
    "recreates a deleted day page",
    async () => {
      const { project, editorCaller } = await setup();
      const date = today();
      const first = await editorCaller.log.append({
        projectId: project.id,
        text: "First entry",
        localDate: date,
        localTime: "09:00",
      });
      await editorCaller.document.delete({
        projectId: project.id,
        documentId: first.documentId,
      });
      const second = await editorCaller.log.append({
        projectId: project.id,
        text: "Second entry",
        localDate: date,
        localTime: "10:00",
      });
      expect(second.documentId).not.toBe(first.documentId);
      expect(second.documentPath).toMatch(
        new RegExp(
          `^logs/${date.slice(0, 4)}/${date.slice(5, 7)}/log-${date}(-\\d+)?\\.md$`,
        ),
      );
      const row = await getPrisma().projectLogDay.findUnique({
        where: { projectId_date: { projectId: project.id, date } },
      });
      expect(row?.documentId).toBe(second.documentId);
    },
    TIMEOUT,
  );

  it(
    "tracks a suffixed page after a filename collision",
    async () => {
      const { project, editorCaller } = await setup({ yearMonth: false });
      const date = today();
      await editorCaller.document.create({
        projectId: project.id,
        folderPath: ["logs"],
        title: `LOG ${date}`,
        contentJson: { type: "doc", content: [{ type: "paragraph" }] },
      });
      const first = await editorCaller.log.append({
        projectId: project.id,
        text: "First entry",
        localDate: date,
        localTime: "09:00",
      });
      expect(first.documentPath).toBe(`logs/log-${date}-2.md`);
      const second = await editorCaller.log.append({
        projectId: project.id,
        text: "Second entry",
        localDate: date,
        localTime: "10:00",
      });
      expect(second.documentId).toBe(first.documentId);
      expect(second.documentPath).toBe(first.documentPath);
    },
    TIMEOUT,
  );

  it(
    "adopts an existing canonical day page without a day row",
    async () => {
      const { project, editorCaller } = await setup({ yearMonth: false });
      const date = today();
      const existing = await editorCaller.document.create({
        projectId: project.id,
        folderPath: ["logs"],
        title: `Log ${date}`,
        contentJson: { type: "doc", content: [{ type: "paragraph" }] },
      });
      const result = await editorCaller.log.append({
        projectId: project.id,
        text: "First entry",
        localDate: date,
        localTime: "09:00",
      });
      expect(result.documentId).toBe(existing.id);
      expect(result.documentPath).toBe(`logs/log-${date}.md`);
      const row = await getPrisma().projectLogDay.findUnique({
        where: { projectId_date: { projectId: project.id, date } },
      });
      expect(row?.documentId).toBe(existing.id);
      const { parsed } = await readDayDocument(project.id, result.documentPath);
      expect(parsed.body).toContain("First entry");
    },
    TIMEOUT,
  );

  it(
    "recovers a lost day row to the suffixed page",
    async () => {
      const { project, editorCaller } = await setup({ yearMonth: false });
      const date = today();
      await editorCaller.document.create({
        projectId: project.id,
        folderPath: ["logs"],
        title: `LOG ${date}`,
        contentJson: { type: "doc", content: [{ type: "paragraph" }] },
      });
      const first = await editorCaller.log.append({
        projectId: project.id,
        text: "First entry",
        localDate: date,
        localTime: "09:00",
      });
      expect(first.documentPath).toBe(`logs/log-${date}-2.md`);
      await getPrisma().projectLogDay.deleteMany({
        where: { projectId: project.id, date },
      });
      const second = await editorCaller.log.append({
        projectId: project.id,
        text: "Second entry",
        localDate: date,
        localTime: "10:00",
      });
      expect(second.documentId).toBe(first.documentId);
      expect(second.documentPath).toBe(first.documentPath);
      const row = await getPrisma().projectLogDay.findUnique({
        where: { projectId_date: { projectId: project.id, date } },
      });
      expect(row?.documentId).toBe(first.documentId);
    },
    TIMEOUT,
  );

  it(
    "mid-day settings change keeps today's page",
    async () => {
      const { project, ownerCaller, editorCaller } = await setup();
      const date = today();
      const first = await editorCaller.log.append({
        projectId: project.id,
        text: "First entry",
        localDate: date,
        localTime: "09:00",
      });
      const settings = await ownerCaller.log.settings({
        projectId: project.id,
      });
      await ownerCaller.log.update({
        projectId: project.id,
        expectedRevision: settings.revision,
        folderPath: "",
        yearMonth: false,
      });
      const second = await editorCaller.log.append({
        projectId: project.id,
        text: "Second entry",
        localDate: date,
        localTime: "10:00",
      });
      expect(second.documentId).toBe(first.documentId);
      expect(second.documentPath).toBe(first.documentPath);
    },
    TIMEOUT,
  );

  it(
    "follows a renamed target folder for the existing day",
    async () => {
      const { project, ownerCaller, editorCaller } = await setup();
      const date = today();
      const first = await editorCaller.log.append({
        projectId: project.id,
        text: "First entry",
        localDate: date,
        localTime: "09:00",
      });
      await ownerCaller.folder.rename({
        projectId: project.id,
        path: ["logs"],
        name: "journal",
      });
      const second = await editorCaller.log.append({
        projectId: project.id,
        text: "Second entry",
        localDate: date,
        localTime: "10:00",
      });
      expect(second.documentId).toBe(first.documentId);
      expect(second.documentPath).toBe(
        `journal/${date.slice(0, 4)}/${date.slice(5, 7)}/log-${date}.md`,
      );
      const failure = await expectFailure(
        editorCaller.log.append({
          projectId: project.id,
          text: "Next day entry",
          localDate: tomorrow(),
          localTime: "10:00",
        }),
      );
      expect(failure.code).toBe("PRECONDITION_FAILED");
    },
    TIMEOUT,
  );

  it(
    "falls back to the recorded path when the projection lags",
    async () => {
      const { project, editorCaller } = await setup();
      const date = today();
      const first = await editorCaller.log.append({
        projectId: project.id,
        text: "First entry",
        localDate: date,
        localTime: "09:00",
      });
      await getPrisma().document.delete({ where: { id: first.documentId } });
      const second = await editorCaller.log.append({
        projectId: project.id,
        text: "Second entry",
        localDate: date,
        localTime: "10:00",
      });
      expect(second.documentId).toBe(first.documentId);
      expect(second.documentPath).toBe(first.documentPath);
      await expect(
        getPrisma().document.findUnique({ where: { id: first.documentId } }),
      ).resolves.not.toBeNull();
    },
    TIMEOUT,
  );

  it(
    "AI correction uses the corrected text and records usage",
    async () => {
      const { append, projectId } = await setupCorrection();
      const result = await append("teh entry", () => "The entry.");
      expect(result).toMatchObject({
        corrected: true,
        correctionWarning: false,
      });
      const { parsed } = await readDayDocument(projectId, result.documentPath);
      expect(parsed.body).toContain("The entry.");
      expect(parsed.body).not.toContain("teh entry");
      const usage = await getPrisma().aiUsage.findFirst({
        where: { projectId, operation: "log.correct_entry" },
      });
      expect(usage).toMatchObject({ outcome: "success" });
    },
    TIMEOUT,
  );

  it("keeps the original when the reply is not a correction", async () => {
    const { append, projectId } = await setupCorrection();
    const result = await append(
      "Restarted the databse",
      () => "I'm sorry, but I can't help with that request.",
    );
    expect(result).toMatchObject({ corrected: false, correctionWarning: true });
    const { parsed } = await readDayDocument(projectId, result.documentPath);
    expect(parsed.body).toContain("Restarted the databse");
  });

  it("corrects an entry that contains a status line", async () => {
    const { append, projectId } = await setupCorrection();
    const result = await append(
      "[14:30]: restart\n\nTeh server is back.",
      () => "[14:30]: restart\n\nThe server is back.",
    );
    expect(result.corrected).toBe(true);
    const { parsed } = await readDayDocument(projectId, result.documentPath);
    expect(parsed.body).toContain(
      "\\[14:30\\]: restart\n\nThe server is back.",
    );
  });

  it("does not call the provider for an entry too long to correct", async () => {
    const { append } = await setupCorrection();
    const reply = vi.fn(() => "unused");
    const result = await append("long entry ".repeat(1_800), reply);
    expect(result).toMatchObject({ corrected: false, correctionWarning: true });
    expect(reply).not.toHaveBeenCalled();
  });

  it("saves nothing when the connection closes during the correction", async () => {
    const { project, ownerCaller, editor } = await setup({ yearMonth: false });
    await seedTestLlmRouting();
    const projectId = project.id;
    const { revision } = await ownerCaller.log.settings({ projectId });
    await ownerCaller.log.update({
      projectId,
      expectedRevision: revision,
      correctWithAi: true,
    });
    const controller = new AbortController();
    const fetchImpl = vi.fn(async () => {
      controller.abort();
      throw new DOMException("Aborted", "AbortError");
    });
    await expect(
      appendProjectLogEntry(
        getPrisma(),
        logEntry(projectId, "Original"),
        {
          ...securityContextFor(editor),
          name: "Editor",
          email: editor.email,
        },
        { ring: testEncryptionKeys(), fetchImpl, signal: controller.signal },
      ),
    ).rejects.toMatchObject({ code: "CONFLICT" });
    expect(fetchImpl).toHaveBeenCalledOnce();
    expect(await getPrisma().document.count({ where: { projectId } })).toBe(0);
  });

  it("keeps earlier entries as stored and separates adjacent lists", async () => {
    const { editorCaller, ownerCaller, project } = await setup({
      yearMonth: false,
    });
    const projectId = project.id;
    const { revision } = await ownerCaller.log.settings({ projectId });
    await ownerCaller.log.update({
      projectId,
      expectedRevision: revision,
      timestamps: false,
    });
    const bodies: string[] = [];
    for (const text of [
      "1. stop service\n2. patch",
      "1. start service",
      "Mail bob@example.com",
      "1. verify",
    ]) {
      const result = await editorCaller.log.append(logEntry(projectId, text));
      const { parsed } = await readDayDocument(projectId, result.documentPath);
      bodies.push(parsed.body);
    }
    for (const [index, body] of bodies.slice(1).entries())
      expect(body.startsWith(bodies[index]!.trimEnd())).toBe(true);
    expect(bodies[1]).toContain(
      "1. stop service\n2. patch\n\n---\n\n1. start service",
    );
  });

  it("names a folder outside Git that blocks the day folder, before any AI call", async () => {
    const { append, projectId, ownerCaller, revision } =
      await setupCorrection();
    await ownerCaller.log.update({
      projectId,
      expectedRevision: revision,
      folderPath: "",
      yearMonth: true,
    });
    const year = today().slice(0, 4);
    await ownerCaller.folder.create({
      projectId,
      parentPath: [],
      name: year,
      untracked: true,
    });
    const reply = vi.fn(() => "unused");
    const failure = await expectFailure(append("Original", reply));
    expect(failure.code).toBe("PRECONDITION_FAILED");
    expect(failure.message).toContain(`"${year}"`);
    expect(reply).not.toHaveBeenCalled();
  });

  it("drops the day row of a deleted page even when the append then fails", async () => {
    const { editorCaller, ownerCaller, project } = await setup({
      yearMonth: false,
    });
    const projectId = project.id;
    const entry = logEntry(projectId, "First");
    const first = await editorCaller.log.append(entry);
    await editorCaller.document.delete({
      projectId,
      documentId: first.documentId,
    });
    await ownerCaller.folder.rename({
      projectId,
      path: ["logs"],
      name: "journal",
    });
    const failure = await expectFailure(editorCaller.log.append(entry));
    expect(failure.code).toBe("PRECONDITION_FAILED");
    expect(
      await getPrisma().projectLogDay.count({ where: { projectId } }),
    ).toBe(0);
  });

  it(
    "AI failure saves the original",
    async () => {
      const { append, projectId } = await setupCorrection();
      const result = await append("Original entry", () => {
        throw new Error("provider down");
      });
      expect(result).toMatchObject({
        corrected: false,
        correctionWarning: true,
      });
      const { parsed } = await readDayDocument(projectId, result.documentPath);
      expect(parsed.body).toContain("Original entry");
    },
    TIMEOUT,
  );

  it(
    "a missing Assistant route saves the original with a warning",
    async () => {
      const { project, ownerCaller, editor } = await setup();
      const settings = await ownerCaller.log.settings({
        projectId: project.id,
      });
      await ownerCaller.log.update({
        projectId: project.id,
        expectedRevision: settings.revision,
        correctWithAi: true,
      });
      const date = today();
      const result = await callerFor(editor).log.append({
        projectId: project.id,
        text: "Original entry",
        localDate: date,
        localTime: "09:00",
      });
      expect(result).toMatchObject({
        corrected: false,
        correctionWarning: true,
      });
      const { parsed } = await readDayDocument(project.id, result.documentPath);
      expect(parsed.body).toContain("Original entry");
    },
    TIMEOUT,
  );

  it(
    "concurrent appends both survive",
    async () => {
      const { project, ownerCaller, editorCaller } = await setup();
      const date = today();
      const [first, second] = await Promise.all([
        editorCaller.log.append({
          projectId: project.id,
          text: "Alpha entry",
          localDate: date,
          localTime: "09:00",
        }),
        ownerCaller.log.append({
          projectId: project.id,
          text: "Beta entry",
          localDate: date,
          localTime: "10:00",
        }),
      ]);
      expect(second.documentId).toBe(first.documentId);
      const { parsed } = await readDayDocument(project.id, first.documentPath);
      expect(parsed.body).toContain("Alpha entry");
      expect(parsed.body).toContain("Beta entry");
      const rows = await getPrisma().projectLogDay.count({
        where: { projectId: project.id, date },
      });
      expect(rows).toBe(1);
    },
    TIMEOUT,
  );

  it(
    "appends at the project root",
    async () => {
      const { project, ownerCaller, editorCaller } = await setup({
        yearMonth: false,
      });
      const settings = await ownerCaller.log.settings({
        projectId: project.id,
      });
      await ownerCaller.log.update({
        projectId: project.id,
        expectedRevision: settings.revision,
        folderPath: "",
      });
      const date = today();
      const result = await editorCaller.log.append({
        projectId: project.id,
        text: "Root entry",
        localDate: date,
        localTime: "09:00",
      });
      expect(result.documentPath).toBe(`log-${date}.md`);
    },
    TIMEOUT,
  );

  it(
    "notifies after a successful append",
    async () => {
      const { project, editorCaller } = await setup();
      const notify = vi
        .spyOn(projectGitRemoteJobs, "notifyProjectContentChanged")
        .mockResolvedValue();
      try {
        await editorCaller.log.append({
          projectId: project.id,
          text: "Notified entry",
          localDate: today(),
          localTime: "09:00",
        });
        expect(notify).toHaveBeenCalledWith(expect.anything(), project.id);
      } finally {
        notify.mockRestore();
      }
    },
    TIMEOUT,
  );
});
