import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { reviewAudit } from "./audit-production.mjs";

const advisory = {
  module_name: "mammoth",
  github_advisory_id: "GHSA-fp33-4hh4-xjj5",
  severity: "high",
  title: "Style-map tokenizer denial of service",
  patched_versions: ">=1.12.3",
  url: "https://github.com/advisories/GHSA-fp33-4hh4-xjj5",
};
const report = { advisories: { 1253782: advisory } };
const exception = {
  id: advisory.github_advisory_id,
  reason: "The style map of uploaded files is ignored.",
  expires: "2026-12-31",
};

test("an advisory nobody reviewed fails and names the package, the fix and the link", () => {
  const { failures } = reviewAudit(report, [], "2026-12-23");
  assert.equal(failures.length, 1);
  for (const part of ["mammoth", "high", ">=1.12.3", advisory.url])
    assert.ok(failures[0].includes(part), part);
});

test("a reviewed exception holds through its last day and fails after it", () => {
  assert.deepEqual(reviewAudit(report, [exception], "2026-12-31").failures, []);
  assert.match(
    reviewAudit(report, [exception], "2027-01-01").failures[0],
    /expired on 2026-12-31/,
  );
});

test("an exception needs a reason and an end date within 90 days", () => {
  for (const broken of [
    { ...exception, reason: " " },
    { ...exception, expires: "soon" },
    { ...exception, expires: "2026-02-30" },
    { ...exception, expires: "2027-12-31" },
  ])
    assert.equal(
      reviewAudit(report, [broken], "2026-12-23").failures.length,
      1,
      JSON.stringify(broken),
    );
});

test("an exception that no advisory needs any more is named, not failed", () => {
  const { failures, notes } = reviewAudit(
    { advisories: {} },
    [exception],
    "2026-12-23",
  );
  assert.deepEqual(failures, []);
  assert.match(notes[0], /GHSA-fp33-4hh4-xjj5/);
});

test("a report without an advisory list fails, as after a registry outage", () => {
  assert.equal(reviewAudit({}, [], "2026-12-23").failures.length, 1);
  assert.equal(reviewAudit(null, [], "2026-12-23").failures.length, 1);
});

test("both image pipelines run the reviewed audit", () => {
  for (const file of [".github/workflows/build-images.yml", ".gitlab-ci.yml"]) {
    const text = readFileSync(new URL(`../${file}`, import.meta.url), "utf8");
    assert.match(text, /node scripts\/audit-production\.mjs/, file);
    assert.doesNotMatch(text, /pnpm audit/, file);
  }
});
