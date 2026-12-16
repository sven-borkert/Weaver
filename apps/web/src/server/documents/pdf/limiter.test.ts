import { describe, expect, it, vi } from "vitest";
import {
  createLimiter,
  createPdfAdmission,
  PdfBusyError,
  PdfRateLimitError,
} from "./limiter";

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => (resolve = r));
  return { promise, resolve };
}

describe("createPdfAdmission", () => {
  it("reserves one slot per account across assembly and rendering, even on failure", async () => {
    const run = createPdfAdmission();
    const gate = deferred<void>();
    const busy = run("a", async () => {
      await gate.promise;
      throw new Error("failed");
    });
    const task = vi.fn(async () => "ok");
    await expect(run("a", task)).rejects.toBeInstanceOf(PdfRateLimitError);
    expect(task).not.toHaveBeenCalled();
    await expect(run("b", task)).resolves.toBe("ok");
    gate.resolve();
    await expect(busy).rejects.toThrow("failed");
    await expect(run("a", task)).resolves.toBe("ok");
  });

  it("bounds assembly to the capacity of the renderer and queue", async () => {
    const run = createPdfAdmission();
    const gate = deferred<void>();
    const pending = Array.from({ length: 5 }, (_, i) =>
      run(String(i), () => gate.promise),
    );
    await expect(run("extra", async () => "ok")).rejects.toBeInstanceOf(
      PdfBusyError,
    );
    gate.resolve();
    await Promise.all(pending);
    await expect(run("extra", async () => "ok")).resolves.toBe("ok");
  });

  it("bounds sequential requests per user over a sliding minute", async () => {
    vi.useFakeTimers();
    try {
      const run = createPdfAdmission();
      const task = async () => "ok";
      for (let i = 0; i < 6; i++) await run("a", task);
      vi.advanceTimersByTime(15_000);
      await expect(run("a", task)).rejects.toMatchObject({
        retryAfterSeconds: 45,
      });
      await expect(run("b", task)).resolves.toBe("ok");
      vi.advanceTimersByTime(45_000);
      await expect(run("a", task)).resolves.toBe("ok");
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("createLimiter", () => {
  it("runs one task at a time and queues the rest in order", async () => {
    const limiter = createLimiter({ concurrency: 1, maxWaiting: 4 });
    const first = deferred<string>();
    const order: string[] = [];
    const a = limiter.run(async () => {
      order.push("a-start");
      return first.promise;
    });
    const b = limiter.run(async () => {
      order.push("b-start");
      return "b";
    });
    await Promise.resolve();
    expect(order).toEqual(["a-start"]);
    expect(limiter.waiting).toBe(1);
    first.resolve("a");
    expect(await a).toBe("a");
    expect(await b).toBe("b");
    expect(order).toEqual(["a-start", "b-start"]);
  });

  it("refuses the fifth waiting render", async () => {
    const limiter = createLimiter({ concurrency: 1, maxWaiting: 4 });
    const gate = deferred<void>();
    const running = limiter.run(() => gate.promise);
    const waiting = Array.from({ length: 4 }, () =>
      limiter.run(async () => "ok"),
    );
    await expect(limiter.run(async () => "late")).rejects.toBeInstanceOf(
      PdfBusyError,
    );
    gate.resolve();
    await running;
    expect(await Promise.all(waiting)).toEqual(["ok", "ok", "ok", "ok"]);
  });

  it("keeps running after a task throws", async () => {
    const limiter = createLimiter({ concurrency: 1, maxWaiting: 4 });
    await expect(
      limiter.run(async () => {
        throw new Error("boom");
      }),
    ).rejects.toThrow("boom");
    expect(await limiter.run(async () => "next")).toBe("next");
  });
});
