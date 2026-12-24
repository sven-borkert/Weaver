# Weaver code review · 0.1.255

Reviewed `main` at `389afaed9f06b01cc76489fe6166538fc3fc8aff` on December 14, 2026 (Weaver 0.1.255). This review concentrates on the 0.1.250–0.1.255 fixes and the shared paths they touch: project advisory locks, the untracked document store, Git pull publication and the Project Log entry parser and AI correction. Older code was read where these paths lead into it; this is not a line-by-line review of every package. [Previous review](code-review-2026-11-24-v0.1.249.md) · [Project Log review](code-review-2026-12-12-project-log.md)

## Highest priorities

1. **Canonicalize project IDs before hashing them into advisory locks.** A UUID in upper case resolves to the same project and passes `z.uuid()`, but hashes differently. An uppercase request bypasses the untracked-content lock and the membership lock, so its writes can interleave with a Git pull or membership change.
2. **Reconcile untracked paths after Git pull publication independently of the pull transaction.** The pull publishes the Git commit before its PostgreSQL transaction commits; if that transaction fails or misses its fence, the untracked relocations are rolled back or committed without the repair step, leaving rows and Git out of step.
3. **Require the Project Log correction to preserve code and Markdown structure.** The checker ignores code content, blank lines, indentation and punctuation-only lines, so a model reply that changes a shell command or paragraph structure is accepted as a successful correction.

The review found six issues: three P2 and three P3. P2 denotes a material correctness, access-control or operational failure. P3 denotes a narrower defect. The examples in finding 03 and 06 are output of the real functions.

## Locking and Git pull

### 01 · P2 · Advisory lock keys depend on the case of the project UUID

`lockProjectMembershipWrites` hashes the raw request string, and `lockUntracked` and `projectGitRemote.locked` do the same for their keys ([membership lock](../packages/core/src/services/projectMembers.ts#L299), [untracked lock](../packages/core/src/services/untrackedDocuments.ts#L225), [remote settings lock](../packages/core/src/services/projectGitRemote.ts#L117)). Most callers pass the project ID straight from the tRPC input, for example member removal, reviewer groups and project key policy changes ([member removal](../packages/core/src/services/projectMembers.ts#L246), [group update](../packages/core/src/services/reviewerGroups.ts#L255), [key policy](../packages/core/src/services/projectApiKeys.ts#L314)). Only Project Log lowercases before taking the membership lock ([Project Log](../packages/core/src/services/projectLog.ts#L147)); the Git repository lock already has a canonical helper that lowercases UUIDs ([canonicalProjectRepoId](../packages/git-store/src/advisoryLock.ts#L42)).

`z.uuid()` accepts uppercase UUIDs, and PostgreSQL treats UUID values case-insensitively. In the test database, `'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'::uuid = 'AAAAAAAA-AAAA-4AAA-8AAA-AAAAAAAAAAAA'::uuid` was true while `hashtextextended` of the two strings was different. Prisma finds the project for either spelling, but the advisory lock keys differ.

A request that uses an uppercase project ID therefore runs without the lock held by the lowercase canonical ID used by a Git pull (whose transaction uses the database row's ID) or by another client. An untracked save, move or folder change can run while `followPulledTree` is relocating the same rows, defeating the serialization added to keep untracked paths consistent with pulled folders. Membership changes and Project Log settings can likewise race. Normalize the UUID to lowercase inside `lockProjectMembershipWrites`, `lockUntracked` and `projectGitRemote.locked`, using one shared helper rather than per-service `.toLowerCase()` calls.

### 02 · P2 · A post-publication transaction failure leaves pulled Git content and untracked paths out of step

For a pull that changes content, `publishPulled` first updates untracked folders, documents and assets through `followPulledTree`, then calls `publishTreeCommit` while still inside the PostgreSQL transaction opened by the pull job ([publishPulled](../packages/core/src/services/projectGitRemoteMerge.ts#L966), [followPulledTree](../packages/core/src/services/projectGitRemoteMerge.ts#L898), [pull transaction](../packages/core/src/services/projectGitRemoteJobs.ts#L514)). `durableMergeSha` is recorded immediately after the merge returns, but the transaction has not committed yet.

If that transaction fails after `publishTreeCommit` — for example from a commit-time database error or timeout — the catch branch deliberately retains the published Git commit and records it on the root client ([recovery](../packages/core/src/services/projectGitRemoteJobs.ts#L561)). PostgreSQL rolls back all of `followPulledTree`'s untracked row moves and reslugs, while Git HEAD already contains the pulled tree. The subsequent repair, `repairProjectAfterGitPull`, rebuilds only tracked documents and tables ([repair](../packages/core/src/services/projectGitProjectionRepairs.ts#L106)); nothing moves untracked rows back into step. A tracked folder deleted or moved by the remote therefore leaves its untracked content at the old path, reproducing the phantom-folder failure the follow code was added to prevent.

The fence-miss branch has a related gap: when `recorded.count` is zero the transaction callback returns `null`, which commits the changes made so far, but the caller treats the pull as unmerged and returns before `repairProjectAfterGitPull` ([fence check](../packages/core/src/services/projectGitRemoteJobs.ts#L537), [early return](../packages/core/src/services/projectGitRemoteJobs.ts#L603)). Make the post-publication reconciliation durable and idempotent outside the transaction that publishes Git (or recover from the published HEAD after either outcome), and do not skip projection repair once Git has advanced.

## Project Log AI correction

### 03 · P2 · The correction check accepts changed code and changed Markdown structure

The system prompt tells the model to preserve Markdown formatting and code blocks verbatim ([prompt](../packages/core/src/services/projectLogAi.ts#L21)). `normalizeLogCorrection` only compares the fenced-block delimiter lines and delegates the rest to `isCorrectedLine` ([accept](../packages/core/src/services/projectLogAi.ts#L146)). That function compares only word tokens with fuzzy matching; it ignores indentation, punctuation, empty lines and lines without word characters ([line check](../packages/core/src/services/projectLogAi.ts#L87), [line split](../packages/core/src/services/projectLogAi.ts#L129)).

Running the real `normalizeLogCorrection` accepted each of these replies:

| Original                                | Accepted reply                        |
| --------------------------------------- | ------------------------------------- |
| `rm -rf /tmp/build` in a `sh` fence     | `rm -r /tmp/build` in the same fence  |
| `First paragraph.\n\nSecond paragraph.` | `First paragraph.\nSecond paragraph.` |
| `!!!`                                   | `;;;`                                 |

The first changes a destructive shell command, the second merges two paragraphs into one, and the third replaces an entry containing only punctuation. None produces a correction warning, and the corrected text replaces the entry; the original is not kept. Compare fenced code spans byte-for-byte, preserve the non-empty line and blank-line layout and leading indentation, and reject punctuation-only lines whose characters changed.

## Untracked store and review

### 04 · P3 · Path-only changes to untracked documents do not advance their revision

The editor ignores a document refresh whose `baseCommitSha` equals the one it already has, which is why untracked writes use a random new revision ([session guard](../apps/web/src/lib/documents/use-document-session.ts#L171), [revision](../packages/core/src/services/untrackedDocuments.ts#L94)). `projectionColumns` uses that helper, but `moveUntrackedDocument` updates only `path` ([move](../packages/core/src/services/untrackedDocuments.ts#L1020)), `reslugUntrackedDocument` updates `path` and `slug` without calling `projectionColumns` when the body has no asset prefix ([reslug](../packages/core/src/services/untrackedDocuments.ts#L1079)), and `moveUntrackedPrefix` rewrites paths with SQL without touching `revision` ([prefix move](../packages/core/src/services/untrackedDocuments.ts#L211)).

For an open untracked document with images, moving it to another folder leaves the editor's draft on the old path while the image rows move. The image provider resolves relative images from that stale path ([image provider](<../apps/web/src/app/(workspace)/projects/[projectId]/documents/_components/DocumentEditor.tsx#L520>)), so images become unavailable until the editor is reloaded or saved. Tracked moves get a new commit SHA and refresh normally. Give path and slug changes a new revision as well, including the prefix moves used by folder moves and Git pull.

### 05 · P3 · Untracked mark-reviewed checks reviewer eligibility before taking the lock

`markUntrackedDocumentReviewed` computes `isReviewer` from the current project membership and groups before `rewriteHeader` acquires the untracked lock ([review mark](../packages/core/src/services/untrackedDocuments.ts#L802)). The locked callback only calls that precomputed closure, despite the helper's comment that the reviewer check runs inside ([write helper](../packages/core/src/services/untrackedDocuments.ts#L249)). The tracked path computes the same check inside the locked callback ([tracked mark](../packages/core/src/services/documentReview.ts#L207)).

If an Owner who relies on the Owner fallback is downgraded to Viewer while their request waits for the lock, the role recheck inside the lock accepts Viewer, and the stale Owner result still authorizes the stamp. Compute the reviewer check from `tx` inside the locked callback, as the tracked path does.

### 06 · P3 · A URL-style status line inside a list can still become an empty bullet

`parseBodyKeepingStatusLines` keeps any link reference definition that is used and whose target looks like a URL or path, without checking whether the definition sat inside a list item or other container ([definition selection](../packages/core/src/editor/markdown.ts#L381)). Markdown-it consumes such a definition and leaves the list item empty. `parseLogEntry` runs this parser on every entry ([entry parser](../packages/core/src/documents/logEntry.ts#L56)).

For the entry `- [api]: https://example.com\n\nSee [api].`, the real `parseLogEntry` produces:

```markdown
-

See [api](https://example.com).
```

The status line is gone and an empty bullet remains; the round-trip validation accepts it because an empty item is valid. Only keep reference definitions that are top-level, or rewrite non-top-level ones as literal status text when dropping them would leave a container empty.

## Scope and verification

The review traced the 0.1.250–0.1.255 changes into the Git store, advisory lock helpers, pull job, Project Log parser and correction service, untracked document store and document editor session.

- **Executed.** The real `normalizeLogCorrection` on the replies in finding 03, the real `parseBodyKeepingStatusLines`/`parseLogEntry` on the status-line inputs in finding 06, and a PostgreSQL query showing UUID equality is case-insensitive while `hashtextextended` differs by case (finding 01). `zod`'s `z.uuid()` accepted an uppercase UUID.
- **Unit tests.** `pnpm test` exited 0; the focused `generated-markdown.test.ts` run passed 45 tests. The repository was left unchanged apart from this report.
- **Not run.** `pnpm lint`, `pnpm typecheck`, the database integration suite, the Playwright suite, a live model provider and a browser.
