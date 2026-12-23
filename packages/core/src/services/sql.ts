import { Prisma } from "@weaver/db/client";

/** Prisma stores `timestamp(3)` columns as UTC wall-clock; raw SQL must never use the session-zoned CURRENT_TIMESTAMP. */
export const UTC_NOW = Prisma.sql`timezone('UTC', now())`;

/** PostgreSQL refuses a value (class 22) or a size (class 54) on every attempt. */
export function isRefusedData(error: unknown): boolean {
  const { meta } = (error ?? {}) as {
    meta?: { driverAdapterError?: { cause?: { originalCode?: unknown } } };
  };
  const code = meta?.driverAdapterError?.cause?.originalCode;
  return typeof code === "string" && /^(?:22|54)/.test(code);
}
