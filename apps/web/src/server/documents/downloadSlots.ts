import type { Readable } from "node:stream";

import { problem } from "~/server/ingestion/multipartUpload";

const PER_USER = 2;
const TOTAL = 8;
const RETRY_AFTER_SECONDS = 5;
export const DOWNLOAD_STALL_MS = 5 * 60_000;

/** Places for ZIP downloads that are being written. */
export function createDownloadSlots() {
  const users = new Map<string, number>();
  let total = 0;
  const available = (userId: string) =>
    total < TOTAL && (users.get(userId) ?? 0) < PER_USER;
  return {
    available,
    /** Returns the function that frees the place, or null when none is left. */
    acquire(userId: string): (() => void) | null {
      if (!available(userId)) return null;
      total += 1;
      users.set(userId, (users.get(userId) ?? 0) + 1);
      let held = true;
      return () => {
        if (!held) return;
        held = false;
        total -= 1;
        const left = users.get(userId)! - 1;
        if (left) users.set(userId, left);
        else users.delete(userId);
      };
    },
  };
}

// Both download routes share the places, also when Next bundles them apart.
const shared = globalThis as typeof globalThis & {
  weaverDownloadSlots?: ReturnType<typeof createDownloadSlots>;
};
export const downloadSlots = (shared.weaverDownloadSlots ??=
  createDownloadSlots());

export function downloadsBusy(): Response {
  const response = problem(429, "Too many downloads are running");
  response.headers.set("retry-after", String(RETRY_AFTER_SECONDS));
  return response;
}

/**
 * The body of a download response. The place is freed when the stream ends or
 * fails, the browser goes away, or nothing reads it for a while.
 */
export function slottedStream(
  source: Readable,
  release: () => void,
  signal: AbortSignal,
): ReadableStream<Uint8Array> {
  const stall = setTimeout(
    () => source.destroy(new Error("download stalled")),
    DOWNLOAD_STALL_MS,
  );
  const abort = () => source.destroy();
  const done = () => {
    clearTimeout(stall);
    signal.removeEventListener("abort", abort);
    release();
  };
  source.once("close", done);
  // Node ends a failed stream with "error"; the reader below reports it.
  source.on("error", done);
  if (signal.aborted) abort();
  else signal.addEventListener("abort", abort, { once: true });
  const chunks = source[Symbol.asyncIterator]();
  return new ReadableStream<Uint8Array>(
    {
      async pull(controller) {
        stall.refresh();
        const next = await chunks.next();
        if (next.done) controller.close();
        else controller.enqueue(next.value as Buffer);
      },
      cancel() {
        source.destroy();
      },
    },
    // Nothing is read before the response is.
    { highWaterMark: 0 },
  );
}
