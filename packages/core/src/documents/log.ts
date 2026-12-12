const LOG_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const ONE_DAY_MS = 86_400_000;

export const MAX_LOG_ENTRY_CHARS = 20_000;

const TERMINAL_CODE_RE =
  /\u001B(?:\[[0-?]*[ -/]*[@-~]|\][^\u0007\u001B]*(?:\u0007|\u001B\\))/g;
// C0/C1 except tab, LF and NUL, which the entry parser refuses.
const CONTROL_RE = /[\u0001-\u0008\u000E-\u001F\u007F-\u009F]/g;

/** Entry text as stored: the first line keeps its indentation, which Markdown reads. */
export function normalizeLogText(text: string): string {
  return text
    .replace(TERMINAL_CODE_RE, "")
    .replace(/\r\n?|[\u000B\u000C\u0085]/g, "\n")
    .replace(CONTROL_RE, "")
    .replace(/^(?:[^\S\n]*\n)+/, "")
    .trimEnd();
}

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
