import type { NextRequest } from "next/server";
import { db } from "@weaver/db";
import { isCoreError } from "@weaver/core/errors";
import { parseUuid } from "@weaver/core/security/uuid";
import { createSessionSecurityContext } from "@weaver/core/security/context";
import { createDocumentArchive } from "@weaver/core/services/documentDownload";

import { attachmentDisposition } from "~/lib/http/contentDisposition";
import { getSessionUser } from "~/server/auth";
import {
  downloadSlots,
  downloadsBusy,
  slottedStream,
} from "~/server/documents/downloadSlots";
import {
  problem,
  statusForCoreError,
} from "~/server/ingestion/multipartUpload";

export const dynamic = "force-dynamic";

/** Whether a download can start now; the page asks before it starts one. */
export async function HEAD(req: NextRequest): Promise<Response> {
  const user = await getSessionUser(req.headers);
  if (!user) return problem(401, "unauthorized");
  if (!downloadSlots.available(user.id)) return downloadsBusy();
  return new Response(null, { status: 204 });
}

export async function GET(
  req: NextRequest,
  ctx: { params: Promise<{ documentId: string }> },
): Promise<Response> {
  const user = await getSessionUser(req.headers);
  if (!user) return problem(401, "unauthorized");
  if (user.mustChangePassword) return problem(403, "password change required");
  const documentId = parseUuid((await ctx.params).documentId);
  const projectId = parseUuid(new URL(req.url).searchParams.get("projectId"));
  if (!documentId || !projectId) return problem(404, "not found");
  const actor = createSessionSecurityContext({
    userId: user.id,
    globalRole: user.role,
    sessionId: user.sessionId,
  });
  const release = downloadSlots.acquire(user.id);
  if (!release) return downloadsBusy();
  try {
    const { stream, fileName } = await createDocumentArchive(
      db,
      { projectId, documentId },
      actor,
    );
    return new Response(slottedStream(stream, release, req.signal), {
      status: 200,
      headers: {
        "content-type": "application/zip",
        "content-disposition": attachmentDisposition(fileName),
        "cache-control": "private, no-store",
        "x-content-type-options": "nosniff",
      },
    });
  } catch (error) {
    release();
    if (isCoreError(error)) {
      if (error.details?.reason === "PAYLOAD_TOO_LARGE")
        return problem(413, error.message);
      const status = statusForCoreError(error.code);
      return status === 403 || status === 404
        ? problem(404, "not found")
        : problem(status, error.message);
    }
    throw error;
  }
}
