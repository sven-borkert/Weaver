import { toNextJsHandler } from "better-auth/next-js";
import { OIDC_PROVIDER_ID } from "@weaver/auth/constants";

import { auth } from "~/server/auth";
import { withAuthRequestBasePath } from "~/server/auth/requestBasePath";
import {
  recordFailedPasswordSignIn,
  recordFailedSingleSignOn,
  recordRefusedSingleSignOn,
} from "~/server/auth/signInEvents";

const handlers = toNextJsHandler(auth);
const CALLBACK_PATH = `/callback/${OIDC_PROVIDER_ID}`;

export async function GET(request: Request) {
  const forwarded = withAuthRequestBasePath(request);
  const response = await handlers.GET(forwarded);
  if (new URL(request.url).pathname.endsWith(CALLBACK_PATH)) {
    recordFailedSingleSignOn(forwarded, response);
  }
  return response;
}

export async function POST(request: Request) {
  const forwarded = withAuthRequestBasePath(request);
  const response = await handlers.POST(forwarded);
  const { pathname } = new URL(request.url);
  if (response.status >= 400 && pathname.endsWith("/sign-in/email")) {
    recordFailedPasswordSignIn(forwarded, response.status);
  }
  // Single sign-on is the only social provider. A callback that arrives as POST is
  // redirected to GET, which records what the provider reported.
  if (
    pathname.endsWith("/sign-in/social") ||
    pathname.endsWith(CALLBACK_PATH)
  ) {
    recordRefusedSingleSignOn(forwarded, response);
  }
  return response;
}
