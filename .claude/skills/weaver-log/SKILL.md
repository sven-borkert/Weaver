---
name: weaver-log
description: Use when changing the Weaver project Log — ProjectLogSettings/ProjectLogDay, log.enable/update/disable/append, day-page identity and adoption, the compose page, or the sidebar and settings card.
---

# Weaver project log

A per-project, append-only running log. Owners enable it with a target document folder and four
options; Editors append entries; each local date gets one Git-backed Markdown page. Day pages are
ordinary documents (history, search, graph, review); the Log is only a writing shortcut.

## Key files

| Path                                                                                 | Role                                                           |
| ------------------------------------------------------------------------------------ | -------------------------------------------------------------- |
| `packages/core/src/services/projectLog.ts`                                           | Settings CAS, append, day identity, folder/date resolution     |
| `packages/core/src/services/projectLogAi.ts`                                         | Silent entry correction through the Assistant route; fail-open |
| `packages/core/src/documents/log.ts`                                                 | Pure title/file/day-folder/date/format helpers                 |
| `apps/web/src/server/api/routers/log.ts`                                             | `settings`, `enable`, `update`, `disable`, `append`            |
| `apps/web/src/server/api/schemas/log.ts`                                             | Input schemas (text 1–20,000, local `YYYY-MM-DD` / `HH:MM`)    |
| `apps/web/src/app/(workspace)/projects/[projectId]/log/page.tsx`                     | Compose page; Editor+ only                                     |
| `apps/web/src/app/(workspace)/projects/[projectId]/settings/_components/LogCard.tsx` | Settings card; Owner controls, Maintainer view                 |
| `apps/web/src/app/(workspace)/_components/ProjectSections.tsx`                       | Sidebar `Log` link: `logEnabled && role >= Editor`             |
| `apps/web/tests/integration/projectLogSettings.spec.ts`, `projectLogAppend.spec.ts`  | Settings and append contracts                                  |

## Data model and identity

- `ProjectLogSettings` is 1:1 with `Project`; `revision` is the compare-and-set counter. It stores
  `enabled`, canonical slug `folderPath` (`""` is the project root), `yearMonth`, `timestamps`,
  `includeAuthor`, `correctWithAi`, `enabledAt`/`enabledById`.
- `ProjectLogDay` maps `(projectId, date)` to the day page's `documentId` and last `documentPath`.
  It is an identity index, not content truth. It deliberately has no FK to `Document` (a projection
  row may be rebuilt); a stale row is repaired from the recorded path or cleared.
- The day page title is `Log YYYY-MM-DD`; its file is `log-YYYY-MM-DD.md` in `<target>/YYYY/MM/` or
  flat in `<target>/`. Root `""` must be special-cased (`"".split("/")` is `[""]`).
- Day boundaries follow the submitter's local clock; `localDate` must be within one day of server
  UTC. The timestamp is the submitter's local `HH:MM`.

## Settings API

- `log.settings` requires Maintainer; it returns the flags, revision, `routeReady` (Assistant route
  exists) and `folderExists`.
- `log.enable`/`update`/`disable` require Owner, session-only, `content:write`, and the current
  revision (stale → `CONFLICT` with `reason: "STALE_REVISION"`). `enable` validates the folder
  (exists, tracked in Git, not under `tables/`), keeps existing checkboxes on re-enable, applies the
  chosen folder and emits `log.settings.changed`. A missing/invalid folder is `BAD_REQUEST` pinned to
  `field: "folderPath"`. `update` validates a changed folder; an unchanged one is not re-validated.
- `project.get` carries `logEnabled` and `logAiCorrection` (read from one settings row).

## Append

`appendProjectLogEntry` (Editor+, `content:write`) in order:

1. Read settings; require `enabled`; trim text (1–20,000); validate the date window and time.
2. If `correctWithAi`, call `correctLogEntry` before the Git lock. Any missing route, provider error
   or unusable output keeps the original and sets `correctionWarning`.
3. Format the entry: optional `## HH:MM`, optional `**Name:**` (escaped, own paragraph), then text.
4. Inside `withProjectRepo` (exclusive project lock, rechecks Editor):
   - Resolve the day row: the projection's current path; if the projection is missing, repair it from
     `documentPath`; otherwise clear the row.
   - With no row, adopt a canonical file only when its header title is exactly `Log YYYY-MM-DD`;
     otherwise adopt the canonical/lowest-suffix projection row with that title; otherwise create.
   - Create missing year/month levels as one folder commit; never recreate a deleted configured
     target folder (throw `PRECONDITION_FAILED` so an Owner can choose again).
   - Update appends to the parsed body; create uses `writeDocumentInRepo`. Upsert the day row.
5. Call `notifyProjectContentChanged` after the lock; return
   `{ documentId, documentPath, title, date, corrected, correctionWarning }`.

The day row wins over current settings: a mid-day folder/structure change keeps today's page; new
dates use the new settings. Renames/moves are followed; a deleted page is recreated at the current
settings (history may suffix the old slug); a filename collision is recorded and tracked.

## AI correction

`projectLogAi.ts` uses `resolveLlmRoute(db, "assistant")` and the normal adapter/usage/diagnostics
pattern. The system prompt fixes spelling/grammar/punctuation and preserves wording, language,
formatting and meaning; the entry is data inside `<entry>` tags. Output is trimmed and one surrounding
code fence is stripped. Record `AiUsage` with `operation: "log.correct_entry"` and the usual outcome;
never fail the submission.

## UI

- Sidebar `Log` appears only when `logEnabled` and the role is Editor+; Viewers read day pages in
  Documents. Collapsed rail uses `aria-label="Log"`.
- The compose page gates on the same flags, posts local date/time, clears on success, links the day
  page, warns on `correctionWarning`, and invalidates `document.list`, `folder.tree`, `project.get`.
  Ctrl/Cmd+Enter submits.
- The settings card is visible to Maintainers; only Owners can enable/change/disable. It offers a
  dropdown of tracked document folders plus "Project root", the four checkboxes, the AI-route badge
  and a stale-folder warning. Disable is reversible and keeps pages.

## Tests

```sh
pnpm --filter @weaver/core exec vitest run src/documents/log.test.ts src/services/projectLogAi.test.ts
pnpm test:integration apps/web/tests/integration/projectLogSettings.spec.ts apps/web/tests/integration/projectLogAppend.spec.ts
pnpm --filter @weaver/web exec vitest run -c vitest.config.ts \
  "src/app/(workspace)/_components/ProjectSections.test.tsx" \
  "src/app/(workspace)/projects/[projectId]/settings/_components/LogCard.test.tsx" \
  "src/app/(workspace)/projects/[projectId]/settings/page.test.tsx" \
  "src/app/(workspace)/projects/[projectId]/log/page.test.tsx"
```

Full integration/e2e remains Tier 3 (ask first, `RUN_FULL_TESTS=1`).

## See also

`weaver-documents` (write pipeline), `weaver-projects` (project settings), `weaver-trpc-routers`,
`weaver-forms-dialogs`, `weaver-ui-pages`, `weaver-testing`, `weaver-assistant` (Assistant route).
