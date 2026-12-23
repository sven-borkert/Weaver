import { PassThrough } from "node:stream";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  createDownloadSlots,
  DOWNLOAD_STALL_MS,
  slottedStream,
} from "./downloadSlots";

afterEach(() => vi.useRealTimers());

describe("createDownloadSlots", () => {
  it("allows two downloads per user and eight in total", () => {
    const slots = createDownloadSlots();
    const first = slots.acquire("a")!;
    expect(slots.acquire("a")).not.toBeNull();
    expect(slots.acquire("a")).toBeNull();
    for (const user of ["b", "b", "c", "c", "d", "d"])
      expect(slots.acquire(user)).not.toBeNull();
    expect(slots.acquire("e")).toBeNull();
    expect(slots.available("e")).toBe(false);

    first();
    first();

    expect(slots.acquire("e")).not.toBeNull();
    expect(slots.acquire("f")).toBeNull();
  });
});

describe("slottedStream", () => {
  function start() {
    const source = new PassThrough();
    const release = vi.fn();
    const aborter = new AbortController();
    const body = slottedStream(source, release, aborter.signal);
    return { source, release, aborter, body };
  }

  it("gives the place back once the archive has been read", async () => {
    const { source, release, body } = start();
    source.end("PK");

    expect(await new Response(body).text()).toBe("PK");

    await vi.waitFor(() => expect(release).toHaveBeenCalled());
  });

  it("gives the place back when the archive fails", async () => {
    const { source, release, body } = start();
    source.destroy(new Error("broken"));

    await expect(new Response(body).text()).rejects.toThrow("broken");

    await vi.waitFor(() => expect(release).toHaveBeenCalled());
  });

  it("gives the place back when the browser cancels or goes away", async () => {
    const cancelled = start();
    await cancelled.body.cancel();
    const gone = start();
    gone.aborter.abort();

    await vi.waitFor(() => {
      expect(cancelled.release).toHaveBeenCalled();
      expect(gone.release).toHaveBeenCalled();
    });
  });

  it("gives the place back when the browser had already gone", async () => {
    const release = vi.fn();
    slottedStream(new PassThrough(), release, AbortSignal.abort());

    await vi.waitFor(() => expect(release).toHaveBeenCalled());
  });

  it("gives up a download that nothing reads", async () => {
    vi.useFakeTimers();
    const { source, release } = start();
    source.write("PK");

    await vi.advanceTimersByTimeAsync(DOWNLOAD_STALL_MS + 1);

    expect(release).toHaveBeenCalled();
    expect(source.destroyed).toBe(true);
  });
});
