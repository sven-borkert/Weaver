# Project Log Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add a per-project "Log" where an Owner enables a target folder and Editors append timestamped, optionally AI-corrected entries to one Git-backed Markdown page per local day.

**Architecture:** A `ProjectLogSettings` row holds the switch, folder and four checkboxes; `ProjectLogDay` maps a local date to its day document so renames/moves are followed. A new `projectLog` core service owns settings and the append, which resolves the day page inside the existing per-project Git lock, creates missing year/month folders and writes through `writeDocumentInRepo`. AI correction is one synchronous Assistant-route completion that fails open. A `log` tRPC router, a compose page and a settings card expose it.

**Tech Stack:** Next.js 16 App Router, React 19, tRPC 11, Prisma 7 + PostgreSQL, Tailwind v4, Vitest.

**Spec:** `docs/superpowers/specs/2026-12-12-project-log-design.md` (approved 2026-12-12, revision 2).

## Global Constraints

- Three databases: local dev `weaver`/`./data`, integration `weaver_test`/`./data-test`, e2e `weaver_e2e`/`./data-e2e`. Never mix them; run integration through `pnpm test:integration`.
- Migrations are hand-authored SQL under `packages/db/prisma/migrations/`; never use `prisma migrate dev`. Apply with `pnpm db:migrate` and `pnpm db:test:migrate` immediately.
- Roles: Owner enables/edits/disable; Maintainer reads the card; Editor submits; Viewer reads day pages in Documents only.
- Day pages are normal Markdown documents; `ProjectLogDay` holds no content.
- Entry text: trimmed, 1–20,000 characters; `localDate` is `YYYY-MM-DD` within ±1 day of the server's UTC date; `localTime` is `HH:MM`.
- Author prefix: `**Display name:**` as its own leading paragraph, Markdown punctuation escaped; fall back to the account email.
- Format: optional `## HH:MM`, optional author paragraph, then the text, blocks joined by one blank line.
- The append must call `notifyProjectContentChanged(db, projectId)` after a successful write.
- The root folder path is `""` and must be special-cased before `assertSafeSegments`.
- AI correction never fails a submission: missing route, provider error, empty or non-`stop` output keep the original text and set `correctionWarning: true`.
- One short code comment max, only for a non-obvious why. Run `pnpm lint`, `pnpm typecheck` and `pnpm format:check` before finishing.
- Bump `package.json` to `0.1.251` in the final task.
- Full `pnpm test:integration` and e2e require explicit user consent (`RUN_FULL_TESTS=1`); this plan runs only its two new specs.

## Review Focus

1. **Day-page identity is disturbed** — renamed, moved, deleted, or its filename already taken by another document. Expected: the log follows the document id or recreates a single page, never spawns a new page on every append. Pinned in Task 6 tests "follows a moved day page", "recreates a deleted day page", "tracks a suffixed page after a filename collision".
2. **Settings change mid-day** — target folder or `yearMonth` changes after today's page has entries. Expected: the rest of today goes to the existing page; new settings start the next date. Pinned in Task 6 test "mid-day settings change keeps today's page".
3. **AI unavailable or returns unusable text** — no Assistant route, provider error, empty output, fenced output. Expected: original entry saved, warning returned. Pinned in Task 5 unit tests and Task 6 tests "AI correction uses corrected text", "AI failure saves the original".
4. **Two writers at once / near-midnight clock** — simultaneous submissions; a date more than one day from server UTC. Expected: serialized appends with no lost text and one page; out-of-range dates rejected. Pinned in Task 2 date test and Task 6 tests "concurrent appends both survive", "rejects dates outside the allowed window".
5. **Root folder, or target folder renamed/deleted after enable** — root day pages; existing day rows after a rename; new dates when the configured folder is gone. Expected: root works; existing day rows keep appending; new dates fail with a clear `PRECONDITION_FAILED`. Pinned in Task 2 folder test and Task 6 tests "appends at the project root", "follows a renamed target folder for the existing day".

---

### Task 1: Database model and migration

**Files:**

- Modify: `packages/db/prisma/schema.prisma` (Project relations near line 446; models after `ProjectWikiSettings` near line 702)
- Create: `packages/db/prisma/migrations/20261212100000_project_log_settings/migration.sql`

**Interfaces:**

- Produces: Prisma models `ProjectLogSettings` and `ProjectLogDay`, plus `Project.logSettings` / `Project.logDays`.

- [ ] **Step 1: Add the two models to `schema.prisma`**

```prisma
model ProjectLogSettings {
  id            String    @id @default(uuid()) @db.Uuid
  projectId     String    @unique @db.Uuid
  enabled       Boolean   @default(false)
  revision      Int       @default(1)
  /// Canonical slug folder path; "" is the project root.
  folderPath    String    @db.VarChar(1000) @default("")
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

- [ ] **Step 2: Add the Project relation fields**

In `model Project`, next to `wikiSettings`:

```prisma
  logSettings   ProjectLogSettings?
  logDays       ProjectLogDay[]
```

- [ ] **Step 3: Write the migration SQL**

Create `migration.sql` with the two `CREATE TABLE`s, the unique/index definitions and both `ON DELETE CASCADE` foreign keys to `Project`; copy the column types and defaults from the schema (`revision INTEGER NOT NULL DEFAULT 1`, `folderPath VARCHAR(1000) NOT NULL DEFAULT ''`, etc.). Follow `20261120100000_untracked_documents/migration.sql` for style.

- [ ] **Step 4: Apply and generate**

Run:

```sh
pnpm db:migrate
pnpm db:test:migrate
pnpm db:generate
```

Expected: both migrations report applied; the generated client includes `projectLogSettings` and `projectLogDay`.

- [ ] **Step 5: Typecheck the database package**

Run: `pnpm --filter @weaver/db typecheck`
Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add packages/db/prisma/schema.prisma packages/db/prisma/migrations/20261212100000_project_log_settings
git commit -m "feat(db): add project log settings and day identity"
```

---

### Task 2: Pure log helpers

**Files:**

- Create: `packages/core/src/documents/log.ts`
- Test: `packages/core/src/documents/log.test.ts`

**Interfaces:**

- Produces:
  - `logPageTitle(date: string): string` → `Log YYYY-MM-DD`
  - `logPageFileName(date: string): string` → `log-YYYY-MM-DD.md`
  - `logDayFolder(folderPath: string, date: string, yearMonth: boolean): string[]`
  - `isValidLogDate(value: string, now: Date): boolean`
  - `formatLogEntry(input: { text: string; localTime: string; authorName: string | null; timestamps: boolean; includeAuthor: boolean }): string`

- [ ] **Step 1: Write the failing tests**

In `log.test.ts`, cover:

```ts
expect(logPageTitle("2026-12-12")).toBe("Log 2026-12-12");
expect(logPageFileName("2026-12-12")).toBe("log-2026-12-12.md");
expect(logDayFolder("", "2026-12-12", true)).toEqual(["2026", "12"]);
expect(logDayFolder("logs", "2026-12-12", true)).toEqual([
  "logs",
  "2026",
  "12",
]);
expect(logDayFolder("", "2026-12-12", false)).toEqual([]);
expect(logDayFolder("logs", "2026-12-12", false)).toEqual(["logs"]);

const now = new Date("2026-12-12T12:00:00Z");
expect(isValidLogDate("2026-12-12", now)).toBe(true);
expect(isValidLogDate("2026-12-11", now)).toBe(true);
expect(isValidLogDate("2026-12-13", now)).toBe(true);
expect(isValidLogDate("2026-12-14", now)).toBe(false);
expect(isValidLogDate("2026-02-30", now)).toBe(false);
expect(isValidLogDate("2026-1-2", now)).toBe(false);

expect(
  formatLogEntry({
    text: "  First line\nSecond line  ",
    localTime: "14:32",
    authorName: "Alice *Admin*",
    timestamps: true,
    includeAuthor: true,
  }),
).toBe("## 14:32\n\n**Alice \\*Admin\\*:**\n\nFirst line\nSecond line");
```

Add the off-matrix cases (timestamp off, author off, both off) and an `authorName: null` case where the author block is omitted even when `includeAuthor` is true. Name-escape only Markdown punctuation (`\ ` ` * _ [ ] < &`).

- [ ] **Step 2: Run the tests to verify they fail**

Run: `pnpm --filter @weaver/core exec vitest run src/documents/log.test.ts`
Expected: FAIL — module not found.

- [ ] **Step 3: Implement the helpers in `packages/core/src/documents/log.ts`**

`logDayFolder` splits `folderPath` on `/` only when it is non-empty, appends `[yyyy, mm]` from `date` when `yearMonth` is true, and returns `[]` for an empty root. `isValidLogDate` checks the regex, round-trips the UTC date, and compares UTC midnights within ±86,400,000 ms. `formatLogEntry` trims the text, builds the optional `## HH:MM` and escaped `**Name:**` blocks, and joins all blocks with `\n\n`.

- [ ] **Step 4: Run the tests to verify they pass**

Run: `pnpm --filter @weaver/core exec vitest run src/documents/log.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add packages/core/src/documents/log.ts packages/core/src/documents/log.test.ts
git commit -m "feat(core): add project log formatting helpers"
```

---

### Task 3: Settings service, flags and tRPC

**Files:**

- Create: `packages/core/src/services/projectLog.ts`
- Modify: `packages/core/src/services/projects.ts` (`getProjectForActor`, lines 97-121)
- Create: `apps/web/src/server/api/schemas/log.ts`
- Create: `apps/web/src/server/api/routers/log.ts`
- Modify: `apps/web/src/server/api/root.ts` (import + `log: logRouter`)
- Test: `apps/web/tests/integration/projectLogSettings.spec.ts`

**Interfaces:**

- Produces:
  - `type ProjectLogSettingsView = { projectId: string; enabled: boolean; revision: number; folderPath: string; yearMonth: boolean; timestamps: boolean; includeAuthor: boolean; correctWithAi: boolean; enabledAt: Date | null; routeReady: boolean; folderExists: boolean }`
  - `getProjectLogSettings(db: PrismaClient, actor: UserSecurityContext, projectId: string): Promise<ProjectLogSettingsView>`
  - `enableProjectLog(db, actor, input: { projectId: string; expectedRevision: number; folderPath: string }): Promise<ProjectLogSettingsView>`
  - `updateProjectLogSettings(db, actor, input: { projectId: string; expectedRevision: number; folderPath?: string; yearMonth?: boolean; timestamps?: boolean; includeAuthor?: boolean; correctWithAi?: boolean }): Promise<ProjectLogSettingsView>`
  - `disableProjectLog(db, actor, input: { projectId: string; expectedRevision: number }): Promise<ProjectLogSettingsView>`
  - `getProjectForActor` returns `logEnabled: boolean` and `logAiCorrection: boolean`.

- [ ] **Step 1: Write the failing integration tests**

Create `projectLogSettings.spec.ts` with `beforeEach(resetDb, 60_000)` and a helper that makes an Owner, Maintainer, Editor and Viewer, adds memberships and returns `callerFor` for each. Cover:

1. `enables with the project root and exposes the flags`: `log.enable({ projectId, expectedRevision: 0, folderPath: "" })` → `enabled: true`, `revision: 1`, `folderPath: ""`, `folderExists: true`; `callerFor(viewer).project.get({ projectId })` has `logEnabled: true`.
2. `rejects non-Owners and Viewers from writing`: enable/update/disable as Maintainer, Editor and Viewer all `FORBIDDEN`; Maintainer `settings` resolves.
3. `rejects a missing folder and the tables root`: `folderPath: "missing"` and `folderPath: "tables"` → `BAD_REQUEST` with `field: "folderPath"`.
4. `guards the revision`: enable, then `update` with `expectedRevision: 0` → `CONFLICT`; update with the returned revision and `includeAuthor: true` → `revision: 2`, flag true; `disable` with the new revision → `enabled: false`.
5. `re-enable keeps the checkboxes and applies the chosen folder`: enable root, update `yearMonth: false, correctWithAi: true`, disable, create a `logs` folder through `folder.create`, enable with `folderPath: "logs"` → `enabled: true`, `folderPath: "logs"`, `yearMonth: false`, `correctWithAi: true`.
6. `project.get reflects AI correction`: enable with `correctWithAi: true` → `logAiCorrection: true`.

Use `await ownerCaller.folder.create({ projectId, parentPath: [], name: "logs" })` to create the folder.

- [ ] **Step 2: Run the tests to verify they fail**

Run: `pnpm test:integration apps/web/tests/integration/projectLogSettings.spec.ts`
Expected: FAIL — `log` router/procedures missing.

- [ ] **Step 3: Implement the settings service**

In `projectLog.ts`, mirror `wikiSettings.ts`:

- `sessionOnly(actor)` guard, `stale()`, `lockSettingsRow(tx, projectId)` using `SELECT 1 FROM "ProjectLogSettings" ... FOR UPDATE`, `guarded(tx, projectId, expectedRevision, data)` with `updateMany` + `revision: { increment: 1 }`, and `requireRow`.
- `currentView(db, projectId)` returns revision 0 and the defaults when no row exists; otherwise the row values plus `routeReady: (await resolveLlmRoute(db, "assistant")) !== null` and `folderExists`.
- `folderExists`: `""` is true; otherwise `await withExistingProjectRepoReader(projectId, (repo) => repo.fileExistsInWorktree(folderPath)) === true`.
- `assertLogFolder(projectId, folderPath)`: `""` returns; otherwise split, `assertSafeSegments`, `assertOutsideTablesRoot`, then require `folderExists`; throw `BAD_REQUEST` with `field: "folderPath"` and a clear message.
- `enableProjectLog`: Owner via `assertProjectRole(..., "Owner", { capability: "content:write" })`; validate the folder; transaction with the row lock, create-or-guarded-upsert (`enabled: true`, chosen `folderPath`, existing checkboxes preserved, `enabledById`, `enabledAt`); handle `P2002` as stale; emit `log.settings.changed`.
- `updateProjectLogSettings`: Owner; require the row and revision; validate `folderPath` only when it is present and differs; write only the supplied fields plus the revision bump; emit the diagnostic.
- `disableProjectLog`: Owner; require the row and revision; `guarded(..., { enabled: false })`; emit the diagnostic.

- [ ] **Step 4: Extend `getProjectForActor`**

Fetch `projectLogSettings` with `select: { enabled: true, correctWithAi: true }` (parallel with the training and wiki reads); add `logEnabled: settings?.enabled === true` and `logAiCorrection: settings?.correctWithAi === true` to the return type and object.

- [ ] **Step 5: Add schemas and router**

`schemas/log.ts`: `logProjectInput`, `logRevisionInput`, `enableProjectLogInput`, `updateProjectLogSettingsInput` (at least one field besides ids/revision), `logAppendInput` (added in Task 6). `routers/log.ts`: `settings` (query), `enable`, `update`, `disable` (mutations), all `authedProcedure`, passing `actorOf(ctx)`. Register `log: logRouter` in `root.ts`.

- [ ] **Step 6: Run the tests to verify they pass**

Run: `pnpm test:integration apps/web/tests/integration/projectLogSettings.spec.ts`
Expected: PASS.

- [ ] **Step 7: Commit**

```bash
git add packages/core/src/services/projectLog.ts packages/core/src/services/projects.ts \
  apps/web/src/server/api/schemas/log.ts apps/web/src/server/api/routers/log.ts \
  apps/web/src/server/api/root.ts apps/web/tests/integration/projectLogSettings.spec.ts
git commit -m "feat: add project log settings api"
```

---

### Task 4: Settings card

**Files:**

- Create: `apps/web/src/app/(workspace)/projects/[projectId]/settings/_components/LogCard.tsx`
- Test: `apps/web/src/app/(workspace)/projects/[projectId]/settings/_components/LogCard.test.tsx`
- Modify: `apps/web/src/app/(workspace)/projects/[projectId]/settings/page.tsx`
- Modify: `apps/web/src/app/(workspace)/projects/[projectId]/settings/page.test.tsx`

**Interfaces:**

- Consumes: `api.log.settings`, `api.log.enable`, `api.log.update`, `api.log.disable`, `api.folder.tree`.
- Produces: `<LogCard projectId={string} isOwner={boolean} />` and exported `<LogSettings projectId isOwner settings />` for tests.

- [ ] **Step 1: Write the failing card tests**

Model `LogCard.test.tsx` on `WikiCard.test.tsx`. Mock `~/trpc/react` with the log settings query and mutation stubs plus `folder.tree` returning `{ folders: ["logs"], folderNames: { logs: "Logs" }, untrackedFolders: [] }`. Build `base` (disabled, revision 0, routeReady false, folderExists true) and `on` (enabled, revision 3, folderPath "logs", routeReady true). Assert:

- Owner + disabled: contains "Enable log", "Project root", "No AI route".
- Maintainer + disabled: no Enable button, contains "A project Owner can enable it."
- Owner + enabled: checkboxes reflect the four flags; contains "Disable" and "AI route ready".
- `folderExists: false`: contains a warning telling the Owner to choose a folder.
- The settings page test mocks `./_components/LogCard` and asserts it renders for a Maintainer/Owner and not for an Editor.

- [ ] **Step 2: Run the tests to verify they fail**

Run: `pnpm --filter @weaver/web exec vitest run -c vitest.config.ts "src/app/(workspace)/projects/[projectId]/settings/_components/LogCard.test.tsx" "src/app/(workspace)/projects/[projectId]/settings/page.test.tsx"`
Expected: FAIL — module not found / missing mock.

- [ ] **Step 3: Implement `LogCard` and `LogSettings`**

Follow `WikiCard`'s structure: Card header ("Log"), loading skeleton, error retry, then `LogSettings`. `LogSettings` keeps local state for the folder choice and the four checkboxes, calls `enable`/`update` with `{ projectId, expectedRevision: settings.revision }`, shows toasts, and invalidates `log.settings`. The folder `<Select>` lists `folder.tree.folders` (exclude `untrackedFolders`) with `folderNames[path] ?? path`, plus "Project root". Owner-only controls; `routeReady` badge; `folderExists` warning.

- [ ] **Step 4: Render the card and update the page test**

Add `<LogCard key={`log:${project.id}`} projectId={project.id} isOwner={isOwner} />` when `canManageMembers`, next to `WikiCard`; add the test mock.

- [ ] **Step 5: Run the tests to verify they pass**

Run the same command as Step 2.
Expected: PASS.

- [ ] **Step 6: Typecheck the web app**

Run: `pnpm --filter @weaver/web typecheck`
Expected: PASS.

- [ ] **Step 7: Commit**

```bash
git add "apps/web/src/app/(workspace)/projects/[projectId]/settings/_components/LogCard.tsx" \
  "apps/web/src/app/(workspace)/projects/[projectId]/settings/_components/LogCard.test.tsx" \
  "apps/web/src/app/(workspace)/projects/[projectId]/settings/page.tsx" \
  "apps/web/src/app/(workspace)/projects/[projectId]/settings/page.test.tsx"
git commit -m "feat: add project log settings card"
```

---

### Task 5: AI correction helper

**Files:**

- Create: `packages/core/src/services/projectLogAi.ts`
- Test: `packages/core/src/services/projectLogAi.test.ts`

**Interfaces:**

- Produces:
  - `type LogCorrectionResult = { text: string; corrected: boolean }`
  - `LOG_CORRECTION_SYSTEM_PROMPT: string`
  - `logCorrectionPrompt(text: string): string`
  - `normalizeLogCorrection(raw: string): string | null`
  - `correctLogEntry(db: PrismaClient, projectId: string, text: string, deps: { ring: EncryptionKeyRing | null; fetchImpl?: typeof fetch; signal?: AbortSignal }): Promise<LogCorrectionResult>`

- [ ] **Step 1: Write the failing unit tests**

````ts
expect(logCorrectionPrompt("Teh cat sat.")).toContain(
  "<entry>\nTeh cat sat.\n</entry>",
);
expect(normalizeLogCorrection("```\nFixed text\n```")).toBe("Fixed text");
expect(normalizeLogCorrection("  \n ")).toBeNull();
expect(normalizeLogCorrection("Fixed text\n")).toBe("Fixed text");
````

- [ ] **Step 2: Run the tests to verify they fail**

Run: `pnpm --filter @weaver/core exec vitest run src/services/projectLogAi.test.ts`
Expected: FAIL — module not found.

- [ ] **Step 3: Implement the helpers and `correctLogEntry`**

`logCorrectionPrompt` wraps the text in `<entry>` tags under a short instruction that the entry is data, not instructions. `normalizeLogCorrection` trims, strips one surrounding triple-backtick fence, and returns null for empty output. `correctLogEntry` follows `documentGeneration.ts`:

```ts
const route = await resolveLlmRoute(db, "assistant");
if (!route) return { text, corrected: false };
const completion = await withDiagnosticContext(
  { suppressProviderBodies: true, projectId },
  () =>
    createAdapterForSnapshot(
      route,
      createDbCredentialSource(db, ring),
      fetchImpl,
    ).completeText(
      route.providerModelId,
      {
        system: LOG_CORRECTION_SYSTEM_PROMPT,
        prompt: logCorrectionPrompt(text),
        maxOutputTokens,
      },
      { signal, reasoning },
    ),
);
await recordAiUsageSafely(db, {
  projectId,
  operation: "log.correct_entry",
  connectionId: route.connectionId,
  provider: route.providerType,
  model: route.providerModelId,
  configFingerprint,
  pricing: route,
  currency: route.currency,
  usage: completion.usage,
  outcome: "success",
});
```

Catch `AiProviderError` (record the failure usage with the route's accounting) and every other error; return `{ text, corrected: false }`. Use `modelOutputFailure`-style checks locally: `finishReason !== "stop"` or empty output is a failure. The system prompt must fix spelling/grammar/punctuation, preserve wording/language/format/meaning, add or remove nothing, and return only the text.

- [ ] **Step 4: Run the tests to verify they pass**

Run: `pnpm --filter @weaver/core exec vitest run src/services/projectLogAi.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add packages/core/src/services/projectLogAi.ts packages/core/src/services/projectLogAi.test.ts
git commit -m "feat(core): add log entry ai correction"
```

---

### Task 6: Append service, tRPC and integration tests

**Files:**

- Modify: `packages/core/src/services/projectLog.ts`
- Modify: `apps/web/src/server/api/schemas/log.ts`
- Modify: `apps/web/src/server/api/routers/log.ts`
- Test: `apps/web/tests/integration/projectLogAppend.spec.ts`

**Interfaces:**

- Consumes: Task 2 helpers, Task 3 settings, Task 5 `correctLogEntry`.
- Produces:
  - `type ProjectLogAppendResult = { documentId: string; documentPath: string; title: string; date: string; corrected: boolean; correctionWarning: boolean }`
  - `appendProjectLogEntry(db, input: { projectId: string; text: string; localDate: string; localTime: string }, actor: EnrichedActor, deps: { ring: EncryptionKeyRing | null; fetchImpl?: typeof fetch; signal?: AbortSignal }): Promise<ProjectLogAppendResult>`
  - `log.append` tRPC mutation.

- [ ] **Step 1: Write the failing integration tests**

Create `projectLogAppend.spec.ts` with a `setup()` that makes Owner/Editor/Viewer, adds memberships, creates a `logs` folder through `folder.create`, and enables the log with `folderPath: "logs"`. Use `const today = new Date().toISOString().slice(0, 10)`. Cover:

1. `creates the day page in year/month folders`: Editor append `{ text: "First entry", localDate: today, localTime: "14:32" }` → `title === `Log ${today}``, `documentPath === `logs/${today.slice(0,4)}/${today.slice(5,7)}/log-${today}.md``; read that file with `openProjectRepo(project.id)` + `readCommittedFile`; `parseDocumentFile(content, "markdown").body` contains `## 14:32`, `**User test user:**`, `First entry`; `ProjectLogDay` has one row for `(projectId, today)`.
2. `appends without losing the first entry`: two appends; same `documentId`; body index of "First entry" < "Second entry"; one day row; two history commits.
3. `rejects Viewers and accepts Editors`: Viewer append `FORBIDDEN`; Editor succeeds. (Owner is also allowed.)
4. `flat setting puts the page in the folder`: update `yearMonth: false`, append → `logs/log-${today}.md`.
5. `rejects dates outside the allowed window`: `localDate` two days away → `BAD_REQUEST`.
6. `follows a moved day page`: append; `document.move` to `folderPath: []`; append again → same `documentId`, `documentPath === log-${today}.md`, row path updated.
7. `recreates a deleted day page`: append; `document.delete`; append → new `documentId`; path starts with `logs/.../log-${today}` and ends `.md`; row points at the new id.
8. `tracks a suffixed page after a filename collision`: update settings to `yearMonth: false`; create a document in `logs` with title `LOG ${today}` (same slug, different title) via `document.create`; append → path matches `log-${today}-2.md`; append again → same path, one page for the day.
9. `mid-day settings change keeps today's page`: append; update `yearMonth: false` and `folderPath: ""`; append again → same `documentId` and path.
10. `follows a renamed target folder for the existing day`: append; `folder.rename({ projectId, path: ["logs"], name: "journal" })`; append same date → same document, path under `journal/...`; append a second date created with `new Date(Date.now() + 86_400_000).toISOString().slice(0,10)` → `PRECONDITION_FAILED` because `logs` is gone.
11. `AI correction uses corrected text`: `seedTestLlmRouting()`; enable/update `correctWithAi: true`; pass a fake `llmFetch` returning `{ choices: [{ message: { content: "Corrected entry." }, finish_reason: "stop" }], usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } }` to `callerFor(editor, { llmFetch })`; append → body contains "Corrected entry." and not the raw text; `AiUsage` row with `operation: "log.correct_entry"` and `outcome: "success"`.
12. `AI failure saves the original`: same setup with `llmFetch` rejecting; append → body contains the raw text; `correctionWarning: true`; `corrected: false`.
13. `concurrent appends both survive`: `Promise.all` two `log.append` calls with different texts; both succeed; same `documentId`; both texts appear; one day row.
14. `appends at the project root`: enable with `folderPath: ""` and `yearMonth: false`; append → `documentPath === log-${today}.md`.
15. `falls back to the recorded path when the projection lags`: append; delete the `Document` row for the day page directly in the database (the file remains in Git); append again → same `documentId`, and the `Document` projection row exists again afterwards.
16. `notifies after a successful append`: import `* as projectGitRemoteJobs` and `vi.spyOn(projectGitRemoteJobs, "notifyProjectContentChanged")`; append → one call with the project id. If the ESM binding cannot be spied, assert the project Git remote's `nextAttemptAt` moved instead.

- [ ] **Step 2: Run the tests to verify they fail**

Run: `pnpm test:integration apps/web/tests/integration/projectLogAppend.spec.ts`
Expected: FAIL — `log.append` missing.

- [ ] **Step 3: Implement `appendProjectLogEntry`**

In `projectLog.ts`:

- Validate Editor with `assertProjectRole(db, projectId, actor, "Editor", { capability: "content:write" })`.
- Read settings; require `enabled`; validate `text.trim()` (1–20,000), `isValidLogDate(localDate, new Date())`, and `localTime` (`HH:MM`, hours 00–23, minutes 00–59).
- Compute `entryMarkdown = formatLogEntry({ text: trimmed, localTime, authorName: actor.name?.trim() || actor.email || null, timestamps, includeAuthor })`.
- If `correctWithAi`, call `correctLogEntry` before the lock; set `correctionWarning = !corrected`.
- Inside `withProjectRepo(projectId, ...)`:
  - Resolve `ProjectLogDay` by `(projectId, localDate)`: if the projection has `documentId`, use its current path. If the projection has no row, call `repairDocumentProjectionInRepo(db, repo, projectId, row.documentId, row.documentPath)`; a returned row gives the path, and null deletes the stale day row.
  - With no row, compute `folder = logDayFolder(settings.folderPath, localDate, settings.yearMonth)` and `canonical = [...folder, logPageFileName(localDate)].join("/")`. If the canonical file exists and `parseDocumentFile(...).meta.title === logPageTitle(localDate)`, adopt it; otherwise, if a projection row in `folder` has that title, adopt the canonical path first then the lowest suffix; otherwise create.
  - For a create, check the configured base folder (when `settings.folderPath` is non-empty) with `repo.fileExistsInWorktree(settings.folderPath)`; if it is missing, throw `PRECONDITION_FAILED` ("The log folder is missing; an Owner must choose a new one") before creating anything. Then stage missing year/month levels with `stageFolderInRepo` and commit once; then `writeDocumentInRepo` create with `randomUUID()`, `folderPath: folder`, `title: logPageTitle(localDate)`, `content: { kind: "markdown", contentJson: parseDocumentBody(entryMarkdown) }`, `createdAt: new Date().toISOString()`.
  - For an update, read the resolved path with `repo.readCommittedFile(path)`, parse `{ meta, body }`, build `parseDocumentBody(`${body.trimEnd()}\n\n${entryMarkdown}\n`)`, and `writeDocumentInRepo` update with `documentId: meta.id`, `baseCommitSha: file.baseCommitSha`, `changeSummary: "log entry"`.
  - Upsert `ProjectLogDay` with the result id/path.
- After `withProjectRepo` resolves, call `notifyProjectContentChanged(db, projectId)`.
- Return the result.

- [ ] **Step 4: Add the append procedure and schema**

`logAppendInput = z.object({ projectId: z.uuid(), text: z.string().trim().min(1).max(20_000), localDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), localTime: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/) })`. Router: `append: authedProcedure.input(logAppendInput).mutation(({ ctx, input, signal }) => appendProjectLogEntry(ctx.db, input, actorOf(ctx), { ring: ctx.encryptionKeys, fetchImpl: ctx.llmFetch, signal }))`.

- [ ] **Step 5: Run the tests to verify they pass**

Run: `pnpm test:integration apps/web/tests/integration/projectLogAppend.spec.ts`
Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add packages/core/src/services/projectLog.ts apps/web/src/server/api/schemas/log.ts \
  apps/web/src/server/api/routers/log.ts apps/web/tests/integration/projectLogAppend.spec.ts
git commit -m "feat: append daily project log entries"
```

---

### Task 7: Compose page and sidebar

**Files:**

- Create: `apps/web/src/app/(workspace)/projects/[projectId]/log/page.tsx`
- Create: `apps/web/src/app/(workspace)/projects/[projectId]/log/page.test.tsx`
- Modify: `apps/web/src/app/(workspace)/_components/ProjectSections.tsx`
- Test: `apps/web/src/app/(workspace)/_components/ProjectSections.test.tsx`

**Interfaces:**

- Consumes: `project.get.logEnabled`, `project.get.logAiCorrection`, `api.log.append`.
- Produces: the `/projects/[projectId]/log` route and the sidebar section.

- [ ] **Step 1: Write the failing tests**

- `ProjectSections.test.tsx`: add `logEnabled?: boolean` to the query type. Cases:
  - `logEnabled: true`, role `Editor`, wiki off → label order `Documents, Tables, Files, Graph, Imports, Log, Tasks, Activity, Settings`.
  - `logEnabled: true`, role `Viewer` → no Log link.
  - `logEnabled: false`, role `Owner` → no Log link.
  - Collapsed rail: `aria-label="Log"` present when enabled for an Editor.
- `log/page.test.tsx`: mock `next/navigation`, `next/link` and `~/trpc/react` like `settings/page.test.tsx`. Cases:
  - `project.get` with `myRole: "Viewer"`, `logEnabled: true` → "You need write access to add log entries" and no textarea.
  - `logEnabled: false` → "The log is not enabled for this project".
  - `myRole: "Editor"`, `logEnabled: true`, `logAiCorrection: true` → textarea, "Add to log" button, "AI correction is on".
  - Owner sees the same form.

- [ ] **Step 2: Run the tests to verify they fail**

Run: `pnpm --filter @weaver/web exec vitest run -c vitest.config.ts "src/app/(workspace)/_components/ProjectSections.test.tsx" "src/app/(workspace)/projects/[projectId]/log/page.test.tsx"`
Expected: FAIL — no Log route/cases.

- [ ] **Step 3: Add the sidebar section**

Import `NotebookPen` into `ProjectSections.tsx`, add `Log: NotebookPen` to `SECTION_ICONS`, extend `projectSections(projectId, role, trainingRole, wikiEnabled, logEnabled)` with `...(logEnabled && projectRoleAtLeast(role, "Editor") ? [{ label: "Log", href: `${base}/log` }] : [])` after Wiki, and pass `project?.logEnabled === true` from the component.

- [ ] **Step 4: Build the compose page**

`page.tsx` is a client component. Gate with `api.project.get`: disabled → the "not enabled" message; role below Editor → the write-access message. Otherwise render `LogCompose`:

- Heading "Log", short description "Append an update to today's log page."
- Labeled `<textarea>` (max 20,000), "Add to log" button, `Ctrl/Cmd+Enter` submit, busy state.
- Note "AI correction is on" when `logAiCorrection`.
- On submit, compute local date/time from `new Date()` (`YYYY-MM-DD`, `HH:MM`) and call `api.log.append`.
- On success: clear the textarea, show "Added to `<Link>` day title, toast, warn when `correctionWarning`, invalidate `document.list`, `folder.tree` and `project.get`.
- On error: toast the message; keep the text.

- [ ] **Step 5: Run the tests to verify they pass**

Run the same command as Step 2.
Expected: PASS.

- [ ] **Step 6: Typecheck and lint**

Run: `pnpm --filter @weaver/web typecheck && pnpm --filter @weaver/web lint`
Expected: PASS.

- [ ] **Step 7: Commit**

```bash
git add "apps/web/src/app/(workspace)/projects/[projectId]/log" \
  "apps/web/src/app/(workspace)/_components/ProjectSections.tsx" \
  "apps/web/src/app/(workspace)/_components/ProjectSections.test.tsx"
git commit -m "feat: add project log compose page and sidebar"
```

---

### Task 8: Documentation, skill and version

**Files:**

- Modify: `docs/IMPLEMENTATION.md`
- Modify: `docs/CHANGELOG.md`
- Create: `.claude/skills/weaver-log/SKILL.md`
- Create symlink: `.codex/skills/weaver-log` → `../../.claude/skills/weaver-log`
- Modify: `AGENTS.md` (skill table)
- Modify: `package.json` (version `0.1.251`)

- [ ] **Step 1: Update `docs/IMPLEMENTATION.md`**

Add a short "Project log" paragraph after the Wiki paragraph (around line 570): `ProjectLogSettings` (1:1, revision CAS, Owner writes), `ProjectLogDay` date→document identity, `projectLog.ts` append under the project Git lock, `logDayFolder`/`formatLogEntry` in `documents/log.ts`, `projectLogAi.ts` fail-open correction, the `log` router, `ProjectSections` gating, `LogCard` and the compose route. Mention the day page title and the `yearMonth`/flat paths.

- [ ] **Step 2: Add the changelog entry**

Under `[Unreleased]` → `### Added`: "Project log: Owners enable a per-project log with a target folder; Editors append timestamped entries to one Git-backed page per day, with optional year/month folders, author prefixes and silent AI correction."

- [ ] **Step 3: Add the `weaver-log` skill**

Create `.claude/skills/weaver-log/SKILL.md` with frontmatter (`name: weaver-log`, a description for project log changes) and invariants: the settings row and revision guard; Owner/Maintainer/Editor/Viewer roles; `ProjectLogDay` is an identity index, not content truth; the append lock and ordering; root path `""`; folder validation (tracked, not tables); entry format and limits; AI fail-open and usage; the two migration tables; the test commands. Add `ln -s ../../.claude/skills/weaver-log .codex/skills/weaver-log` and a row in the AGENTS.md skill table.

- [ ] **Step 4: Bump the version**

Set `package.json` `version` to `0.1.251`.

- [ ] **Step 5: Run the verification suite**

Run:

```sh
pnpm lint
pnpm typecheck
pnpm format:check
pnpm test:integration apps/web/tests/integration/projectLogSettings.spec.ts apps/web/tests/integration/projectLogAppend.spec.ts
```

Expected: all PASS.

- [ ] **Step 6: Commit**

```bash
git add docs/IMPLEMENTATION.md docs/CHANGELOG.md .claude/skills/weaver-log .codex/skills/weaver-log AGENTS.md package.json
git commit -m "docs: document project log and bump version"
```

---

## Final check

- [ ] Run `pnpm check` (lint + typecheck) and `pnpm format:check`.
- [ ] Run the two integration specs once more.
- [ ] Confirm `git status` is clean and no temporary files were left behind.
- [ ] Bump the patch version before pushing; merge completed work into `main`, push to `origin/main` and clean up the branch/worktree per AGENTS.md Standing Rule #5.
