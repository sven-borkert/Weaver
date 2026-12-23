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
  const forwarded = withAuthRequestBasePath(request);
  const response = await handlers.GET(forwarded);
  if (new URL(request.url).pathname.endsWith(`/callback/${OIDC_PROVIDER_ID}`)) {
    recordFailedSingleSignOn(forwarded, response);
  }
  return response;
}

export async function POST(request: Request) {
  const forwarded = withAuthRequestBasePath(request);
  const response = await handlers.POST(forwarded);
  if (
    response.status >= 400 &&
    new URL(request.url).pathname.endsWith("/sign-in/email")
  ) {
    recordFailedPasswordSignIn(forwarded, response.status);
  }
  return response;
}
