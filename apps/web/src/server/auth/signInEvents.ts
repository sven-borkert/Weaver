import { AUTH_COOKIE_PREFIX, type SignIn } from "@weaver/auth";
import {
  emitDiagnostic,
  trackDiagnosticTask,
} from "@weaver/core/diagnostics/writer";
import { db } from "@weaver/db";

import { env } from "~/env";
import { requestClientAddress } from "~/server/clientAddress";

const address = (headers: Headers) =>
  requestClientAddress(headers, env.WEAVER_AUTH_TRUST_PROXY);

export function recordSignIn(userId: string, signIn: SignIn): void {
  emitDiagnostic({
    event: "auth.signin.succeeded",
    message: "signed in",
    outcome: "ok",
    userId,
    details: { method: signIn.method, address: address(signIn.headers) },
  });
}

/** The account that the typed e-mail address belongs to; the address itself is never kept. */
async function accountOf(submitted: Request): Promise<string | undefined> {
  try {
    const text = await submitted.text();
    const email = submitted.headers
      .get("content-type")
      ?.includes("application/x-www-form-urlencoded")
      ? new URLSearchParams(text).get("email")
      : (JSON.parse(text) as { email?: unknown } | null)?.email;
    if (typeof email !== "string") return undefined;
    const user = await db.user.findUnique({
      where: { email: email.toLowerCase() },
      select: { id: true },
    });
    return user?.id;
  } catch {
    return undefined;
  }
}

export function recordFailedPasswordSignIn(
  submitted: Request,
  status: number,
): void {
  const details = { method: "password", address: address(submitted.headers) };
  // Not awaited: the lookup must not show in the response time.
  trackDiagnosticTask(
    accountOf(submitted).then((userId) => ({
      event: "auth.signin.failed",
      severity: "warn",
      message: `sign-in failed with ${status}`,
      outcome: "denied",
      statusCode: status,
      userId,
      details,
    })),
  );
}

export function recordFailedSingleSignOn(
  request: Request,
  response: Response,
): void {
  const location = response.headers.get("location");
  const signedIn = response.headers
    .getSetCookie()
    .some((cookie) =>
      new RegExp(`${AUTH_COOKIE_PREFIX}\\.session_token=[^;]`).test(cookie),
    );
  if (!location || signedIn) return;
  const error = new URL(location, request.url).searchParams.get("error");
  if (error === null) return;
  emitDiagnostic({
    event: "auth.signin.failed",
    severity: "warn",
    message: "single sign-on failed",
    outcome: "denied",
    statusCode: response.status,
    details: {
      method: "oidc",
      address: address(request.headers),
      // The provider chooses this text, so only something shaped like a code is kept.
      code: /^[\w-]{1,64}$/.test(error) ? error : "unrecognized",
    },
  });
}
