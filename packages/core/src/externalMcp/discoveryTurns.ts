import { processSingleton } from "../diagnostics/processState";
import { CoreError } from "../errors";
import { createSlidingWindowLimiter } from "../security/rateLimit";

const DISCOVERIES_PER_MINUTE = 10;

/** Discoveries of one user run one after the other, and only a few per minute. */
export function createDiscoveryTurns(limit = DISCOVERIES_PER_MINUTE) {
  const recent = createSlidingWindowLimiter({ limit, windowMs: 60_000 });
  const running = new Map<string, Promise<unknown>>();
  return async function inTurn<T>(
    userId: string,
    work: () => Promise<T>,
  ): Promise<T> {
    const admission = recent.check(userId);
    if (!admission.allowed)
      throw new CoreError(
        "TOO_MANY_REQUESTS",
        "Too many tool discoveries. Wait a minute and try again.",
        { retryAfterSeconds: admission.retryAfterSeconds },
      );
    const previous = running.get(userId);
    const turn = previous ? previous.then(work, work) : work();
    running.set(userId, turn);
    try {
      return await turn;
    } finally {
      if (running.get(userId) === turn) running.delete(userId);
    }
  };
}

export const discoveryTurn = processSingleton(
  "external-discovery-turns",
  createDiscoveryTurns,
);
