import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CoreError } from "../errors";
import { createCredentialGate, CredentialLimitError } from "./credentialGate";

const ADDRESS = "192.0.2.1";

/** Verifies slowly and counts, like a lookup in the database. */
function verifier(valid: ReadonlySet<string>) {
  const stats = { calls: 0, running: 0, most: 0 };
  const verify = (credential: string) => async () => {
    stats.calls++;
    stats.most = Math.max(stats.most, ++stats.running);
    await new Promise((resolve) => setTimeout(resolve, 10));
    stats.running--;
    if (!valid.has(credential)) throw new CoreError("UNAUTHORIZED");
    return credential;
  };
  return { stats, verify };
}

describe("credential gate", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  async function limitedGate(valid: string[] = []) {
    const gate = createCredentialGate({ limit: 3, windowMs: 60_000 });
    const { stats, verify } = verifier(new Set(valid));
    const send = (credential: string, address = ADDRESS) => {
      const result = gate.run(address, credential, verify(credential));
      result.catch(() => undefined);
      return result;
    };
    const fail = async (credential: string) => {
      const result = send(credential);
      await vi.advanceTimersByTimeAsync(10);
      await expect(result).rejects.toMatchObject({ code: "UNAUTHORIZED" });
    };
    return { gate, stats, send, fail };
  }

  it("answers a refused credential without another check once the address is over its limit", async () => {
    const { stats, send, fail } = await limitedGate();
    for (let i = 0; i < 3; i++) await fail("revoked");
    expect(stats.calls).toBe(3);

    for (let i = 0; i < 50; i++)
      await expect(send("revoked")).rejects.toBeInstanceOf(
        CredentialLimitError,
      );

    expect(stats.calls).toBe(3);
    await expect(send("revoked")).rejects.toMatchObject({
      code: "TOO_MANY_REQUESTS",
      details: { retryAfterSeconds: 60 },
    });
  });

  it("checks few unknown credentials at a time and still admits a valid one", async () => {
    const { stats, send, fail } = await limitedGate(["good"]);
    for (let i = 0; i < 3; i++) await fail(`old-${i}`);
    stats.most = 0;

    const flood = Array.from({ length: 200 }, (_, i) => send(`new-${i}`));
    const good = send("good");
    await vi.runAllTimersAsync();

    await expect(good).resolves.toBe("good");
    expect(stats.most).toBeLessThanOrEqual(4);
    for (const result of flood)
      await expect(result).rejects.toBeInstanceOf(CredentialLimitError);
  });

  it("checks one refused credential once when it arrives many times at once", async () => {
    const { stats, send, fail } = await limitedGate();
    for (let i = 0; i < 3; i++) await fail(`old-${i}`);
    stats.calls = 0;

    const flood = Array.from({ length: 200 }, () => send("revoked"));
    await vi.runAllTimersAsync();

    expect(stats.calls).toBeLessThanOrEqual(4);
    for (const result of flood)
      await expect(result).rejects.toBeInstanceOf(CredentialLimitError);
  });

  it("bounds a burst that arrives before anything has failed", async () => {
    const { stats, send } = await limitedGate();

    const flood = Array.from({ length: 200 }, (_, i) => send(`new-${i}`));
    await vi.runAllTimersAsync();

    expect(stats.most).toBeLessThanOrEqual(3 + 4);
    await Promise.allSettled(flood);
  });

  it("lets a credential that worked before pass the queue", async () => {
    const { stats, send, fail } = await limitedGate(["good"]);
    const first = send("good");
    await vi.advanceTimersByTimeAsync(10);
    await first;
    for (let i = 0; i < 3; i++) await fail(`old-${i}`);

    for (let i = 0; i < 200; i++) void send(`new-${i}`);
    const good = send("good");
    await vi.advanceTimersByTimeAsync(10);

    await expect(good).resolves.toBe("good");
    expect(stats.calls).toBeLessThan(20);
    await vi.runAllTimersAsync();
  });

  it("refuses at once when too many already wait, and recovers", async () => {
    const { send, fail } = await limitedGate(["good"]);
    for (let i = 0; i < 3; i++) await fail(`old-${i}`);

    for (let i = 0; i < 1_004; i++) void send(`new-${i}`);
    await expect(send("late")).rejects.toBeInstanceOf(CredentialLimitError);
    await vi.runAllTimersAsync();

    const good = send("good");
    await vi.advanceTimersByTimeAsync(10);
    await expect(good).resolves.toBe("good");
  });

  it("keeps other addresses and the time after the window as they were", async () => {
    const { stats, send, fail } = await limitedGate();
    for (let i = 0; i < 3; i++) await fail("revoked");

    const elsewhere = send("revoked", "192.0.2.2");
    await vi.advanceTimersByTimeAsync(10);
    await expect(elsewhere).rejects.toMatchObject({ code: "UNAUTHORIZED" });
    await vi.advanceTimersByTimeAsync(60_000);
    await fail("revoked");
    expect(stats.calls).toBe(5);
  });

  it("does not hold a malformed request or a key's own limit against the key", async () => {
    const gate = createCredentialGate({ limit: 1, windowMs: 60_000 });
    const refuse = (code: "BAD_REQUEST" | "TOO_MANY_REQUESTS") =>
      gate.run(ADDRESS, "good", async () => {
        throw new CoreError(code);
      });
    await expect(refuse("TOO_MANY_REQUESTS")).rejects.not.toBeInstanceOf(
      CredentialLimitError,
    );
    expect(gate.peek(ADDRESS)).toEqual({ allowed: true });
    await expect(refuse("BAD_REQUEST")).rejects.toMatchObject({
      code: "BAD_REQUEST",
    });
    expect(gate.peek(ADDRESS)).toMatchObject({ allowed: false });

    await expect(gate.run(ADDRESS, "good", async () => "in")).resolves.toBe(
      "in",
    );
  });
});
