import { z } from "zod";

export const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

/** An ID from a client. PostgreSQL ignores the case of a UUID; checks in code, lock keys and file paths do not. */
export const zUuid = () => z.uuid().toLowerCase();

/** The lowercase ID from a URL or form field, or null when it is no UUID. */
export function parseUuid(value: string | null | undefined): string | null {
  return value && UUID_RE.test(value) ? value.toLowerCase() : null;
}
