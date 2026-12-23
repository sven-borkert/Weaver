import type { BetterAuthPlugin } from "better-auth";
import { createAuthMiddleware, isAPIError } from "better-auth/api";

/**
 * Hands over the address Better Auth parsed when the password check refused it.
 * People type passwords into that field: never store or log it.
 */
export function signInRefusalPlugin(
  onRefused: (request: Request, email: string) => void,
): BetterAuthPlugin {
  return {
    id: "weaver-sign-in-refusal",
    hooks: {
      after: [
        {
          matcher: (ctx) => ctx.path === "/sign-in/email",
          handler: createAuthMiddleware(async (ctx) => {
            const refused = ctx.context.returned;
            const email = (ctx.body as { email?: unknown } | undefined)?.email;
            // Other statuses are answered before any account is looked at.
            if (
              !ctx.request ||
              typeof email !== "string" ||
              !isAPIError(refused) ||
              (refused.statusCode !== 401 && refused.statusCode !== 403)
            )
              return;
            try {
              onRefused(ctx.request, email);
            } catch {}
          }),
        },
      ],
    },
  };
}
