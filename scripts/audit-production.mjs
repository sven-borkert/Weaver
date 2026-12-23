#!/usr/bin/env node
// Fails on every production advisory without a reviewed exception in audit-exceptions.json.
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const MAX_EXCEPTION_DAYS = 90;
const DAY_MS = 86_400_000;

function exceptionProblem(exception, today) {
  const { reason, expires } = exception;
  if (typeof reason !== "string" || !reason.trim()) return "has no reason";
  const end = new Date(`${expires}T00:00:00Z`);
  if (Number.isNaN(end.getTime()) || end.toISOString().slice(0, 10) !== expires)
    return "has no valid end date";
  if (expires < today) return `expired on ${expires}`;
  const days = (end.getTime() - Date.parse(`${today}T00:00:00Z`)) / DAY_MS;
  return days > MAX_EXCEPTION_DAYS
    ? `lasts longer than ${MAX_EXCEPTION_DAYS} days`
    : null;
}

/** `today` and `expires` are UTC dates in the form YYYY-MM-DD. */
export function reviewAudit(report, exceptions, today) {
  if (!report?.advisories || typeof report.advisories !== "object")
    return { failures: ["the audit returned no advisory list"], notes: [] };
  const unused = new Set(exceptions);
  const failures = [];
  for (const advisory of Object.values(report.advisories)) {
    const id = advisory.github_advisory_id;
    const text = `${advisory.module_name} (${advisory.severity}): ${advisory.title}. Fixed in ${advisory.patched_versions}. ${advisory.url}`;
    const exception = exceptions.find((entry) => entry.id === id);
    if (!exception) {
      failures.push(text);
      continue;
    }
    unused.delete(exception);
    const problem = exceptionProblem(exception, today);
    if (problem) failures.push(`${text} The exception ${problem}.`);
  }
  return {
    failures,
    notes: [...unused].map(
      (entry) => `The exception for ${entry.id} is no longer needed.`,
    ),
  };
}

function main() {
  const run = spawnSync("pnpm", ["audit", "--prod", "--json"], {
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  });
  let report = null;
  try {
    report = JSON.parse(run.stdout);
  } catch {
    process.stderr.write(run.stderr || run.stdout || `${run.error}\n`);
  }
  const { failures, notes } = reviewAudit(
    report,
    JSON.parse(
      readFileSync(new URL("./audit-exceptions.json", import.meta.url), "utf8"),
    ),
    new Date().toISOString().slice(0, 10),
  );
  for (const note of notes) console.log(note);
  for (const failure of failures) console.error(failure);
  if (failures.length === 0) console.log("No unreviewed production advisory.");
  process.exitCode = failures.length === 0 ? 0 : 1;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) main();
