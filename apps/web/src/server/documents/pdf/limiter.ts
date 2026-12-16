import { createSlidingWindowLimiter } from "@weaver/core/security/rateLimit";

export const MAX_WAITING_RENDERS = 4;

export class PdfBusyError extends Error {
  constructor() {
    super("PDF export is busy; try again in a few seconds");
  }
}

export class PdfRateLimitError extends Error {
  constructor(readonly retryAfterSeconds: number) {
    super("Too many PDF export requests");
  }
}

export function createPdfAdmission() {
  const users = new Set<string>();
  const requests = createSlidingWindowLimiter({ limit: 6, windowMs: 60_000 });
  return async <T>(userId: string, task: () => Promise<T>): Promise<T> => {
    // Reserve capacity before assembling the document and its inline images.
    if (users.has(userId)) throw new PdfRateLimitError(5);
    if (users.size >= 1 + MAX_WAITING_RENDERS) throw new PdfBusyError();
    const decision = requests.check(userId);
    if (!decision.allowed)
      throw new PdfRateLimitError(decision.retryAfterSeconds);
    users.add(userId);
    try {
      return await task();
    } finally {
      users.delete(userId);
    }
  };
}

export function createLimiter(options: {
  concurrency: number;
  maxWaiting: number;
}) {
  let active = 0;
  const queue: Array<() => void> = [];
  const next = () => {
    if (active >= options.concurrency) return;
    queue.shift()?.();
  };
  return {
    get waiting() {
      return queue.length;
    },
    run<T>(task: () => Promise<T>): Promise<T> {
      if (active >= options.concurrency && queue.length >= options.maxWaiting)
        return Promise.reject(new PdfBusyError());
      return new Promise<T>((resolve, reject) => {
        const start = () => {
          active += 1;
          task()
            .then(resolve, reject)
            .finally(() => {
              active -= 1;
              next();
            });
        };
        if (active < options.concurrency) start();
        else queue.push(start);
      });
    },
  };
}
