---
name: weaver-log
description: Use when changing the Weaver project Log — ProjectLogSettings/ProjectLogDay, log.enable/update/disable/append, day-page identity and adoption, the compose page, or the sidebar and settings card.
---

# Weaver project log

A per-project, append-only running log. Owners enable it with a target document folder and four
options; Editors append entries; each local date gets one Git-backed Markdown page. Day pages are
ordinary documents (history, search, graph, review); the Log is only a writing shortcut.

## Key files

| Path                                                                                 | Role                                                             |
| ------------------------------------------------------------------------------------ | ---------------------------------------------------------------- |
| `packages/core/src/services/projectLog.ts`                                           | Settings, append and commit guards                               |
| `packages/core/src/services/projectLogDay.ts`                                        | Day identity, adoption and projection repair                     |
| `packages/core/src/services/projectLogAi.ts`                                         | Silent entry correction through the Assistant route; fail-open   |
| `packages/core/src/documents/log.ts`                                                 | Date, layout, title, filename, text limit and `normalizeLogText` |
| `packages/core/src/documents/logEntry.ts`                                            | Single-entry parsing and validation                              |
| `apps/web/src/server/api/routers/log.ts`                                             | `settings`, `enable`, `update`, `disable`, `append`              |
| `apps/web/src/server/api/schemas/log.ts`                                             | Input schemas (text 1–20,000, local `YYYY-MM-DD` / `HH:MM`)      |
| `apps/web/src/app/(workspace)/projects/[projectId]/log/page.tsx`                     | Compose page; Editor+ only                                       |
| `apps/web/src/app/(workspace)/projects/[projectId]/settings/_components/LogCard.tsx` | Settings card; Owner controls, Maintainer view                   |
| `apps/web/src/app/(workspace)/_components/ProjectSections.tsx`                       | Sidebar `Log` link: `logEnabled && role >= Editor`               |
| `apps/web/tests/integration/projectLogSettings.spec.ts`, `projectLogAppend.spec.ts`  | Settings and append contracts                                    |

## Data model and identity

- `ProjectLogSettings` is 1:1 with `Project`; `revision` is the compare-and-set counter. It stores
  `enabled`, canonical slug `folderPath` (`""` is the project root), `yearMonth`, `timestamps`,
  `includeAuthor`, `correctWithAi`, `enabledAt`/`enabledById`.
- `ProjectLogDay` maps `(projectId, date)` to the day page's `documentId` and last `documentPath`.
  It is an identity index, not content truth. It deliberately has no FK to `Document` (a projection
  row may be rebuilt). If legacy rows share a document, its earliest association wins. The next
  append for a later date resolves a separate page without rewriting the existing history.
- The day page title is `Log YYYY-MM-DD`; its file is `log-YYYY-MM-DD.md` in `<target>/YYYY/MM/` or
  flat in `<target>/`. Root `""` must be special-cased (`"".split("/")` is `[""]`).
- Day boundaries follow the submitter's local clock; `localDate` must be within one day of server
  UTC. The timestamp is the submitter's local `HH:MM`.

## Settings API

- `log.settings` requires Maintainer; it returns the flags, revision, `routeReady` (Assistant route
  exists) and `folderExists`.
- `log.enable`/`update`/`disable` require Owner, session-only, `content:write`, and the current
  revision (stale → `CONFLICT` with `reason: "STALE_REVISION"`). Take the membership write lock
  before locking the settings row and checking Owner again, including on first enable.
  `enable` validates the folder
  (exists, tracked in Git, not under `tables/`), keeps existing checkboxes on re-enable, applies the
  chosen folder and emits `log.settings.changed`. A missing/invalid folder is `BAD_REQUEST` pinned to
  `field: "folderPath"`. Check existence only on enable or folder changes. On enable, folder
  change or layout change, reserve two of `MAX_FOLDER_DEPTH` levels when `yearMonth` is on.
- Folder checks read the committed tree without the Git lock, so a busy repository cannot fail a change
  that is already committed. The settings transaction sets `lock_timeout`; a wait that runs out is a
  retryable `CONFLICT` with `reason: "BUSY"`. An update that changes nothing keeps the revision.
- `project.get` carries `logEnabled` and `logAiCorrection` (read from one settings row).

## Append

`appendProjectLogEntry` (Editor+, `content:write`) in order:

1. Read settings; require `enabled`; clean the text with `normalizeLogText` (1–20,000); validate the
   date window and time. Use that helper everywhere instead of `trim()`: it keeps the first line's
   indentation, which Markdown reads, and removes control characters and terminal color codes.
2. Parse the original as independent Markdown blocks with `parseLogEntry`. Status lines such as
   `[14:30]: restart` stay text, as in every document (`weaver-documents`, link definitions). An
   entry that would not read back as a valid page is refused. Add the optional heading and bold
   author as separate nodes. Never parse new Markdown together with prior entries.
3. If `correctWithAi`, check that the day can get a page, then call `correctLogEntry` before the Git
   lock. Any missing route, provider error or unusable output keeps the original and sets
   `correctionWarning`. Once the request's signal has fired, commit nothing: the browser keeps the
   draft, so a save would be duplicated by the retry.
4. Inside `withProjectRepo` (exclusive project lock, rechecks Editor):
   - Verify enabled status and revision after lock acquisition and immediately before each commit.
   - Verify the projected path against the committed document ID. Repair missing or stale projections
     through `repairDocumentProjectionInRepo` using the recorded path as a hint. If the repair finds
     nothing, delete the day row; otherwise every append repeats the scan.
   - Without a usable mapping, adopt an unclaimed file in the current layout with the exact title
     `Log YYYY-MM-DD`, canonical path first and then numeric suffixes in order. Otherwise create.
   - Create missing year/month levels as one folder commit; never recreate a deleted configured
     target folder (throw `PRECONDITION_FAILED` so an Owner can choose again). A folder kept out of
     Git on that path is a `PRECONDITION_FAILED` that names it.
   - Create and update through `writeDocumentInRepo`. An update passes `preserve`, so the stored text
     of earlier entries is written back as it is. Adjacent lists get a horizontal rule between them. Only a pre-commit validation error on corrected
     content can fall back to writing the original. Never retry a potentially committed write.
   - Upsert the day row. A failed upsert emits `content.projection.failed` and preserves success.
     Until the first mapping is recorded, recovery relies on the day page's title and location.
5. Call `notifyProjectContentChanged` after the lock; return
   `{ documentId, documentPath, title, date, corrected, correctionWarning }`.

The day row wins over current settings: a mid-day folder/structure change keeps today's page; new
dates use the new settings. Renames/moves are followed; a deleted page is recreated at the current
settings (history may suffix the old slug); a filename collision is recorded and tracked.

## AI correction

`projectLogAi.ts` uses `resolveLlmRoute(db, "assistant")` and the normal adapter/usage/diagnostics
pattern. The system prompt fixes spelling/grammar/punctuation and preserves wording, language,
formatting and meaning; the entry is data inside `<entry>` tags. Preserve the author's
code fences. Remove a model-added wrapper only if the original fences are restored. Accept a reply
only when every line is a spelling or grammar edit of the same original line (`isCorrectionOf`):
code, blank lines, line prefixes, links, addresses, paths, numbers, symbols and negation counts are
unchanged, words stay in order within a small spelling distance, and only listed function words are
added or removed. Two words may become one or the other way round ("log in", "login"), unless the
first is a prefix that changes the meaning (`TURNING_PREFIX_RE`: "a typical", "atypical"). Misspelt negations ("nich", "nto") count as
negations (`NEGATION_TYPOS`), or their correction would be refused; add only forms that are no other word ("noting" is one). A false refusal is harmless (the entry is stored as typed), so never loosen a rule
that guards meaning. `logCorrectionBudget` skips the call when
the reply cannot fit the output limit or context window. Record `AiUsage` with `operation: "log.correct_entry"` and the usual outcome;
never fail the submission.

## UI

- Sidebar `Log` appears only when `logEnabled` and the role is Editor+; Viewers read day pages in
  Documents. Collapsed rail uses `aria-label="Log"`.
- The compose page gates on the same flags, posts local date/time, clears on success, links the day
  page and warns on `correctionWarning`. Invalidate the saved page's `document.get` and
  `document.history` along with `document.list`, `folder.tree` and `project.get`. Preserve the draft
  on settings conflicts. Ctrl/Cmd+Enter submits. The field is `readOnly`, never `disabled`, while
  saving, so it keeps focus. Over-long text stays in the field with an error that blocks submit.
- The settings card is visible to Maintainers; only Owners can enable/change/disable. It offers a
  dropdown of tracked document folders plus "Project root", the four checkboxes, the AI-route badge
  and a stale-folder warning. Disable is reversible and keeps pages.
  Keep draft fields and their base revision together. Refetches update clean forms but require
  an explicit reload before a stale draft can be replaced. Save is enabled only for a draft that differs.

## Tests

```sh
pnpm --filter @weaver/core test
pnpm test:integration apps/web/tests/integration/projectLogSettings.spec.ts apps/web/tests/integration/projectLogAppend.spec.ts
pnpm exec vitest run -c apps/web/vitest.config.ts \
  'apps/web/src/app/(workspace)/_components/ProjectSections.test.tsx' \
  'apps/web/src/app/(workspace)/projects/[projectId]/settings/_components/LogCard.test.tsx' \
  'apps/web/src/app/(workspace)/projects/[projectId]/settings/page.test.tsx' \
  'apps/web/src/app/(workspace)/projects/[projectId]/log/page.test.tsx'
```

Browser flow: `apps/web/tests/e2e/log.spec.ts`. Full integration/e2e remains Tier 3 (ask first, `RUN_FULL_TESTS=1`).

## See also

`weaver-documents` (write pipeline), `weaver-projects` (project settings), `weaver-trpc-routers`,
`weaver-forms-dialogs`, `weaver-ui-pages`, `weaver-testing`, `weaver-assistant` (Assistant route).
