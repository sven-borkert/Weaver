import { createSlidingWindowLimiter } from "@weaver/core/security/rateLimit";
import { processSingleton } from "@weaver/core/diagnostics/processState";

/** Counts only requests that failed authentication, so it can never refuse a valid key. */
export const projectApiFailures = processSingleton("project-api-failures", () =>
  createSlidingWindowLimiter({ limit: 240, windowMs: 60_000 }),
);
