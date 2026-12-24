export type RateLimitDecision =
  { allowed: true } | { allowed: false; retryAfterSeconds: number };

export type RateLimiter = {
  check(key: string, now?: number): RateLimitDecision;
  /** What `check` would answer, without counting. */
  peek(key: string, now?: number): RateLimitDecision;
};

/** In-process sliding window; single-instance is the documented deployment (spec §26.2 item 9). */
export function createSlidingWindowLimiter(options: {
  limit: number;
  windowMs: number;
  maxKeys?: number;
}): RateLimiter {
  const maxKeys = options.maxKeys ?? 10_000;
  // Insertion order doubles as recency: a key is deleted and re-set on every hit.
  const hits = new Map<string, number[]>();
  const refusal = (oldest: number, now: number): RateLimitDecision => ({
    allowed: false,
    retryAfterSeconds: Math.max(
      1,
      Math.ceil((oldest + options.windowMs - now) / 1_000),
    ),
  });
  return {
    peek(key, now = Date.now()) {
      const floor = now - options.windowMs;
      const live = (hits.get(key) ?? []).filter((stamp) => stamp > floor);
      return live.length >= options.limit
        ? refusal(live[0]!, now)
        : { allowed: true };
    },
    check(key, now = Date.now()) {
      const floor = now - options.windowMs;
      let stamps = hits.get(key);
      if (stamps) {
        hits.delete(key);
        while (stamps.length > 0 && stamps[0]! <= floor) stamps.shift();
      } else {
        // Refusing new keys instead would let one client lock out everyone else.
        if (hits.size >= maxKeys) hits.delete(hits.keys().next().value!);
        stamps = [];
      }
      if (stamps.length >= options.limit) {
        hits.set(key, stamps);
        return refusal(stamps[0]!, now);
      }
      stamps.push(now);
      hits.set(key, stamps);
      return { allowed: true };
    },
  };
}
