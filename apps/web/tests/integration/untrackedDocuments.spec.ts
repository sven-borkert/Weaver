import { readFile } from "node:fs/promises";
import type { Readable } from "node:stream";
import JSZip from "jszip";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Appearance } from "@weaver/core/appearance/metadata";
import { newFolderMetadata } from "@weaver/core/documents/folderMetadata";
import { FakeJobQueue, setJobQueueForTests } from "@weaver/core/jobs/queue";
import { importArchiveFolders } from "@weaver/core/services/documentImport";
import {
  archiveFolderInRepo,
  createDocumentArchive,
  createFolderArchive,
  readDocumentFile,
} from "@weaver/core/services/documentDownload";
import {
  readProjectImage,
  storeDocumentImage,
} from "@weaver/core/services/documentImages";
import {
  linkUserToProjectReview,
  unlinkUserFromProjectReview,
} from "@weaver/core/services/projectReviewerLinks";
import {
  createUntrackedDocument,
  lockUntracked,
  saveUntrackedDocument,
  writeUntrackedAppearance,
} from "@weaver/core/services/untrackedDocuments";
import {
  listDocumentsToReview,
  listRecentlyReviewed,
} from "@weaver/core/services/documentReview";
import {
  lockProjectMembershipWrites,
  updateMemberRole,
} from "@weaver/core/services/projectMembers";
import {
  committedReviewerCheck,
  createReviewerGroup,
  deleteReviewerGroup,
  setReviewerGroupMembers,
} from "@weaver/core/services/reviewerGroups";
import { toOrganizationRole } from "@weaver/core/roles";
import * as gitStore from "@weaver/git-store";
import { openProjectRepo } from "@weaver/git-store";
import { createPrismaClient } from "../../../../packages/db/src/factory";
import {
  addMembership,
  callerFor,
  getPrisma,
  makeUser,
  resetDb,
  securityContextFor,
} from "./_harness";

const PNG_1X1 = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==",
  "base64",
);
const EMPTY = { type: "doc", content: [{ type: "paragraph" }] };
const BODY = (text: string) => ({
  type: "doc",
  content: [{ type: "paragraph", content: [{ type: "text", text }] }],
});

async function unzip(stream: Readable) {
  const chunks: Buffer[] = [];
  for await (const chunk of stream) chunks.push(chunk as Buffer);
  return JSZip.loadAsync(Buffer.concat(chunks));
}

async function setup(suffix: string) {
  const owner = await makeUser("User", `untracked-owner-${suffix}`);
  const caller = callerFor(owner);
  const { id: projectId } = await caller.project.create({
    name: `Untracked ${suffix}`,
  });
  const actor = {
    ...securityContextFor(owner),
    name: "Owner",
    email: owner.email,
  };
  return { owner, caller, projectId, actor };
}

async function committedFiles(projectId: string) {
  const repo = await openProjectRepo(projectId);
  return repo ? repo.listTrackedFiles() : [];
}

describe("documents kept out of Git", () => {
  beforeEach(async () => {
    await resetDb();
    setJobQueueForTests(new FakeJobQueue());
  });
  afterEach(() => setJobQueueForTests(null));

  it("lists, reads and saves an untracked document beside tracked ones without committing", async () => {
    const { caller, projectId } = await setup("basic");
    await caller.folder.create({ projectId, parentPath: [], name: "Guides" });
    const tracked = await caller.document.create({
      projectId,
      folderPath: ["guides"],
      title: "Runbook",
      contentJson: EMPTY,
    });
    const before = await committedFiles(projectId);
    const created = await caller.document.create({
      projectId,
      folderPath: ["guides"],
      title: "Scratch notes",
      contentJson: BODY("first draft"),
      untracked: true,
    });
    expect(created.path).toBe("guides/scratch-notes.md");
    expect(await committedFiles(projectId)).toEqual(before);

    const tree = await caller.folder.tree({ projectId });
    expect(
      tree.documents.map((document) => [document.id, document.untracked]),
    ).toEqual([
      [tracked.id, false],
      [created.id, true],
    ]);
    expect(tree.documents.find((d) => d.id === created.id)?.index).toBeNull();

    const loaded = await caller.document.get({
      projectId,
      documentId: created.id,
    });
    expect(loaded).toMatchObject({
      untracked: true,
      title: "Scratch notes",
      path: "guides/scratch-notes.md",
      kind: "markdown",
    });
    expect(loaded.baseCommitSha).toMatch(/^[0-9a-f]{40}$/);
    expect(loaded.review).not.toBeNull();

    const saved = await caller.document.update({
      projectId,
      documentId: created.id,
      baseCommitSha: loaded.baseCommitSha,
      title: "Scratch ideas",
      content: { kind: "markdown", contentJson: BODY("second draft") },
    });
    expect(saved.path).toBe("guides/scratch-ideas.md");
    expect(saved.headCommitSha).not.toBe(loaded.baseCommitSha);
    await expect(
      caller.document.update({
        projectId,
        documentId: created.id,
        baseCommitSha: loaded.baseCommitSha,
        content: { kind: "markdown", contentJson: BODY("stale") },
      }),
    ).rejects.toMatchObject({ code: "CONFLICT" });
    expect(await committedFiles(projectId)).toEqual(before);
    await expect(
      caller.document.history({
        projectId,
        documentId: created.id,
        offset: 0,
        limit: 20,
      }),
    ).resolves.toEqual({ hasMore: false, entries: [] });
    const refs = await caller.document.resolveRefs({
      projectId,
      ids: [created.id],
    });
    expect(refs).toEqual([
      expect.objectContaining({
        id: created.id,
        title: "Scratch ideas",
        exists: true,
      }),
    ]);
  });

  it("keeps slugs unique across Git and untracked documents", async () => {
    const { caller, projectId } = await setup("slugs");
    await caller.document.create({
      projectId,
      folderPath: [],
      title: "Plan",
      contentJson: EMPTY,
    });
    const untracked = await caller.document.create({
      projectId,
      folderPath: [],
      title: "Plan",
      contentJson: EMPTY,
      untracked: true,
    });
    expect(untracked.slug).toBe("plan-2");
    const tracked = await caller.document.create({
      projectId,
      folderPath: [],
      title: "Plan",
      contentJson: EMPTY,
    });
    expect(tracked.slug).toBe("plan-3");
  });

  it("puts everything inside an untracked folder out of Git and moves it with tracked folders", async () => {
    const { caller, projectId } = await setup("folders");
    await caller.folder.create({ projectId, parentPath: [], name: "Team" });
    const scratch = await caller.folder.create({
      projectId,
      parentPath: ["team"],
      name: "Scratch",
      untracked: true,
    });
    expect(scratch.path).toEqual(["team", "scratch"]);
    const nestedFolder = await caller.folder.create({
      projectId,
      parentPath: ["team", "scratch"],
      name: "Ideas",
    });
    const nested = await caller.document.create({
      projectId,
      folderPath: nestedFolder.path,
      title: "Idea",
      contentJson: EMPTY,
    });
    const tree = await caller.folder.tree({ projectId });
    expect(tree.untrackedFolders).toEqual([
      "team/scratch",
      "team/scratch/ideas",
    ]);
    expect(tree.folders).toEqual(
      expect.arrayContaining(["team", "team/scratch", "team/scratch/ideas"]),
    );
    expect(tree.folderNames["team/scratch"]).toBe("Scratch");
    expect(tree.documents.find((d) => d.id === nested.id)?.untracked).toBe(
      true,
    );
    expect(
      (await committedFiles(projectId)).some((file) =>
        file.includes("scratch"),
      ),
    ).toBe(false);

    await caller.folder.rename({ projectId, path: ["team"], name: "Crew" });
    const moved = await caller.document.get({
      projectId,
      documentId: nested.id,
    });
    expect(moved.path).toBe("crew/scratch/ideas/idea.md");

    await caller.folder.rename({
      projectId,
      path: ["crew", "scratch"],
      name: "Drafts",
    });
    expect(
      (await caller.document.get({ projectId, documentId: nested.id })).path,
    ).toBe("crew/drafts/ideas/idea.md");

    await expect(
      caller.folder.delete({ projectId, path: ["crew"] }),
    ).rejects.toMatchObject({ code: "PRECONDITION_FAILED" });
    await expect(
      caller.folder.delete({ projectId, path: ["crew", "drafts"] }),
    ).rejects.toMatchObject({ code: "PRECONDITION_FAILED" });

    const tracked = await caller.document.create({
      projectId,
      folderPath: ["crew"],
      title: "Tracked",
      contentJson: EMPTY,
    });
    await expect(
      caller.document.move({
        projectId,
        documentId: tracked.id,
        folderPath: ["crew", "drafts"],
      }),
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });

    await caller.document.move({
      projectId,
      documentId: nested.id,
      folderPath: [],
    });
    expect(
      (await caller.document.get({ projectId, documentId: nested.id })).path,
    ).toBe("idea.md");
    await caller.folder.delete({
      projectId,
      path: ["crew", "drafts", "ideas"],
    });
    await caller.folder.delete({ projectId, path: ["crew", "drafts"] });
    expect((await caller.folder.tree({ projectId })).untrackedFolders).toEqual(
      [],
    );
    await caller.document.delete({
      projectId,
      documentId: nested.id,
      expectedHeadCommitSha: (
        await caller.document.get({ projectId, documentId: nested.id })
      ).baseCommitSha,
    });
    await expect(
      caller.document.get({ projectId, documentId: nested.id }),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  it("refuses to delete an untracked document over a save the caller has not seen", async () => {
    const { caller, projectId, actor } = await setup("delete-revision");
    const editor = await makeUser("User", "untracked-delete-colleague");
    await addMembership(projectId, editor.id, "Editor");
    const created = await caller.document.create({
      projectId,
      folderPath: [],
      title: "Shared draft",
      contentJson: BODY("first"),
      untracked: true,
    });
    await storeDocumentImage(
      getPrisma(),
      {
        projectId,
        documentId: created.id,
        fileName: "pic.png",
        bytes: PNG_1X1,
      },
      actor,
    );
    const listed = (await caller.folder.tree({ projectId })).documents.find(
      (document) => document.id === created.id,
    )!;
    const saved = await callerFor(editor).document.update({
      projectId,
      documentId: created.id,
      baseCommitSha: listed.headCommitSha,
      content: { kind: "markdown", contentJson: BODY("colleague's save") },
    });

    await expect(
      caller.document.delete({
        projectId,
        documentId: created.id,
        expectedHeadCommitSha: listed.headCommitSha,
      }),
    ).rejects.toMatchObject({
      code: "CONFLICT",
      cause: { details: { headCommitSha: saved.headCommitSha } },
    });
    await expect(
      caller.document.delete({ projectId, documentId: created.id }),
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(
      await getPrisma().untrackedFile.count({ where: { projectId } }),
    ).toBe(1);
    expect(
      (await caller.document.get({ projectId, documentId: created.id }))
        .baseCommitSha,
    ).toBe(saved.headCommitSha);

    await caller.document.delete({
      projectId,
      documentId: created.id,
      expectedHeadCommitSha: saved.headCommitSha,
    });
    await expect(
      caller.document.get({ projectId, documentId: created.id }),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(
      await getPrisma().untrackedFile.count({ where: { projectId } }),
    ).toBe(0);
  });

  it("reviews, sets properties and appearance on an untracked document", async () => {
    const { caller, owner, projectId } = await setup("header");
    const editor = await makeUser("User", "untracked-editor-header");
    await addMembership(projectId, editor.id, "Editor");
    const created = await caller.document.create({
      projectId,
      folderPath: [],
      title: "Checklist",
      contentJson: EMPTY,
      untracked: true,
    });
    const loaded = await caller.document.get({
      projectId,
      documentId: created.id,
    });
    await expect(
      caller.document.reviewPermissions({ projectId, documentId: created.id }),
    ).resolves.toEqual({ canMarkReviewed: true, canEditReview: true });
    await expect(
      callerFor(editor).document.reviewPermissions({
        projectId,
        documentId: created.id,
      }),
    ).resolves.toEqual({ canMarkReviewed: false, canEditReview: false });

    const reviewed = await caller.document.markReviewed({
      projectId,
      documentId: created.id,
      expectedHeadCommitSha: loaded.baseCommitSha,
    });
    const afterReview = await caller.document.get({
      projectId,
      documentId: created.id,
    });
    expect(afterReview.baseCommitSha).toBe(reviewed.headCommitSha);
    expect(afterReview.review?.reviewedBy?.id).toBe(owner.id);
    const tree = await caller.folder.tree({ projectId });
    expect(tree.documents[0]?.lastReviewedAt).not.toBeNull();

    const settings = await caller.document.setReview({
      projectId,
      documentId: created.id,
      expectedHeadCommitSha: reviewed.headCommitSha,
      everyMonths: 3,
    });
    const withProperties = await caller.document.setProperties({
      projectId,
      documentId: created.id,
      expectedHeadCommitSha: settings.headCommitSha,
      properties: { type: "checklist", summary: "Weekly checks" },
    });
    const appearance = await caller.appearance.set({
      target: { projectId, kind: "document", id: created.id },
      expectedRevision: withProperties.headCommitSha,
      patch: { backgroundColor: "#dbeafe" },
    });
    const final = await caller.document.get({
      projectId,
      documentId: created.id,
    });
    expect(final.baseCommitSha).toBe(appearance.revision);
    expect(final.review?.everyMonths).toBe(3);
    expect(final.properties).toMatchObject({
      type: "checklist",
      summary: "Weekly checks",
    });
    expect(final.appearance).toMatchObject({ backgroundColor: "#dbeafe" });
    expect(await committedFiles(projectId)).not.toContain("checklist.md");
  });

  it("stores, serves and downloads images and files of untracked content", async () => {
    const { caller, projectId, actor } = await setup("files");
    const db = getPrisma();
    await caller.folder.create({
      projectId,
      parentPath: [],
      name: "Private",
      untracked: true,
    });
    const created = await caller.document.create({
      projectId,
      folderPath: ["private"],
      title: "Diagram",
      contentJson: EMPTY,
    });
    const stored = await storeDocumentImage(
      db,
      {
        projectId,
        documentId: created.id,
        fileName: "chart.png",
        bytes: PNG_1X1,
      },
      actor,
    );
    expect(stored).toMatchObject({
      src: "diagram.assets/chart.png",
      path: "private/diagram.assets/chart.png",
    });
    const served = await readProjectImage(
      db,
      { projectId, segments: stored.path.split("/"), at: "a".repeat(40) },
      actor,
    );
    expect(served?.bytes.equals(PNG_1X1)).toBe(true);

    const file = await readDocumentFile(
      db,
      { projectId, documentId: created.id },
      actor,
    );
    expect(file.fileName).toBe("diagram.md");
    expect(file.bytes.toString("utf8")).toContain("Diagram");

    const single = await unzip(
      (
        await createDocumentArchive(
          db,
          { projectId, documentId: created.id },
          actor,
        )
      ).stream,
    );
    expect(Object.keys(single.files).sort()).toEqual([
      "diagram.assets/",
      "diagram.assets/chart.png",
      "diagram.md",
    ]);

    const folder = await unzip(
      (
        await createFolderArchive(
          db,
          { projectId, folderPath: ["private"] },
          actor,
        )
      ).stream,
    );
    expect(Object.keys(folder.files)).toEqual(
      expect.arrayContaining([
        "private/diagram.md",
        "private/diagram.assets/chart.png",
        "private/.folder.json",
      ]),
    );

    await caller.document.update({
      projectId,
      documentId: created.id,
      baseCommitSha: (
        await caller.document.get({ projectId, documentId: created.id })
      ).baseCommitSha,
      title: "Chart",
      content: {
        kind: "markdown",
        contentJson: {
          type: "doc",
          content: [
            {
              type: "image",
              attrs: { src: "diagram.assets/chart.png", alt: "chart" },
            },
          ],
        },
      },
    });
    const renamed = await caller.document.get({
      projectId,
      documentId: created.id,
    });
    expect(renamed.path).toBe("private/chart.md");
    expect(JSON.stringify(renamed.content)).toContain("chart.assets/chart.png");
    expect(
      await readProjectImage(
        db,
        { projectId, segments: ["private", "chart.assets", "chart.png"] },
        actor,
      ),
    ).not.toBeNull();
    expect(await committedFiles(projectId)).toEqual(
      expect.not.arrayContaining([expect.stringContaining("private")]),
    );
  });

  it("denies writes to Viewers and reads to outsiders", async () => {
    const { caller, projectId } = await setup("access");
    const viewer = await makeUser("User", "untracked-viewer");
    const outsider = await makeUser("User", "untracked-outsider");
    await addMembership(projectId, viewer.id, "Viewer");
    const created = await caller.document.create({
      projectId,
      folderPath: [],
      title: "Secret",
      contentJson: EMPTY,
      untracked: true,
    });
    const loaded = await callerFor(viewer).document.get({
      projectId,
      documentId: created.id,
    });
    await expect(
      callerFor(viewer).document.update({
        projectId,
        documentId: created.id,
        baseCommitSha: loaded.baseCommitSha,
        content: { kind: "markdown", contentJson: BODY("changed") },
      }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(
      callerFor(viewer).document.create({
        projectId,
        folderPath: [],
        title: "Viewer draft",
        contentJson: EMPTY,
        untracked: true,
      }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(
      callerFor(outsider).document.get({ projectId, documentId: created.id }),
    ).rejects.toMatchObject({
      code: expect.stringMatching(/NOT_FOUND|FORBIDDEN/),
    });
  });
});

describe("folders and downloads of content kept out of Git", () => {
  beforeEach(async () => {
    await resetDb();
    setJobQueueForTests(new FakeJobQueue());
  });
  afterEach(() => setJobQueueForTests(null));

  it("reports a tracked folder move whose untracked content could not follow", async () => {
    const db = getPrisma();
    const { caller, projectId } = await setup("carry-fails");
    await caller.folder.create({ projectId, parentPath: [], name: "Team" });
    const draft = await caller.document.create({
      projectId,
      folderPath: ["team"],
      title: "Draft",
      contentJson: EMPTY,
      untracked: true,
    });
    await db.$executeRawUnsafe(
      `CREATE FUNCTION weaver_test_refuse_update() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'refused'; END $$`,
    );
    await db.$executeRawUnsafe(
      `CREATE TRIGGER weaver_test_refuse_update BEFORE UPDATE ON "UntrackedDocument" FOR EACH ROW EXECUTE FUNCTION weaver_test_refuse_update()`,
    );
    try {
      await expect(
        caller.folder.rename({ projectId, path: ["team"], name: "Crew" }),
      ).rejects.toMatchObject({ code: "INTERNAL_SERVER_ERROR" });
    } finally {
      await db.$executeRawUnsafe(
        `DROP TRIGGER weaver_test_refuse_update ON "UntrackedDocument"`,
      );
      await db.$executeRawUnsafe(`DROP FUNCTION weaver_test_refuse_update()`);
    }
    // Moving the folder back reunites it with the content that stayed behind.
    await caller.folder.rename({ projectId, path: ["crew"], name: "Team" });
    expect(
      (await caller.document.get({ projectId, documentId: draft.id })).path,
    ).toBe("team/draft.md");
    expect((await caller.folder.tree({ projectId })).folders).toContain("team");
  });

  it("applies the archive limits before loading untracked content", async () => {
    const db = getPrisma();
    const { caller, projectId, actor } = await setup("archive-limits");
    await caller.folder.create({ projectId, parentPath: [], name: "Team" });
    const draft = await caller.document.create({
      projectId,
      folderPath: ["team"],
      title: "Draft",
      contentJson: EMPTY,
      untracked: true,
    });
    const big = Buffer.concat([PNG_1X1, Buffer.alloc(5_000)]);
    await db.untrackedFile.create({
      data: {
        projectId,
        path: "team/draft.assets/big.png",
        bytes: big,
        sha: "b".repeat(40),
      },
    });
    const reads: string[] = [];
    const contentModels = new Set([
      "untrackedDocument",
      "untrackedFolder",
      "untrackedFile",
    ]);
    const watched = new Proxy(db, {
      get(target, prop) {
        const value: unknown = Reflect.get(target, prop);
        if (typeof prop === "string" && contentModels.has(prop))
          return new Proxy(value as object, {
            get(model, method) {
              const fn: unknown = Reflect.get(model, method);
              if (typeof fn !== "function") return fn;
              return (...args: unknown[]) => {
                reads.push(`${prop}.${String(method)}`);
                return (fn as (...a: unknown[]) => unknown).apply(model, args);
              };
            },
          });
        return typeof value === "function"
          ? (value as (...a: unknown[]) => unknown).bind(target)
          : value;
      },
    });
    const repo = (await openProjectRepo(projectId))!;
    await expect(
      archiveFolderInRepo(repo, {
        folderPath: ["team"],
        rootName: "team",
        limits: { maxFiles: 100, maxBytes: 2_000 },
        untracked: { db: watched, projectId },
      }),
    ).rejects.toMatchObject({
      code: "BAD_REQUEST",
      details: { reason: "PAYLOAD_TOO_LARGE" },
    });
    expect(reads).toEqual([]);

    const zip = await unzip(
      (
        await createFolderArchive(
          db,
          { projectId, folderPath: ["team"] },
          actor,
        )
      ).stream,
    );
    expect(
      (await zip.file("team/draft.assets/big.png")!.async("uint8array"))
        .byteLength,
    ).toBe(big.byteLength);
    expect(await zip.file("team/draft.md")!.async("string")).toContain(
      draft.id,
    );
  });

  it("keeps an untracked folder off the reserved tables root", async () => {
    const { caller, projectId } = await setup("reserved-root");
    await expect(
      caller.folder.create({
        projectId,
        parentPath: [],
        name: "Tables",
        untracked: true,
      }),
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await caller.folder.create({
      projectId,
      parentPath: [],
      name: "Scratch",
      untracked: true,
    });
    await expect(
      caller.folder.rename({ projectId, path: ["scratch"], name: "Tables" }),
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect((await caller.folder.tree({ projectId })).untrackedFolders).toEqual([
      "scratch",
    ]);
  });

  it("puts untracked documents into the review queue beside tracked ones", async () => {
    const { owner, caller, projectId } = await setup("review-queue");
    const viewer = await makeUser("User", "untracked-queue-viewer");
    await addMembership(projectId, viewer.id, "Viewer");
    const reader = callerFor(viewer);
    const readerActor = securityContextFor(viewer);
    const reviewers = [{ type: "user" as const, id: viewer.id }];
    const ids: string[] = [];
    for (const [index, untracked] of [false, true, false, true].entries()) {
      const created = await caller.document.create({
        projectId,
        folderPath: [],
        title: `Page ${index}`,
        contentJson: BODY("text"),
        untracked,
      });
      await caller.document.setReview({
        projectId,
        documentId: created.id,
        expectedHeadCommitSha: created.headCommitSha,
        reviewers,
      });
      ids.push(created.id);
      const data = { reviewDueAt: new Date(Date.UTC(2021, 0, index + 1)) };
      if (untracked)
        await getPrisma().untrackedDocument.update({
          where: { id: created.id },
          data,
        });
      else
        await getPrisma().document.update({ where: { id: created.id }, data });
    }

    expect(await reader.review.dueCount()).toEqual({
      count: 4,
      isReviewer: true,
    });
    expect((await callerFor(owner).review.dueCount()).count).toBe(0);
    const paged: string[] = [];
    let cursor: string | undefined;
    do {
      const page = await listDocumentsToReview(
        getPrisma(),
        { limit: 1, cursor },
        readerActor,
      );
      expect(page.items).toHaveLength(1);
      paged.push(...page.items.map((item) => item.id));
      cursor = page.nextCursor ?? undefined;
    } while (cursor);
    expect(paged).toEqual(ids);

    // Reviewed in order, so the latest review comes first.
    for (const documentId of ids.slice(0, 2)) {
      const { baseCommitSha } = await reader.document.get({
        projectId,
        documentId,
      });
      await reader.document.markReviewed({
        projectId,
        documentId,
        expectedHeadCommitSha: baseCommitSha,
      });
    }
    expect(await reader.review.dueCount()).toMatchObject({ count: 2 });
    const first = await listRecentlyReviewed(
      getPrisma(),
      { limit: 1 },
      readerActor,
    );
    const second = await listRecentlyReviewed(
      getPrisma(),
      { limit: 1, cursor: first.nextCursor! },
      readerActor,
    );
    expect([...first.items, ...second.items]).toMatchObject([
      { id: ids[1], reviewedBy: { id: viewer.id } },
      { id: ids[0], reviewedBy: { id: viewer.id } },
    ]);
    expect(second.nextCursor).toBeNull();
  });

  it("follows membership changes in the reviewers of untracked documents", async () => {
    const { owner, caller, projectId } = await setup("review-members");
    const viewer = await makeUser("User", "untracked-leaving-viewer");
    await addMembership(projectId, viewer.id, "Viewer");
    const created = await caller.document.create({
      projectId,
      folderPath: [],
      title: "Handover",
      contentJson: BODY("text"),
      untracked: true,
    });
    await caller.document.setReview({
      projectId,
      documentId: created.id,
      expectedHeadCommitSha: created.headCommitSha,
      reviewers: [{ type: "user", id: viewer.id }],
    });
    expect((await callerFor(owner).review.dueCount()).count).toBe(0);

    // Without a reviewer who is still a member, the Owner steps in.
    await getPrisma().$transaction((tx) =>
      unlinkUserFromProjectReview(tx, projectId, viewer.id),
    );
    expect((await callerFor(owner).review.dueCount()).count).toBe(1);
    await getPrisma().$transaction((tx) =>
      linkUserToProjectReview(tx, projectId, viewer.id),
    );
    expect((await callerFor(owner).review.dueCount()).count).toBe(0);
    expect((await callerFor(viewer).review.dueCount()).count).toBe(1);
  });

  it("backfills the reviewers of untracked documents from their headers", async () => {
    const db = getPrisma();
    const { owner, caller, projectId, actor } = await setup("review-backfill");
    const member = await makeUser("User", "untracked-backfill-member");
    await addMembership(projectId, member.id, "Viewer");
    const group = await db.reviewerGroup.create({
      data: {
        projectId,
        name: "Readers",
        members: { create: { userId: member.id } },
      },
    });
    const decoy = 'reviewers: [{"type":"user"}]';
    const contents = [
      { kind: "markdown" as const, contentJson: BODY(decoy) },
      {
        kind: "python" as const,
        text: `#!/usr/bin/env python3\n# ${decoy}\n`,
      },
    ];
    for (const [index, content] of contents.entries()) {
      const created = await createUntrackedDocument(
        db,
        {
          projectId,
          folderPath: [],
          title: `Backfill ${index}${index ? ".py" : ""}`,
          content,
        },
        actor,
      );
      const { headCommitSha } = await caller.document.setReview({
        projectId,
        documentId: created.id,
        expectedHeadCommitSha: created.headCommitSha,
        reviewers: [
          { type: "user", id: member.id },
          { type: "user", id: owner.id },
          { type: "group", id: group.id },
        ],
      });
      await caller.document.markReviewed({
        projectId,
        documentId: created.id,
        expectedHeadCommitSha: headCommitSha,
      });
    }
    const snapshot = async () => ({
      documents: await db.untrackedDocument.findMany({
        orderBy: { id: "asc" },
        select: { id: true, reviewedById: true, reviewedByName: true },
      }),
      reviewers: await db.untrackedDocumentReviewer.findMany({
        orderBy: [{ documentId: "asc" }, { type: "asc" }, { refId: "asc" }],
        omit: { id: true },
      }),
    });
    const written = await snapshot();
    expect(written.reviewers).toHaveLength(6);
    expect(written.documents[0]!.reviewedById).toBe(owner.id);

    await db.untrackedDocumentReviewer.deleteMany();
    await db.untrackedDocument.updateMany({
      data: { reviewedById: null, reviewedByName: null },
    });
    const migration = await readFile(
      new URL(
        "../../../../packages/db/prisma/migrations/20261213100000_untracked_document_reviewers/migration.sql",
        import.meta.url,
      ),
      "utf8",
    );
    const backfill = migration.slice(migration.indexOf("CREATE TEMPORARY"));
    await db.$executeRawUnsafe(`BEGIN; ${backfill}`);
    expect(await snapshot()).toEqual(written);
  });

  it("counts untracked subfolders towards the depth of a moved tracked folder", async () => {
    const { caller, projectId } = await setup("move-depth");
    for (const name of ["a", "b"])
      await caller.folder.create({ projectId, parentPath: [], name });
    const path = ["a"];
    for (let depth = 2; depth <= 10; depth++) {
      await caller.folder.create({
        projectId,
        parentPath: path,
        name: `u${depth}`,
        untracked: true,
      });
      path.push(`u${depth}`);
    }
    await expect(
      caller.folder.move({ projectId, path: ["a"], newParentPath: ["b"] }),
    ).rejects.toMatchObject({
      code: "BAD_REQUEST",
      message: "folder depth exceeds 10",
    });
    // A rename keeps the depth.
    await expect(
      caller.folder.rename({ projectId, path: ["a"], name: "c" }),
    ).resolves.toEqual({ path: ["c"] });
  });

  it("never repeats a revision when a document returns to an earlier state", async () => {
    const { caller, projectId, actor } = await setup("revisions");
    const created = await caller.document.create({
      projectId,
      folderPath: [],
      title: "Icon",
      contentJson: EMPTY,
      untracked: true,
    });
    const write = (revision: string, appearance: Appearance | null) =>
      writeUntrackedAppearance(
        getPrisma(),
        projectId,
        { kind: "document", id: created.id },
        revision,
        () => appearance,
        actor,
      );
    const content = async () =>
      (
        await getPrisma().untrackedDocument.findUniqueOrThrow({
          where: { id: created.id },
        })
      ).content;
    const original = await content();
    const colored = await write(created.headCommitSha, {
      backgroundColor: "#112233",
    });
    const cleared = await write(colored.revision, null);
    expect(await content()).toBe(original);
    expect(
      new Set([created.headCommitSha, colored.revision, cleared.revision]).size,
    ).toBe(3);
  });

  type Caller = ReturnType<typeof callerFor>;
  it.each<{
    what: string;
    move: (caller: Caller, projectId: string, id: string) => Promise<unknown>;
    path: string;
  }>([
    {
      what: "the document itself",
      move: (caller, projectId, documentId) =>
        caller.document.move({ projectId, documentId, folderPath: ["other"] }),
      path: "other/draft.md",
    },
    {
      what: "its folder outside Git",
      move: (caller, projectId) =>
        caller.folder.rename({
          projectId,
          path: ["team", "vault"],
          name: "Safe",
        }),
      path: "team/safe/draft.md",
    },
    {
      what: "a folder in Git above it",
      move: (caller, projectId) =>
        caller.folder.rename({ projectId, path: ["team"], name: "Crew" }),
      path: "crew/vault/draft.md",
    },
  ])(
    "gives a moved document a new revision and still accepts an open draft ($what)",
    async ({ move, path }) => {
      const { caller, projectId } = await setup("moved-revision");
      await caller.folder.create({ projectId, parentPath: [], name: "Other" });
      await caller.folder.create({ projectId, parentPath: [], name: "Team" });
      await caller.folder.create({
        projectId,
        parentPath: ["team"],
        name: "Vault",
        untracked: true,
      });
      const created = await caller.document.create({
        projectId,
        folderPath: ["team", "vault"],
        title: "Draft",
        contentJson: BODY("first"),
        untracked: true,
      });

      await move(caller, projectId, created.id);

      const input = { projectId, documentId: created.id };
      const moved = await caller.document.get(input);
      expect(moved.path).toBe(path);
      // An open editor takes over a document only when its revision is new.
      expect(moved.baseCommitSha).toMatch(/^[0-9a-f]{40}$/);
      expect(moved.baseCommitSha).not.toBe(created.headCommitSha);

      const save = (baseCommitSha: string, text: string) =>
        caller.document.update({
          ...input,
          baseCommitSha,
          content: { kind: "markdown", contentJson: BODY(text) },
        });
      expect((await save(created.headCommitSha, "from the draft")).path).toBe(
        path,
      );
      await expect(save(moved.baseCommitSha, "too late")).rejects.toMatchObject(
        { code: "CONFLICT" },
      );
    },
  );

  it("renames a document with cross-references on a single database connection", async () => {
    const { caller, projectId, actor } = await setup("one-connection");
    const target = await caller.document.create({
      projectId,
      folderPath: [],
      title: "Target",
      contentJson: EMPTY,
    });
    const contentJson = {
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [
            {
              type: "crossref",
              attrs: {
                targetType: "document",
                targetId: target.id,
                label: null,
              },
            },
          ],
        },
      ],
    };
    const created = await caller.document.create({
      projectId,
      folderPath: [],
      title: "Source",
      contentJson,
      untracked: true,
    });
    const single = createPrismaClient({
      connectionString: process.env.DATABASE_URL!,
      max: 1,
      statementTimeoutMs: 30_000,
      log: [],
    });
    try {
      await expect(
        saveUntrackedDocument(
          single,
          {
            projectId,
            documentId: created.id,
            baseCommitSha: created.headCommitSha,
            title: "Renamed",
            content: { kind: "markdown", contentJson },
          },
          actor,
        ),
      ).resolves.toMatchObject({ path: "renamed.md" });
    } finally {
      await single.$disconnect();
    }
  });
});

describe("importing many folders into a folder kept out of Git", () => {
  beforeEach(async () => {
    await resetDb();
    setJobQueueForTests(new FakeJobQueue());
  });
  afterEach(() => setJobQueueForTests(null));

  it("creates 1,000 folders in one import", async () => {
    const db = getPrisma();
    const { caller, projectId, actor } = await setup("many-folders");
    // A tracked folder, so the project has committed folders to look through.
    await caller.folder.create({ projectId, parentPath: [], name: "Team" });
    await caller.folder.create({
      projectId,
      parentPath: [],
      name: "Vault",
      untracked: true,
    });
    const folderMetadata = Object.fromEntries(
      Array.from({ length: 1000 }, (_, index) => [
        `vault/f${index}`,
        newFolderMetadata(
          `F${index}`,
          { id: actor.userId, name: "Owner" },
          new Date(),
        ),
      ]),
    );

    await importArchiveFolders(
      db,
      { projectId, folderPath: ["vault"], folderNames: {}, folderMetadata },
      actor,
    );

    expect(await db.untrackedFolder.count({ where: { projectId } })).toBe(1001);
    expect(await committedFiles(projectId)).not.toContain(
      "vault/f0/.folder.json",
    );
  }, 60_000);

  it("refuses a folder where a document outside Git has its name", async () => {
    const db = getPrisma();
    const { caller, projectId, actor } = await setup("folder-taken");
    await caller.folder.create({
      projectId,
      parentPath: [],
      name: "Vault",
      untracked: true,
    });
    await caller.document.create({
      projectId,
      folderPath: ["vault"],
      title: "Plan",
      contentJson: EMPTY,
    });
    const meta = (name: string) =>
      newFolderMetadata(name, { id: actor.userId, name: "Owner" }, new Date());

    await expect(
      importArchiveFolders(
        db,
        {
          projectId,
          folderPath: ["vault"],
          folderNames: {},
          folderMetadata: {
            "vault/new": meta("New"),
            "vault/plan": meta("Plan"),
          },
        },
        actor,
      ),
    ).rejects.toMatchObject({ code: "CONFLICT" });
    expect(await db.untrackedFolder.count({ where: { projectId } })).toBe(1);
  });
});

describe("content in Git and outside Git changed at the same moment", () => {
  beforeEach(async () => {
    await resetDb();
    setJobQueueForTests(new FakeJobQueue());
  });
  afterEach(() => {
    vi.restoreAllMocks();
    setJobQueueForTests(null);
  });

  async function waitingForTheProject() {
    const [row] = await getPrisma().$queryRaw<Array<{ waiting: number }>>`
      SELECT count(*)::int AS waiting FROM pg_locks
      WHERE locktype = 'advisory' AND NOT granted
        AND database = (SELECT oid FROM pg_database WHERE datname = current_database())`;
    return row!.waiting;
  }

  const someoneWaitsForTheProject = async () =>
    (await waitingForTheProject()) > 0;

  /** Starts `other` when the Git write has made its checks and is about to commit. */
  async function beforeCommitOf<T>(
    write: () => Promise<unknown>,
    other: () => Promise<T>,
  ): Promise<PromiseSettledResult<T>> {
    const original = gitStore.withProjectRepo;
    let running: Promise<PromiseSettledResult<T>> | undefined;
    vi.spyOn(gitStore, "withProjectRepo").mockImplementation((projectId, fn) =>
      original(projectId, (repo) =>
        fn({
          ...repo,
          commitAll: async (...args) => {
            let settled = false;
            running ??= Promise.allSettled([other()]).then(([result]) => {
              settled = true;
              return result!;
            });
            await vi.waitFor(
              async () =>
                expect(settled || (await someoneWaitsForTheProject())).toBe(
                  true,
                ),
              { timeout: 8000, interval: 20 },
            );
            return repo.commitAll(...args);
          },
        }),
      ),
    );
    await write();
    return running!;
  }

  it("gives both new documents a slug of their own", async () => {
    const { caller, projectId } = await setup("race-create");
    const create = (untracked: boolean) =>
      caller.document.create({
        projectId,
        folderPath: [],
        title: "Plan",
        contentJson: EMPTY,
        untracked,
      });

    const outside = await beforeCommitOf(
      () => create(false),
      () => create(true),
    );

    expect(outside).toMatchObject({
      status: "fulfilled",
      value: { slug: "plan-2" },
    });
  });

  it("gives a renamed document a slug that a new one in Git does not have", async () => {
    const { caller, projectId } = await setup("race-rename");
    const notes = await caller.document.create({
      projectId,
      folderPath: [],
      title: "Notes",
      contentJson: EMPTY,
      untracked: true,
    });

    const renamed = await beforeCommitOf(
      () =>
        caller.document.create({
          projectId,
          folderPath: [],
          title: "Plan",
          contentJson: EMPTY,
        }),
      () =>
        caller.document.update({
          projectId,
          documentId: notes.id,
          baseCommitSha: notes.headCommitSha,
          title: "Plan",
          content: { kind: "markdown", contentJson: EMPTY },
        }),
    );

    expect(renamed).toMatchObject({
      status: "fulfilled",
      value: { slug: "plan-2" },
    });
  });

  it("saves without waiting for a Git writer while the slug stays", async () => {
    const { caller, projectId } = await setup("race-save");
    const notes = await caller.document.create({
      projectId,
      folderPath: [],
      title: "Notes",
      contentJson: EMPTY,
      untracked: true,
    });

    const saved = await gitStore.withProjectRepo(projectId, () =>
      caller.document.update({
        projectId,
        documentId: notes.id,
        baseCommitSha: notes.headCommitSha,
        title: "Notes!",
        content: { kind: "markdown", contentJson: BODY("second draft") },
      }),
    );

    expect(saved.slug).toBe("notes");
  });

  it("checks who may review once the write has its turn", async () => {
    const db = getPrisma();
    const { caller, projectId } = await setup("race-reviewer");
    const second = await makeUser("User", "untracked-second-owner");
    const former = await makeUser("User", "untracked-former-reviewer");
    await addMembership(projectId, second.id, "Owner");
    await addMembership(projectId, former.id, "Viewer");
    const notes = await caller.document.create({
      projectId,
      folderPath: [],
      title: "Notes",
      contentJson: EMPTY,
      untracked: true,
    });
    const { headCommitSha } = await caller.document.setReview({
      projectId,
      documentId: notes.id,
      expectedHeadCommitSha: notes.headCommitSha,
      reviewers: [{ type: "user", id: former.id }],
    });
    // No named reviewer is left, so every Owner may review.
    const { organizationId } = await db.project.findUniqueOrThrow({
      where: { id: projectId },
    });
    await db.member.deleteMany({
      where: { organizationId, userId: former.id },
    });

    let reviewing: Promise<PromiseSettledResult<unknown>[]> | undefined;
    await db.$transaction(
      async (tx) => {
        await lockUntracked(tx, projectId);
        reviewing = Promise.allSettled([
          callerFor(second).document.markReviewed({
            projectId,
            documentId: notes.id,
            expectedHeadCommitSha: headCommitSha,
          }),
        ]);
        await vi.waitFor(
          async () => expect(await someoneWaitsForTheProject()).toBe(true),
          { timeout: 8000, interval: 20 },
        );
        await db.member.updateMany({
          where: { organizationId, userId: second.id },
          data: { role: toOrganizationRole("Viewer") },
        });
      },
      { timeout: 15_000 },
    );

    expect(await reviewing).toMatchObject([
      { status: "rejected", reason: { code: "FORBIDDEN" } },
    ]);
  });

  /** A document that only the one member of a group may review, and an Owner outside that group. */
  async function reviewedByGroup(suffix: string, untracked: boolean) {
    const { owner, caller, projectId } = await setup(suffix);
    const outsider = await makeUser("User", `${suffix}-outsider`);
    const reviewer = await makeUser("User", `${suffix}-reviewer`);
    await addMembership(projectId, outsider.id, "Owner");
    await addMembership(projectId, reviewer.id, "Editor");
    const ownerContext = securityContextFor(owner);
    const group = await createReviewerGroup(
      getPrisma(),
      { projectId, name: "Reviewers", memberIds: [reviewer.id] },
      ownerContext,
    );
    const notes = await caller.document.create({
      projectId,
      folderPath: [],
      title: "Notes",
      contentJson: EMPTY,
      untracked,
    });
    const { headCommitSha } = await caller.document.setReview({
      projectId,
      documentId: notes.id,
      expectedHeadCommitSha: notes.headCommitSha,
      reviewers: [{ type: "group", id: group.id }],
    });
    const review = () =>
      callerFor(outsider).document.markReviewed({
        projectId,
        documentId: notes.id,
        expectedHeadCommitSha: headCommitSha,
      });
    const demote = () =>
      updateMemberRole(
        getPrisma(),
        { projectId, userId: outsider.id, role: "Viewer" },
        ownerContext,
      );
    const emptyGroup = () =>
      setReviewerGroupMembers(
        getPrisma(),
        { projectId, groupId: group.id, memberIds: [] },
        ownerContext,
      );
    const stored = () =>
      caller.document.get({ projectId, documentId: notes.id });
    return {
      projectId,
      headCommitSha,
      outsiderId: outsider.id,
      groupId: group.id,
      review,
      demote,
      emptyGroup,
      stored,
    };
  }

  it("never joins a role and a group that did not exist together", async () => {
    const f = await reviewedByGroup("race-mixed", true);
    const db = getPrisma();
    const { organizationId } = await db.project.findUniqueOrThrow({
      where: { id: f.projectId },
    });
    /** The Owner loses the role and the group its member between two reads. */
    const changing = new Proxy(db, {
      get: (client, key) =>
        key === "reviewerGroup"
          ? new Proxy(client.reviewerGroup, {
              get: (model, method) =>
                method === "findMany"
                  ? async (args: never) => {
                      await db.member.updateMany({
                        where: { organizationId, userId: f.outsiderId },
                        data: { role: toOrganizationRole("Viewer") },
                      });
                      await db.reviewerGroupMember.deleteMany({
                        where: { groupId: f.groupId },
                      });
                      return model.findMany(args);
                    }
                  : (Reflect.get(model, method) as unknown),
            })
          : (Reflect.get(client, key) as unknown),
    });

    const isReviewer = await committedReviewerCheck(
      changing,
      f.projectId,
      f.outsiderId,
    );

    expect(
      isReviewer({
        reviewers: [{ type: "group", id: f.groupId, name: "Reviewers" }],
        everyMonths: 12,
        since: new Date().toISOString(),
        lastReviewed: null,
        reviewedBy: null,
      }),
    ).toBe(false);
  });

  it.each(["before", "after"] as const)(
    "lets membership changes run %s a review outside Git, never during it",
    async (order) => {
      const f = await reviewedByGroup(`race-order-${order}`, true);
      const change = async () => {
        await f.demote();
        await f.emptyGroup();
      };
      const settle = (run: () => Promise<unknown>) =>
        Promise.allSettled([run()]).then(([result]) => result);
      const waiting = (count: number) =>
        vi.waitFor(
          async () => expect(await waitingForTheProject()).toBe(count),
          {
            timeout: 8000,
            interval: 20,
          },
        );

      let review: Promise<PromiseSettledResult<unknown>> | undefined;
      let changes: Promise<PromiseSettledResult<unknown>> | undefined;
      await getPrisma().$transaction(
        async (tx) => {
          if (order === "before") {
            await lockProjectMembershipWrites(tx, f.projectId);
            review = settle(f.review);
            await waiting(1);
            return;
          }
          await lockUntracked(tx, f.projectId);
          review = settle(f.review);
          await waiting(1);
          // The review holds the members, so nothing changes under its check.
          changes = settle(change);
          await waiting(2);
        },
        { timeout: 20_000 },
      );
      changes ??= settle(change);

      expect(await review).toMatchObject({
        status: "rejected",
        reason: { code: "FORBIDDEN" },
      });
      expect(await changes).toMatchObject({ status: "fulfilled" });
      const stored = await f.stored();
      expect(stored.review?.lastReviewedAt ?? null).toBeNull();
      expect(stored.baseCommitSha).toBe(f.headCommitSha);
    },
  );

  it("deletes a reviewer group only while no review is being checked", async () => {
    const f = await reviewedByGroup("race-group-delete", true);
    const group = await getPrisma().reviewerGroup.findFirstOrThrow({
      where: { projectId: f.projectId },
    });
    const { organization } = await getPrisma().project.findUniqueOrThrow({
      where: { id: f.projectId },
      select: {
        organization: {
          select: { members: { where: { role: toOrganizationRole("Owner") } } },
        },
      },
    });
    const owner = await getPrisma().user.findUniqueOrThrow({
      where: { id: organization.members[0]!.userId },
    });

    let deleted = false;
    let deleting: Promise<void> | undefined;
    await getPrisma().$transaction(
      async (tx) => {
        await lockProjectMembershipWrites(tx, f.projectId);
        deleting = deleteReviewerGroup(
          getPrisma(),
          { projectId: f.projectId, groupId: group.id },
          securityContextFor(owner),
        ).then(() => {
          deleted = true;
        });
        await vi.waitFor(
          async () =>
            expect(deleted || (await someoneWaitsForTheProject())).toBe(true),
          { timeout: 8000, interval: 20 },
        );
        expect(deleted).toBe(false);
      },
      { timeout: 15_000 },
    );
    await deleting;
    expect(deleted).toBe(true);
  });

  it.each(["create", "move", "createFolder", "moveFolder"] as const)(
    "puts nothing into a folder that is being deleted (%s)",
    async (action) => {
      const { caller, projectId } = await setup(`race-delete-${action}`);
      await caller.folder.create({ projectId, parentPath: [], name: "Team" });
      const draft = await caller.document.create({
        projectId,
        folderPath: [],
        title: "Draft",
        contentJson: EMPTY,
        untracked: true,
      });
      await caller.folder.create({
        projectId,
        parentPath: [],
        name: "Scratch",
        untracked: true,
      });

      const added = await beforeCommitOf<unknown>(
        () => caller.folder.delete({ projectId, path: ["team"] }),
        () =>
          ({
            create: () =>
              caller.document.create({
                projectId,
                folderPath: ["team"],
                title: "Late",
                contentJson: EMPTY,
                untracked: true,
              }),
            move: () =>
              caller.document.move({
                projectId,
                documentId: draft.id,
                folderPath: ["team"],
              }),
            createFolder: () =>
              caller.folder.create({
                projectId,
                parentPath: ["team"],
                name: "Late",
                untracked: true,
              }),
            moveFolder: () =>
              caller.folder.move({
                projectId,
                path: ["scratch"],
                newParentPath: ["team"],
              }),
          })[action](),
      );

      expect(added).toMatchObject({
        status: "rejected",
        reason: { code: "NOT_FOUND" },
      });
      const tree = await caller.folder.tree({ projectId });
      expect(tree.folders).toEqual(["scratch"]);
      expect(tree.documents.map(({ path }) => path)).toEqual(["draft.md"]);
    },
  );

  it.each(["create", "rename"] as const)(
    "refuses a folder that is being created in Git (%s)",
    async (action) => {
      const { caller, projectId } = await setup(`race-folder-${action}`);
      await caller.folder.create({
        projectId,
        parentPath: [],
        name: "Scratch",
        untracked: true,
      });

      const outside = await beforeCommitOf<unknown>(
        () => caller.folder.create({ projectId, parentPath: [], name: "Team" }),
        () =>
          action === "create"
            ? caller.folder.create({
                projectId,
                parentPath: [],
                name: "Team",
                untracked: true,
              })
            : caller.folder.rename({
                projectId,
                path: ["scratch"],
                name: "Team",
              }),
      );

      expect(outside).toMatchObject({
        status: "rejected",
        reason: { code: "CONFLICT" },
      });
      expect(
        (await caller.folder.tree({ projectId })).untrackedFolders,
      ).toEqual(["scratch"]);
    },
  );
});
