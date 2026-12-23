import { toNextJsHandler } from "better-auth/next-js";
import { OIDC_PROVIDER_ID } from "@weaver/auth/constants";

import { auth } from "~/server/auth";
import { withAuthRequestBasePath } from "~/server/auth/requestBasePath";
import {
  recordFailedPasswordSignIn,
  recordFailedSingleSignOn,
} from "~/server/auth/signInEvents";

const handlers = toNextJsHandler(auth);

export async function GET(request: Request) {
  const response = await handlers.GET(withAuthRequestBasePath(request));
  if (new URL(request.url).pathname.endsWith(`/callback/${OIDC_PROVIDER_ID}`)) {
    recordFailedSingleSignOn(request, response);
  }
  return response;
}

export async function POST(request: Request) {
  const submitted = new URL(request.url).pathname.endsWith("/sign-in/email")
    ? request.clone()
    : undefined;
  const response = await handlers.POST(withAuthRequestBasePath(request));
  if (submitted && response.status >= 400) {
    recordFailedPasswordSignIn(submitted, response.status);
  }
  return response;
}
