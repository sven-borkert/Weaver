import { statfs } from "node:fs/promises";
import type { NextRequest } from "next/server";
import { db } from "@weaver/db";
import { parseUuid } from "@weaver/core/security/uuid";
import { checkUploadRateLimit } from "@weaver/core/ingestion/rateLimit";
import { reserveUpload } from "@weaver/core/ingestion/uploadReservations";
import { createSessionSecurityContext } from "@weaver/core/security/context";
import {
  importArchiveFolders,
  importDocumentArchiveEntry,
} from "@weaver/core/services/documentImport";
import { assertProjectRole } from "@weaver/core/services/projectAccess";

import { env } from "~/env";
import { getSessionUser } from "~/server/auth";
import {
  archiveImportBudget,
  ArchiveRateLimit,
} from "~/server/documents/archiveImportBudget";
import {
  MAX_ARCHIVE_IMPORT_BODY_BYTES,
  parseArchiveImportForm,
} from "~/server/documents/archiveImportFields";
import { sameOrigin } from "~/server/http/sameOrigin";
import {
  problem,
  uploadErrorResponse,
} from "~/server/ingestion/multipartUpload";

export const dynamic = "force-dynamic";

const activeImports = new Set<string>();
const MAX_ACTIVE_IMPORTS = 2;

export async function POST(
  req: NextRequest,
  ctx: { params: Promise<{ projectId: string }> },
): Promise<Response> {
  const user = await getSessionUser(req.headers);
  if (!user) return problem(401, "unauthorized");
  if (user.mustChangePassword) return problem(403, "password change required");
  if (!sameOrigin(req)) return problem(403, "same-origin request required");
  const projectId = parseUuid((await ctx.params).projectId);
  if (!projectId) return problem(404, "not found");
  const length = req.headers.get("content-length");
  if (!length || !/^\d+$/.test(length))
    return problem(411, "content-length is required");
  const bytes = Number(length);
  if (bytes > MAX_ARCHIVE_IMPORT_BODY_BYTES)
    return problem(413, "document exceeds the import size limit");

  const actor = {
    ...createSessionSecurityContext({
      userId: user.id,
      globalRole: user.role,
      sessionId: user.sessionId,
    }),
    name: user.name ?? null,
    email: user.email,
  };
  let reservation: Awaited<ReturnType<typeof reserveUpload>> | undefined;
  let admitted = false;
  try {
    await assertProjectRole(db, projectId, actor, "Editor");
    // ZIPs send one request per document, so charge in half-MiB units in a separate bucket.
    const admit = archiveImportBudget(
      (units) => checkUploadRateLimit(db, user.id, "archive", 1024, units),
      async () => {
        const space = await statfs(env.WEAVER_DATA_DIR);
        return space.bavail * space.bsize - env.WEAVER_INGESTION_MIN_FREE_BYTES;
      },
    );
    // Refused before the charge: the browser repeats a busy request.
    if (activeImports.has(user.id) || activeImports.size >= MAX_ACTIVE_IMPORTS)
      return problem(
        503,
        "archive import is busy",
        {},
        { "retry-after": "5", "x-weaver-archive": "busy" },
      );
    activeImports.add(user.id);
    admitted = true;
    const declaredBytes = await admit(bytes);
    reservation = await reserveUpload(db, {
      userId: user.id,
      projectId,
      declaredBytes,
      quotaBytes: env.WEAVER_INGESTION_PROJECT_QUOTA_BYTES,
      includeDocuments: true,
    });
    const parsed = await parseArchiveImportForm(
      req,
      bytes,
      env.WEAVER_DOCUMENT_IMAGE_MAX_BYTES,
    );
    await reservation.consume(declaredBytes);
    if (parsed.target.mode === "folders") {
      const result = await importArchiveFolders(
        db,
        { projectId, ...parsed },
        actor,
      );
      return Response.json(result, { status: 201 });
    }
    const budget = reservation;
    const document = await importDocumentArchiveEntry(
      db,
      {
        projectId,
        ...parsed,
        target: parsed.target,
        reserveReferencedBytes: async (size) =>
          budget.consume(await admit(size)),
      },
      actor,
    );
    return Response.json(
      {
        id: document.id,
        title: document.title,
        path: document.path,
        warnings: document.warnings,
      },
      { status: 201 },
    );
  } catch (error) {
    if (error instanceof ArchiveRateLimit)
      return problem(
        429,
        error.message,
        {},
        {
          "retry-after": String(error.retryAfterSeconds),
          "x-weaver-archive": "rate-limited",
        },
      );
    return uploadErrorResponse(error);
  } finally {
    if (admitted) activeImports.delete(user.id);
    await reservation?.release();
  }
}
