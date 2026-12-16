import type { RateLimitDecision } from "@weaver/core/security/rateLimit";
import { UploadProblem } from "~/server/ingestion/multipartUpload";

export class ArchiveRateLimit extends Error {
  constructor(readonly retryAfterSeconds: number) {
    super("archive upload rate limit exceeded");
  }
}

export function archiveImportBudget(
  charge: (units: number) => Promise<RateLimitDecision>,
  availableBytes: () => Promise<number>,
) {
  let bytes = 0;
  let charged = 0;
  return async (additionalBytes: number) => {
    bytes += additionalBytes;
    const units = Math.max(1, Math.ceil(bytes / (512 * 1024)));
    if (units > charged) {
      const rate = await charge(units - charged);
      if (!rate.allowed) throw new ArchiveRateLimit(rate.retryAfterSeconds);
      charged = units;
    }
    // Both the working copy and its Git objects are still waiting to be written.
    if (2 * bytes > (await availableBytes()))
      throw new UploadProblem(507, "insufficient storage");
    return 2 * additionalBytes;
  };
}
