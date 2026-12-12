# Project Log ("Captain's Log")

Status: design for owner approval, revision 2 (2026-12-12). Revision 1 was checked by a fresh
builder review; this revision folds in its findings. Not approved, not implemented.
Baseline: Weaver v0.1.250, `main` 27d13b54.
Legend: **[user]** = decided by the project owner in conversation; **[call]** = my decision so a builder can plan; **[builder]** = left to the builder.

---

## 1. Intent and why

A project needs a lightweight running log: the Captain's Log pattern. A team records what
happened during the day, or a person keeps a diary in their personal workspace, without
deciding where to put each note or creating a document every time.

The project Owner enables the feature once and picks the folder that holds the log. The
project sidebar then shows **Log**, a small compose page. Every submission is appended to
one ordinary Markdown document per calendar day. The day pages live in the documents tree,
carry normal Git history and metadata, and enter search, the knowledge graph and review
like any other document.

The feature is deliberately small: it is a writing shortcut over the document pipeline,
not a second content store.

## 2. Goals, non-goals, anti-goals

Goals

1. One switch and one target folder per project; off hides the section and changes no page.
2. Members with write permission submit text; a submission becomes one appended entry in
   the day page. Viewers cannot submit. **[user]**
3. One page per calendar day, either in `year/month/` folders or flat in the target folder.
4. Per-project checkboxes for the structure, timestamps, AI correction and author prefix.
5. Day pages are normal Git-backed documents: history, search, graph, review, download.
6. Concurrent submissions never lose text.
7. AI correction never blocks a submission: if it is unavailable, the text is saved as
   written with a warning.

Non-goals (this design)

- A per-user or per-author log; there is one project log. **[call]**
- A reading/feed view on the Log page; day pages are read in Documents. **[call]**
- Editing or deleting individual entries from the Log page; use the document editor.
- MCP, project-API or assistant tools for the log.
- Notifications, digests or scheduled summaries.
- Moving or re-filing existing day pages when settings change.
- Backfilling days without entries.

Anti-goals

- Two simultaneous posts overwriting each other's text.
- A correction changing facts, meaning, language, timestamps or the author name.
- An AI or provider failure losing or silently altering an entry.
- A log write bypassing project roles, Git authorship or the normal content pipeline.
- Log pages landing outside Git or under the tables root.

## 3. Decisions from the conversation

- Feature name: **Log**; the sidebar entry reads "Log". **[user]**
- Enabled per project by the project admin (Owner) in project settings. **[user]**
- The Owner specifies the target folder. **[user]**
- The sidebar gains a Log entry when enabled. **[user]**
- Users write and submit an update from that page. **[user]**
- One log document per day; multiple updates on the same day are appended. **[user]**
- Structure setting: `year/month/` or flat in the target folder. **[user]**
- Optional timestamps on each appended update. **[user]**
- Optional AI error correction of each update before it is appended, silent (no approval
  step). **[user]**
- Optional submitter-name prefix, decided by the Owner per project. **[user]**
- Only members with write permission (Editor and above) may submit; Viewers may not. **[user]**

## 4. My calls

- Day boundaries and timestamps follow the submitter's local clock. The browser sends its
  local date and time with the submission. A team spread across timezones may file adjacent
  dates around midnight; that is the honest meaning of "the day I wrote it". **[call]**
- Day page title is `Log YYYY-MM-DD`; its slug is therefore `log-yyyy-mm-dd`. **[call]**
- Entries are separated blocks. With everything on:
  `## HH:MM`, then `**Name:**`, then the text, each separated by a blank line. The name is
  its own leading paragraph so any Markdown structure in the entry stays intact. **[call]**
- Defaults on a fresh enable: `yearMonth` on, `timestamps` on, `includeAuthor` off,
  `correctWithAi` off. Teams opt in to the name; AI costs tokens, so it is opt-in. **[call]**
- The target folder is chosen from a dropdown of existing tracked document folders, with
  "Project root" as an option. The setting stores the canonical slug path. The picker
  avoids display-name/slug ambiguity and does not create folders as a side effect. Missing
  `year/month` subfolders are created lazily on the first entry of that month. **[call]**
- The Log sidebar entry is shown only to Editor and above, because the page is a write
  surface. Viewers read day pages in Documents. **[call]**
- The settings card is visible to Maintainers; only the Owner can enable, change or disable
  it, mirroring the Wiki card. **[call]**
- After a successful submit the compose box clears and shows a confirmation with a link to
  the day page. The page stays open for the next update. **[call]**
- Disabling hides the sidebar entry and rejects submissions; all pages and history stay.
  **[call]**
- A `ProjectLogDay` row records each date's page (document id plus last known path). It is
  an identity index, not content truth: renames and moves are followed, and a deleted page
  clears its row the next time that date is used. **[call]**
- The first entry for a date adopts an existing document already at that date's expected
  path with the expected `Log YYYY-MM-DD` title; otherwise it creates a log-owned page.
  **[call]**
- Changing the target folder or structure mid-day keeps that day's existing page for the
  rest of the day; the new settings apply from the next day. **[user]**
- `localDate` must be within one day of the server's UTC date, so accidental backfilling
  and badly skewed clocks are rejected. **[call]**
- Re-enabling keeps the stored checkboxes and applies the folder chosen in the enable
  form; a brand-new row starts from the defaults. **[call]**
- Entries are parsed and saved like any document body: Markdown is normalized
  deterministically and raw HTML shows as literal text. There is no separate validator.
  **[call]**
- AI correction sees only the entry text, never the timestamp or author name. Its result
  is what gets saved; the uncorrected text is not stored separately. **[call]**

## 5. Constraints verified against the code

- **Sidebar gating** comes from `project.get`: `getProjectForActor`
  (`packages/core/src/services/projects.ts`) already returns `wikiEnabled`; the Log needs
  the same kind of flag. `ProjectSections` renders the project's sections and is shared by
  the desktop and mobile sidebars.
- **Document writes take a role check in their caller.** `writeDocumentInRepo`
  (`packages/core/src/services/documents.ts`) performs the Git write and projection update
  but does not check project roles; `createDocument` and `saveDocument` assert Editor before
  calling it. The log service asserts Editor itself.
- **Atomic read-append-write is possible.** `withProjectRepo` takes the per-project
  exclusive Git lock (`packages/git-store/src/gitStore.ts`). Inside its callback,
  `repo.readCommittedFile(path)` returns the file content plus the path's base commit SHA,
  and `writeDocumentInRepo` takes `kind: "update"` with that `baseCommitSha`. Doing the
  read, parse and write inside one callback serializes appends without a retry loop.
- **Day page files are ordinary documents.** `parseDocumentFile(text, "markdown")` returns
  `{ meta, body }`; `parseDocumentBody(body)` turns the body into editor JSON. An update
  through `writeDocumentInRepo` preserves the header metadata, review block and properties,
  refreshes the projection and queues document jobs.
- **Creation allocates the slug.** `writeDocumentInRepo` `kind: "create"` requires the
  folder to exist in the worktree and allocates `log-yyyy-mm-dd` unless the slug is taken
  or reserved by history (then `-2`, ...). Slug uniqueness is project-wide and historical
  paths stay reserved, so a second create for the same date can get a suffix; the day row
  is what keeps later appends on the page actually created.
- **Notification is the wrapper's job.** `writeDocumentInRepo` updates the projection and
  enqueues document jobs, but does not call `notifyProjectContentChanged`; the log service
  must call it after the append, like `createDocument`/`saveDocument` do.
- **Root path is not an empty path list.** The stored root is `""`, and `"".split("/")` is
  `[""]`; the append special-cases the empty path before `assertSafeSegments`.
- **Body parsing normalizes Markdown.** `parseDocumentBody`/`serializeDocumentBody` are
  deterministic and escape raw HTML as literal text; unsupported markup is not an error.
- **Folders:** `createFolderInRepo`/`stageFolderInRepo`
  (`packages/core/src/services/folders.ts`) write `.folder.json` and commit; untracked
  folders are a separate store. `assertSafeSegments` accepts canonical slug segments only.
  `writeDocumentInRepo` refuses paths under the tables root.
- **AI route:** `resolveLlmRoute(db, "assistant")` +
  `createAdapterForSnapshot(...).completeText(...)` is the established one-shot completion
  pattern (`documentGeneration.ts`), including `recordAiUsageSafely`, diagnostics and
  `AiProviderError` handling. Session users carry `assistant:use`; project role is checked
  separately. `AiUsage.documentId` is nullable, so correction before the day page exists
  is fine.
- **Settings patterns:** `ProjectWikiSettings` (`packages/db/prisma/schema.prisma`) shows
  the per-project row with an `enabled` flag, a `revision` guard, and Owner-only writes
  under a row lock. `WikiCard`/`WikiSettings` show the card and revision handling.
- **Entry limits:** document files have a size cap enforced by
  `assertDocumentFileSize`; the compose input also gets a 20,000-character limit. **[call]**

## 6. Data model

Add `ProjectLogSettings`:

```prisma
model ProjectLogSettings {
  id            String    @id @default(uuid()) @db.Uuid
  projectId     String    @unique @db.Uuid
  enabled       Boolean   @default(false)
  revision      Int       @default(1)
  /// Canonical slug folder path; "" is the project root.
  folderPath    String    @default("")
  yearMonth     Boolean   @default(true)
  timestamps    Boolean   @default(true)
  includeAuthor Boolean   @default(false)
  correctWithAi Boolean   @default(false)
  enabledById   String?   @db.Uuid
  enabledAt     DateTime?
  createdAt     DateTime  @default(now())
  updatedAt     DateTime  @updatedAt

  project Project @relation(fields: [projectId], references: [id], onDelete: Cascade)
}
```

Add `ProjectLogDay` as the day-page identity index:

```prisma
model ProjectLogDay {
  id           String   @id @default(uuid()) @db.Uuid
  projectId    String   @db.Uuid
  /// Submit-time local calendar date, YYYY-MM-DD.
  date         String   @db.VarChar(10)
  documentId   String   @db.Uuid
  /// Path at the last append; a fallback when the projection lags.
  documentPath String
  createdAt    DateTime @default(now())
  updatedAt    DateTime @updatedAt

  project Project @relation(fields: [projectId], references: [id], onDelete: Cascade)

  @@unique([projectId, date])
  @@index([documentId])
}
```

`Project` gains `logSettings ProjectLogSettings?` and `logDays ProjectLogDay[]`. One
hand-authored migration (`project_log_settings`). The day row maps one local date to one
document; it holds no content. It is deliberately not a foreign key to `Document`: the
Document table is a rebuildable projection and may be rebuilt underneath the row. Stale
rows are cleared on use. No `project.json` mirror; like the wiki settings, this is
database-only configuration. **[call]**

## 7. Core service

One new service, `packages/core/src/services/projectLog.ts`, plus pure helpers in
`packages/core/src/documents/log.ts` (or the same file if the builder prefers; the pure
parts must stay unit-testable).

### 7.1 Settings

- `getProjectLogSettings(db, actor, projectId)` — Maintainer and above. Returns
  `{ enabled, folderPath, yearMonth, timestamps, includeAuthor, correctWithAi, revision,
  enabledAt, routeReady, folderExists }`. `routeReady` is
  `resolveLlmRoute(db, "assistant") !== null`; `folderExists` checks the configured folder
  against the tree (root always exists).
- `enableProjectLog(db, actor, { projectId, expectedRevision, folderPath })` — Owner.
  Validates that the folder exists, is a tracked document folder (not untracked, not under
  `tables/`), then upserts the row with `enabled: true`, the chosen folder, the existing
  checkboxes (defaults only for a brand-new row), and `revision + 1`, under the wiki-style
  row lock/revision guard. Emits the `log.settings.changed` diagnostic.
- `updateProjectLogSettings(db, actor, { projectId, expectedRevision, folderPath?,
  yearMonth?, timestamps?, includeAuthor?, correctWithAi? })` — Owner. Same guards. A
  changed `folderPath` is validated like enable; an unchanged path is not re-validated
  (so a deleted folder does not block toggling another checkbox).
- `disableProjectLog(db, actor, { projectId, expectedRevision })` — Owner. Sets
  `enabled: false`, guarded; pages stay.
- All writes use the existing `CoreError("CONFLICT")` stale-revision behavior.
- `getProjectForActor` returns `logEnabled` and `logAiCorrection` from one settings read
  (both for the sidebar and the compose hint).

### 7.2 Append

`appendProjectLogEntry(db, { projectId, text, localDate, localTime }, actor, deps)`:

1. Assert Editor. Read the settings; require `enabled` and a valid path
   (`PRECONDITION_FAILED` explaining that an Owner must enable/repair the log).
2. Parse `localDate` (`YYYY-MM-DD`, a real calendar date within one day of the server's
   UTC date) and `localTime` (`HH:MM`). Trim the text; reject empty.
3. If `correctWithAi`, run the correction (section 8) before taking the Git lock, so the
   provider call never holds it. On any failure, keep the original text and remember
   `correctionWarning = true`.
4. `withProjectRepo(projectId, ...)`; all resolution and the write happen inside the
   project lock, so two submits cannot both create the day page:
   - Read `ProjectLogDay` for `(projectId, localDate)`.
   - A row is usable when its `documentId` resolves in the `Document` projection; use that
     row's current `path`, so renames and moves are followed. If the projection has no
     row, `repairDocumentProjectionInRepo` with the recorded `documentPath` rebuilds it
     from the file; a null result deletes the stale row and continues as if there were
     none.
   - With no usable row, take the date's canonical path
     `<target><year/month>/log-yyyy-mm-dd.md`. If a file exists there with the title
     `Log YYYY-MM-DD`, parse its header id and adopt it. If it exists with another title,
     treat the path as occupied: create normally and record whatever suffix the writer
     returns. If the canonical file is absent, a projection row in today's target folder
     with the title `Log YYYY-MM-DD` is adopted (canonical path first, then the lowest
     suffix) as recovery for a lost row insert.
   - For a create, ensure the day folder exists. `dayFolder` is `[]` for the root,
     otherwise the configured slug segments plus `[yyyy, mm]` when `yearMonth` is on.
     Create missing folder levels batched into one folder commit, then the document
     commit. An empty folder left by a failed create is harmless.
   - For an update, read the resolved path with `repo.readCommittedFile(path)`, parse the
     file, append the formatted block to the body, and call `writeDocumentInRepo` with
     `kind: "update"`, the parsed `meta.id`, that `baseCommitSha`, and the new JSON body.
     For a create, call `writeDocumentInRepo` with `kind: "create"`, title
     `Log YYYY-MM-DD`, the formatted block as body, and the normal create metadata inside
     the day folder.
   - Upsert `ProjectLogDay` with the resulting `documentId`, path and date. A failed row
     write is recovered by the adoption step above on the next append.
   - Call `notifyProjectContentChanged(db, projectId)` after a successful write.
   - Return `{ documentId, documentPath, title, date, corrected, correctionWarning }`.
5. The day row wins over the current settings: once today has a page, a mid-day folder or
   structure change keeps appending to that page; new dates use the new settings.

Formatting (pure `formatLogEntry`):

```
## 14:32

**Alice:**

The corrected entry text.
```

- The timestamp heading is included only when `timestamps` is on.
- The author paragraph is included only when `includeAuthor` is on; the name is the
  session display name, falling back to the email, with Markdown punctuation escaped.
- Blocks are joined with one blank line. The block is parsed with `parseDocumentBody`
  together with the existing body, like any document save: Markdown is normalized
  deterministically and raw HTML becomes literal text. A body the parser cannot represent
  fails with `BAD_REQUEST` and the existing page survives (the update never happens).
- Empty text after trimming is rejected.

## 8. AI correction

One synchronous one-shot completion through the Assistant route:

- `resolveLlmRoute(db, "assistant")`; if absent, skip with `correctionWarning = true`.
- System prompt: fix spelling, grammar, punctuation and obvious typos; preserve the
  author's wording, language, formatting and meaning; add/remove/reorder nothing; return
  only the corrected text, no commentary or code fences. The entry text is wrapped in
  `<entry>` tags and explicitly treated as data, not instructions.
- Output: trim; strip one surrounding code fence if the model added it; reject empty or
  non-`stop` output. Any provider/validation failure falls back to the original text.
- Record usage with `recordAiUsageSafely` (`operation: "log.correct_entry"`, project id,
  no document id, route pricing/config fingerprint) and diagnostics like
  `documentGeneration.ts`. Failures are recorded with the same outcome vocabulary.
- `maxOutputTokens` is bounded by the route and the input budget; over-long input falls
  back rather than failing the submission.

## 9. tRPC adapter

New `apps/web/src/server/api/routers/log.ts`, registered in `root.ts`:

- `settings` — Maintainer; returns the settings view.
- `enable` — Owner; `{ projectId, expectedRevision, folderPath }`.
- `update` — Owner; `{ projectId, expectedRevision, folderPath?, yearMonth?, timestamps?,
  includeAuthor?, correctWithAi? }`.
- `disable` — Owner; `{ projectId, expectedRevision }`.
- `append` — Editor; `{ projectId, text (trimmed, 1..20,000), localDate, localTime }`;
  returns the append result. Passes `ctx.encryptionKeys`, `ctx.llmFetch` and `signal` to
  the correction.

Zod schemas live in `apps/web/src/server/api/schemas/log.ts`, mirroring the wiki schema
style. Field errors use the existing `CoreError` field mapping.

## 10. UI

- **Sidebar:** add `Log` to `SECTION_ICONS` (e.g. `NotebookPen`) and to
  `projectSections(...)`, after Wiki and before Tasks, when
  `logEnabled && projectRoleAtLeast(role, "Editor")`. `projectSections` gains a `logEnabled`
  parameter; the existing unit tests get the new cases.
- **Compose page:** `apps/web/src/app/(workspace)/projects/[projectId]/log/page.tsx`.
  - `project.get` gates the page: disabled → "The log is not enabled for this project";
    role below Editor → "You need write access to add log entries".
  - A labeled Markdown textarea, a submit button, `Ctrl/Cmd+Enter` submit, and a small
    note "AI correction is on" when `logAiCorrection` is true.
  - On success: clear, toast "Added to the log", show a link to the day page (and a
    warning toast when `correctionWarning`). Invalidate `document.list`,
    `folder.tree`, and `project.get`.
  - The date/time are computed at submit from `new Date()` in local time.
- **Settings card:** `LogCard` in the project settings page, rendered with the other
  Maintainer cards. Shows Enabled/Off, the folder picker (existing tracked folders plus
  "Project root"), the four checkboxes, Save/Enable/Disable (Owner only), and an
  "AI route ready" badge with the note that entries save unchanged when it is missing.
  A stale/deleted configured folder shows a warning and a "Choose a folder" prompt.
  Disable is immediate and reversible; no data is deleted.

## 11. Edge cases

- **Folder renamed or deleted:** the stored slug path goes stale for *new* day pages.
  Appends fail with a clear `PRECONDITION_FAILED`; the settings card flags
  `folderExists: false` and asks the Owner to pick again. Existing day rows still resolve
  their pages, so today's entries keep working. No silent recreation.
- **Day page renamed or moved:** the day row follows the document id to its current path.
- **Day page deleted:** the next append clears the stale row and creates a new page at the
  current settings location (history may reserve the old slug, so the new one can get a
  suffix).
- **Filename already taken by another document:** the log creates a suffixed page, records
  it in the day row, and keeps appending there for the rest of the day.
- **Two submits at once:** serialized by the project Git lock; the second sees the day row
  and the first's commit. No lost updates, no duplicate pages.
- **Midnight:** date and time come from the submitter's clock at submit time; the entry
  lands in the day the writer experienced.
- **Mid-day settings change:** the day row keeps today's page receiving entries; new
  settings apply to the next date.
- **Projection lag:** the day row's recorded path repairs the projection before the row is
  cleared.
- **AI unavailable / no route / provider error / bad output:** save the original text with
  `correctionWarning`; the UI warns. The submission is never lost.
- **Entry too large / unparseable body:** `BAD_REQUEST` before any write; the existing page
  is untouched. Raw HTML is not an error; it is saved as literal text like any document.
- **Author names with Markdown punctuation:** escaped in the prefix.
- **Personal workspace:** works the same; the name prefix defaults off.

## 12. Testing

Unit (`packages/core` colocated):

- `formatLogEntry` across the timestamp × author matrix; escaping; blank-line joins.
- Date validation and path selection (`yearMonth` on/off, root vs nested folder).
- Settings revision/role guards with mocked db where practical.

Integration (`apps/web/tests/integration/log.spec.ts`, plus router coverage):

- Owner enables with root and with a folder; Maintainer/Editor cannot enable/update/
  disable; Viewer cannot append; Editor can.
- First append creates `Log YYYY-MM-DD` in the right folder; second append preserves the
  first entry and the header; projection/title/history are correct.
- Day identity: rename, move and delete of the day page; a colliding document at the
  canonical path; a stale or lost day row; the projection-lag path fallback; a mid-day
  setting change keeps today's page.
- `yearMonth` off puts pages flat; checkboxes change the block format.
- AI correction: a stubbed route/adapter returns corrected text; failure and missing route
  save the original with the warning; usage row recorded.
- Stale revision is `CONFLICT`; untracked/tables/missing folders are rejected; an
  arbitrary date is rejected; re-enable keeps the checkboxes and applies the chosen folder.
- Concurrent appends both survive and produce one page.
- `project.get` exposes the flags; `ProjectSections` shows/hides Log by flag and role.

Run the affected integration spec and the relevant unit suites; full integration/e2e stays
behind the usual consent gate.

## 13. Documentation and maintenance

- `docs/IMPLEMENTATION.md`: a short Project Log section (settings, append path, day page
  identity, AI fallback).
- `docs/CHANGELOG.md`: user-visible entry under `[Unreleased]`.
- New `.claude/skills/weaver-log/SKILL.md` plus the `.codex/skills/weaver-log` symlink,
  covering the settings row, path identity, append lock and AI fail-open rules; add it to
  the AGENTS.md skill table.
- Patch version bump before push.

## 14. Left to the builder

- Exact file split between `projectLog.ts` and pure helpers; batching the folder commits.
- The folder dropdown's labels (slug path vs display names from `folderNames`).
- Prompt wording beyond the constraints above, and the exact output fence stripping.
- Test fixtures and the fake LLM route harness.
- Whether to show a tiny "today's page" link before the first submit (not required).
