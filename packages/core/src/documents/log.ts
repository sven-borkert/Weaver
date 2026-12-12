const LOG_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const ONE_DAY_MS = 86_400_000;

export const MAX_LOG_ENTRY_CHARS = 20_000;

export function logPageTitle(date: string): string {
  return `Log ${date}`;
}

export function logPageFileName(date: string): string {
  return `log-${date}.md`;
}

/** Day folder for a canonical target path; "" is the project root. */
export function logDayFolder(
  folderPath: string,
  date: string,
  yearMonth: boolean,
): string[] {
  const base = folderPath === "" ? [] : folderPath.split("/");
  return yearMonth ? [...base, date.slice(0, 4), date.slice(5, 7)] : base;
}

/** A real calendar date within one UTC day of `now`; the browser supplies it. */
export function isValidLogDate(value: string, now: Date): boolean {
  if (!LOG_DATE_RE.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  if (Number.isNaN(date.getTime())) return false;
  if (date.toISOString().slice(0, 10) !== value) return false;
  const today = Date.UTC(
    now.getUTCFullYear(),
    now.getUTCMonth(),
    now.getUTCDate(),
  );
  return Math.abs(date.getTime() - today) <= ONE_DAY_MS;
}
