import { describe, expect, it } from "vitest";
import { createSlidingWindowLimiter } from "./rateLimit";

describe("sliding window limiter (spec §26.2 item 9)", () => {
  it("allows up to the limit inside the window and reports Retry-After", () => {
    const limiter = createSlidingWindowLimiter({ limit: 3, windowMs: 1_000 });
    expect(limiter.check("a", 1_000)).toEqual({ allowed: true });
    expect(limiter.check("a", 1_100)).toEqual({ allowed: true });
    expect(limiter.check("a", 1_200)).toEqual({ allowed: true });
    expect(limiter.check("a", 1_300)).toEqual({
      allowed: false,
      retryAfterSeconds: 1,
    });
    expect(limiter.check("a", 2_001)).toEqual({ allowed: true });
  });

  it("admits a new key when full by dropping the least recently used one", () => {
    const limiter = createSlidingWindowLimiter({
      limit: 1,
      windowMs: 1_000,
      maxKeys: 2,
    });
    expect(limiter.check("a", 0)).toEqual({ allowed: true });
    expect(limiter.check("b", 1)).toEqual({ allowed: true });
    expect(limiter.check("c", 2)).toEqual({ allowed: true });
    // "a" was dropped, so it starts again; that drops "b" and keeps "c".
    expect(limiter.check("a", 3)).toEqual({ allowed: true });
    expect(limiter.check("c", 4)).toMatchObject({ allowed: false });
  });

  it("keeps refusing a key over its limit while it stays in use", () => {
    const limiter = createSlidingWindowLimiter({
      limit: 1,
      windowMs: 1_000,
      maxKeys: 2,
    });
    expect(limiter.check("a", 0)).toEqual({ allowed: true });
    for (let i = 1; i < 20; i++) {
      expect(limiter.check(`new-${i}`, i)).toEqual({ allowed: true });
      expect(limiter.check("a", i)).toMatchObject({ allowed: false });
    }
  });
});
