import { createHmac, randomBytes } from "node:crypto";
import { CoreError, isCoreError } from "../errors";
import {
  createSlidingWindowLimiter,
  type RateLimitDecision,
} from "./rateLimit";

/** The address has failed too often; says nothing about the credential. */
export class CredentialLimitError extends CoreError {
  constructor(retryAfterSeconds: number) {
    super("TOO_MANY_REQUESTS", "Rate limit exceeded", { retryAfterSeconds });
  }
}

type Lane = { open: number; queued: number; waiting: Array<() => void> };

const MAX_CONCURRENT = 4;
const MAX_WAITING = 1_000;
const MAX_REMEMBERED = 10_000;

/** Digests of credentials for one window, oldest first. */
function createMemory(windowMs: number) {
  const until = new Map<string, number>();
  return {
    has: (digest: string) => (until.get(digest) ?? 0) > Date.now(),
    delete: (digest: string) => until.delete(digest),
    add(digest: string) {
      until.delete(digest);
      if (until.size >= MAX_REMEMBERED)
        until.delete(until.keys().next().value!);
      until.set(digest, Date.now() + windowMs);
    },
  };
}

/**
 * Limits what failed credentials cost. Only failures count against an address,
 * and an address over its limit has unknown credentials checked a few at a
 * time, so a valid key behind the same address keeps working.
 */
export function createCredentialGate(options: {
  limit: number;
  windowMs: number;
}) {
  const failures = createSlidingWindowLimiter(options);
  const salt = randomBytes(32);
  const refused = createMemory(options.windowMs);
  const accepted = createMemory(options.windowMs);
  const lanes = new Map<string, Lane>();

  const limitError = (address: string) => {
    const decision = failures.peek(address);
    return new CredentialLimitError(
      decision.allowed ? 1 : decision.retryAfterSeconds,
    );
  };

  async function attempt<T>(
    address: string,
    digest: string,
    verify: () => Promise<T>,
  ): Promise<T> {
    try {
      const result = await verify();
      refused.delete(digest);
      accepted.add(digest);
      return result;
    } catch (error) {
      if (
        !isCoreError(error) ||
        error.code === "INTERNAL_SERVER_ERROR" ||
        // A key over its own limit is a valid key.
        error.code === "TOO_MANY_REQUESTS"
      )
        throw error;
      if (error.code === "UNAUTHORIZED" || error.code === "NOT_FOUND") {
        accepted.delete(digest);
        refused.add(digest);
      }
      const decision = failures.check(address);
      if (!decision.allowed)
        throw new CredentialLimitError(decision.retryAfterSeconds);
      throw error;
    }
  }

  return {
    /** Whether a failure now would still be answered as such. */
    peek: (address: string): RateLimitDecision => failures.peek(address),
    async run<T>(
      address: string,
      credential: string,
      verify: () => Promise<T>,
    ): Promise<T> {
      const digest = createHmac("sha256", salt)
        .update(credential)
        .digest("base64");
      const lane = lanes.get(address) ?? { open: 0, queued: 0, waiting: [] };
      lanes.set(address, lane);
      const isOpen =
        accepted.has(digest) ||
        (failures.peek(address).allowed && lane.open < options.limit);
      try {
        if (isOpen) {
          lane.open++;
          try {
            return await attempt(address, digest, verify);
          } finally {
            lane.open--;
          }
        }
        const isKnown = () =>
          refused.has(digest) && !failures.peek(address).allowed;
        if (isKnown() || lane.waiting.length >= MAX_WAITING)
          throw limitError(address);
        if (lane.queued >= MAX_CONCURRENT)
          await new Promise<void>((resolve) => lane.waiting.push(resolve));
        else lane.queued++;
        try {
          if (isKnown()) throw limitError(address);
          return await attempt(address, digest, verify);
        } finally {
          // The next one takes over this place.
          const next = lane.waiting.shift();
          if (next) next();
          else lane.queued--;
        }
      } finally {
        if (!lane.open && !lane.queued && lanes.get(address) === lane)
          lanes.delete(address);
      }
    },
  };
}
