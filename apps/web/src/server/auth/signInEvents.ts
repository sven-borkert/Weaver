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

// What Better Auth found out about a request, held only until its event is written.
const triedAddresses = new WeakMap<Request, string>();
const confirmedAccounts = new WeakMap<Request, string>();

export function noteRefusedSignIn(request: Request, email: string): void {
  triedAddresses.set(request, email);
}

export function noteSingleSignOn(request: Request, userId: string): void {
  confirmedAccounts.set(request, userId);
}

/** The account that the typed address belongs to; the address itself is never kept. */
async function accountOf(request: Request): Promise<string | undefined> {
  const email = triedAddresses.get(request);
  triedAddresses.delete(request);
  if (email === undefined) return undefined;
  try {
    const user = await db.user.findUnique({
      where: { email: email.toLowerCase() },
      select: { id: true },
    });
    return user?.id;
  } catch {
    return undefined;
  }
}

/** `request` is the one Better Auth answered; its body is not read again. */
export function recordFailedPasswordSignIn(
  request: Request,
  status: number,
): void {
  const details = { method: "password", address: address(request.headers) };
  // Not awaited: the lookup must not show in the response time.
  trackDiagnosticTask(
    accountOf(request).then((userId) => ({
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

/** `request` is the one Better Auth answered. */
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
    userId: confirmedAccounts.get(request),
    details: {
      method: "oidc",
      address: address(request.headers),
      // The provider chooses this text, so only something shaped like a code is kept.
      code: /^[\w-]{1,64}$/.test(error) ? error : "unrecognized",
    },
  });
}
