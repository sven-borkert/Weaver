# Weaver code review · 0.1.249

Reviewed the `main` snapshot at `2dcdc97f75c8646f272ba52d5817ead0a4bcedf1` on November 24, 2026. This report covers the changes since the 0.1.245 review: the fixes for its 26 findings, documents kept out of Git in the normal explorer, and Ask the assistant (`git diff 8faf383..HEAD`, 173 files, +8591/−4631). Older code was read only where a change led into it. It is not a review of the application as a whole. [Previous report](code-review-2026-11-18-v0.1.245.md)

The review was stopped early. Findings 01 to 17 were traced through the current source and its callers. The candidates in the last section were not checked. No lint, type check or test suite was run, see [Scope and verification](#scope-and-verification).

## Status on December 13, 2026

Checked against `main` at 0.1.254 and closed with 0.1.255. The line links in this report refer to the reviewed snapshot.

- **Findings 01 to 13 and 15 to 17** were fixed in 0.1.250 (`3dd3c274`, `27d13b54`).
- **Finding 14** was mostly fixed in 0.1.250. 0.1.255 also keeps bracketed text that the document already contains, such as `[k=v]`.
- **Unverified candidates:** eight of the nine were confirmed and fixed in 0.1.255. The split surrogate pair in `fitPrompt` was already fixed in 0.1.250.
- **Cleanup candidates** were not examined.

## Highest priorities

1. **Keep ZIP imports out of Git when the destination folder is kept out of Git.** The import commits the archive's documents and images, and pushes them when a remote is configured, while the folder keeps its "Not in Git" badge.
2. **Make deleting a document kept out of Git say what it does and check what it deletes.** The dialog promises Git history that does not exist, and the delete no longer checks the revision.
3. **Restore the nightly database integration run.** Its setup check runs a spec file that no longer exists, so the full suite behind it is skipped.

The review found 17 issues. One is P1, 15 are P2 and one is P3. P1 denotes a path to lost user work, corruption of live content, or content leaving the store its owner chose. P2 denotes a material correctness, access-control or operational failure. P3 denotes a narrower defect. Findings 06, 07 and 14 are marked plausible: the mechanism is verified, the trigger or the intent is not.

## Documents kept out of Git

Most findings in this group share one cause. The rules that keep tracked and untracked content apart live in the public service wrappers, and the other write paths (ZIP import, content lifecycle, Git pull) go around them.

### 01 · P1 · ZIP import commits its contents to Git from a folder kept out of Git

The import never consults the untracked store. For a destination folder kept out of Git, `ensureFolders` judges the folder missing by the Git worktree alone, stages a tracked `.folder.json` at the same path, and the documents and images of the archive are committed. A change notification then dispatches the push when a remote is configured. The import reports success and the folder keeps its badge. The same folder header invites the drop ("Drop .md, .py or .zip files here to import"), and a loose `.md` dropped there stays untracked. `importArchiveFolders` has the same gap, and "Replace" against an untracked document fails with `NOT_FOUND`. Resolve the destination against both stores before writing and route an untracked destination through the untracked writer, or refuse the import. Test a ZIP dropped into an untracked folder and assert no commit and no tracked folder. [Folder check](../packages/core/src/services/documentImport.ts#L278) · [Tracked folder staged](../packages/core/src/services/documentImport.ts#L286) · [Archive folders](../packages/core/src/services/documentImport.ts#L337) · [Replace](../packages/core/src/services/documentImport.ts#L446)

### 02 · P2 · Content lifecycle operations bypass the untracked-content guards

The guards for folder delete and create exist only in the public `deleteFolder` and `createFolder`. The content-lifecycle path (MCP `apply_content_lifecycle` and accepted assistant proposals) calls `deleteFolderInRepo` and `createFolderInRepo` directly and decides on the Git worktree alone. A tracked folder that holds only untracked documents is listed as empty, and a `folder_delete` commits the deletion that `folder.delete` refuses. The untracked rows keep the old path. The explorer shows a leftover folder that opens to "Folder not found" and rejects rename, move and create, so the documents are reachable only by search or direct link. In the mirror case, `folder_create` at the path of an untracked folder commits a tracked twin, and documents an agent then creates there are committed. Move the guards into the in-repo functions so every caller gets them. [In-repo folder delete](../packages/core/src/services/folders.ts#L963)

### 03 · P2 · Git pull ignores content kept out of Git

`mergeFetchedBranch` and the projection rebuild after it never read, move or refuse on untracked rows. When another clone renames or deletes a tracked folder that holds an untracked document, the fast-forward adopts the remote tree while the untracked row keeps the old path, with the same phantom folder as in finding 02. A pulled file can also land inside an untracked folder that keeps its badge. A pulled or re-slugged tracked document can take the slug and path of an untracked one, because the allocator checks tracked slugs only. Both then share `<slug>.assets/`, and equally named images are answered from the untracked file. Carry untracked paths along with pulled folder moves, and include untracked slugs in the allocation. [Merge](../packages/core/src/services/projectGitRemoteMerge.ts#L668) · [Fast-forward](../packages/core/src/services/projectGitRemoteMerge.ts#L755) · [Path allocator](../packages/core/src/services/projectGitRemoteMerge.ts#L227)

### 04 · P2 · The delete dialog promises Git history for documents that have none

The explorer's confirmation says "Its Git history remains available for manual recovery" for every document. For a document kept out of Git, confirming removes the row and its images in one transaction, with no commit and no recovery. The removed Outside Git dialog said "Permanently delete". `item.untracked` is available in the explorer adapter but is not passed to the dialog. Pass it through and use the permanent-deletion wording. [Dialog text](<../apps/web/src/app/(workspace)/projects/[projectId]/documents/_components/DocumentMutations.tsx#L302>)

### 05 · P2 · Ask the assistant fails for every document kept out of Git

`document.generateContent` authorizes through `assertEditableMarkdownDocument`, whose lookup reads only the tracked `Document` table. The shared editor offers the button whenever the user can edit. On an untracked document every request ends in `NOT_FOUND` before any model call. The dialog shows "Editing access is no longer available for this document." and "Try again" fails the same way, in the formatted and in the source view. Resolve the document in both stores, or hide the button until that works. [Authorization](../packages/core/src/services/documents.ts#L1309)

### 06 · P2 · Deleting a document kept out of Git no longer checks its revision (plausible)

`document.delete` carries only the project and document IDs. The Outside Git delete it replaced required a revision and answered `CONFLICT`, covered by a test that was removed with it. The explorer listing is polled every 30 seconds. An editor who confirms a delete from a view older than a colleague's save permanently destroys that save, since this content has no history. The mechanism is verified. Whether dropping the check was intended, for parity with the tracked delete that stays recoverable through Git, is not recorded. Combined with finding 04, restore the revision check for untracked content. [Delete](../packages/core/src/services/untrackedDocuments.ts#L968)

### 07 · P2 · A failed carry-along after a folder rename is reported as success (plausible)

After a tracked folder rename or move is committed, the untracked content below it is re-pathed in a separate transaction with the default 5 second limit and no untracked advisory lock. A failure is only passed to error capture. The mutation reports success, nothing reconciles the paths, and every untracked row keeps the old prefix. Without any error, a save that read its row before the carry-along committed can write the stale path back afterwards, separating a document from its already moved images. The transaction issues one update per document, folder and image. The folder size at which it exceeds 5 seconds was not measured. Take the lock, bound the work explicitly, and retry or surface a failed carry-along. [Carry-along](../packages/core/src/services/folders.ts#L834)

### 08 · P2 · The docked assistant cannot answer on a document kept out of Git

On such a document's page the assistant derives its scope from the URL and defaults a new conversation to "Focus on this document" with an untracked ID. `resolveScopeSnapshot` looks that ID up only in the tracked table and throws `NOT_FOUND` before any message or run is created. The composer shows "Couldn't send the message" and every retry fails until the user picks another scope. Before these documents moved into the normal explorer, their page defaulted to the project scope. Default to the project scope for untracked documents, or teach the scope resolver about them. [Scope default](../apps/web/src/components/assistant/useScopeDraft.ts#L30) · [Scope lookup](../packages/core/src/assistant/scope.ts#L66)

### 09 · P2 · ZIP downloads load all untracked content before the archive limits apply

The download reads every untracked text and all image bytes into memory before it checks the archive limits. A folder with many or large images can therefore cost far more memory than the limits are meant to allow. Apply the limits to sizes first and load content only for what passes. [Download](../packages/core/src/services/documentDownload.ts#L49)

### 10 · P3 · An untracked folder can take the reserved root name `tables`

A folder kept out of Git can be created at, or renamed to, the reserved root `tables`. Its images and ZIP downloads break until it is renamed. Apply the reserved-name rule that tracked folders use. [Folder naming](../packages/core/src/services/untrackedDocuments.ts#L1282)

## Access control

### 11 · P2 · The lock-time role check from the 0.1.245 review covers only two operations

The fix for earlier finding 03 re-checks the caller's role under the repository lock for document save and delete through tRPC. Restore, move, image upload, all table and folder writes, MCP writes (including MCP document edits and deletes) and manual proposal acceptance still authorize only before they queue on the lock. A write can wait up to `WEAVER_GIT_LOCK_TIMEOUT_MS` (default 10 seconds, maximum 120). Membership changes do not take the lock. A write queued by an editor who is removed or downgraded in the meantime commits under the old authority: a restore overwrites the current document, a table save replaces content, a delete removes it. Move the check into the shared locked section so every writer inherits it. [Document check](../packages/core/src/services/documents.ts#L2690)

## Ask the assistant

### 12 · P2 · Replacing or inserting at a selection in the formatted view breaks block structure

`applyGeneratedMarkdown` reduces a non-empty selection to a cursor and inserts the reply inside the container that survives. Three selected list items with a sorted list as the reply end in "This content cannot replace the selection.", and a reply of plain paragraphs becomes one item holding three paragraphs. A task-list reply becomes an empty unchecked item with a nested list. Replacing part of a code-block line splits the block around a paragraph. "Insert after selection" on a whole paragraph appends the reply to the same paragraph. After a heading it becomes heading text, and after a list it lands in the last item. The preview shows the reply alone, so the result is visible only after applying. The edit is one undo step in the unsaved draft. Replace whole blocks when the selection covers whole blocks, and insert after the enclosing block. [Apply](../apps/web/src/lib/editor/generated-markdown.ts#L239)

### 13 · P2 · Applying a reply in the source view restructures neighbouring blocks

`spliceGeneratedSource` splices a one-paragraph reply at the raw textarea offset without separators, computes block separators without regard to an enclosing fence or table row, and accepts any result that still parses. With the caret on the blank line between two paragraphs, "Insert at cursor" produces three lines that parse as one paragraph. After a list, the reply and the following paragraph become continuation lines of the last item. A fenced reply inside a fenced block ends the outer block, and the rest of the document is stored as code. None of these is refused. Compute separators from the block around the offset, and refuse an edit that changes blocks outside the edited range. [Splice](../apps/web/src/lib/editor/generated-markdown.ts#L364)

### 14 · P2 · Escaped square brackets can come back as formulas (plausible)

`normalizeLatexDelimiters` converts every `\[x\]` outside code into `$$x$$`. Weaver's serializer writes literal square brackets the same way, and the selection is sent to the model in that form. Selecting "See [1] and [RFC 2119] for details." sends `See \[1\] and \[RFC 2119\] for details.`. If the reply keeps the escapes, "Replace selection" writes math nodes "1" and "RFC 2119" without brackets, in both views and in Save as page. The conversion and the apply path were executed. A real model keeping the escapes was not run. Independent of any model, stored text that contains `\[Enter\]` (exam text, long-text cells) rendered with brackets before this change and now renders as a formula. Escaped parentheses inside link URLs are rewritten the same way. Convert only delimiters that hold plausible LaTeX, or unescape the selection before it is sent. [Conversion](../packages/core/src/editor/latex-delimiters.ts#L16) · [Reply parsing](../packages/core/src/documents/assistantReply.ts#L59)

### 15 · P2 · Large pages and long conversations hit the provider request cap with a dead-end error

`generateDocumentContent` fits the prompt only to the model's context window, and not at all when none is declared. Every provider adapter refuses a request body above 131,072 bytes. A Japanese page of 44,000 characters with 5,000 selected yields a 133,649-byte request on the first ask. An English page with a 14,000-character selection that is rewritten repeatedly crosses the cap on the seventh request. The procedure answers with a generic internal error and the dialog shows "The assistant could not answer. Try again.". Retrying resends the same context and history, so the conversation is dead until the dialog is closed, which discards it. Fit the prompt to the byte cap as well and drop the oldest turns first. [Prompt fitting](../packages/core/src/services/documentGeneration.ts#L135)

### 16 · P2 · Tool events can still carry a split Unicode character

The fix for earlier finding 13 makes only text deltas well-formed. Tool result summaries and bounded tool-call inputs are still cut by UTF-16 code unit, and the shared event store persists any string it is handed. A tool output longer than 200 units with an emoji across the cut ends in an unpaired surrogate. The event insert is then rejected after the tool already ran, and the model receives an internal "tool failed" instead of the output. The same call fails the same way each time. For a propose tool the proposal already exists, so a repeated call adds a second one. A tool input over 2,000 characters with a pair across the cut fails before the tool runs. The cuts were executed. The database rejection is inferred from finding 13's record and PostgreSQL's `jsonb` rules. Cut on whole code points in one shared helper, or sanitize in the event store. [Event store](../packages/core/src/services/assistantRuns.ts#L100) · [Result summary](../packages/ai/src/tools.ts#L37) · [Input bound](../packages/core/src/assistant/events.ts#L111)

## CI

### 17 · P2 · The nightly database integration workflow runs a spec file that no longer exists

The setup check added for earlier finding 24 runs `apps/web/tests/integration/localDocument.spec.ts`, which was deleted when documents kept out of Git moved into the normal explorer. Vitest exits with code 1 when no test file matches, the job stops, and the full integration run behind it is skipped. This is the only CI job that runs the database integration suite, including the new `untrackedDocuments.spec.ts`. The result is derived from the workflow, the scripts and the installed Vitest sources. The workflow was not executed. Point the check at a spec that exists. [Setup check](../.github/workflows/integration.yml#L67)

## Unverified candidates

The review stopped before these were checked. Each needs confirmation before any work is planned on it.

- Plot poles written as negative powers still draw a line across the pole. [Expression](../packages/core/src/editor/plot-expression.ts#L190)
- `prepareContent` runs on the root client inside a transaction, which would stall with a one-connection pool. [Untracked write](../packages/core/src/services/untrackedDocuments.ts#L634)
- The review queue ignores documents kept out of Git. [Review queue](../packages/core/src/services/documentReview.ts#L355)
- The folder depth limit is not applied to untracked subfolders when a tracked folder moves. [Move](../packages/core/src/services/folders.ts#L727)
- The editor session ignores a refetch when an untracked revision repeats. [Session](../apps/web/src/lib/documents/use-document-session.ts#L171)
- `fitPrompt` can split a surrogate pair. [Fitting](../packages/core/src/services/documentGeneration.ts#L89)
- The `latest` promotion guard can stall when a newer commit reuses the version. [Promotion](../deploy/ci/build-images.sh#L209)
- A failed upgrade becomes the "previous" release for rollback. [Previous tag](../deploy/weaver-upgrade#L71)
- Document history starts one `git cat-file` per commit on every page. [History](../packages/core/src/services/documents.ts#L1995)

Fourteen groups of cleanup candidates were also collected and not examined: leftovers of the removed Outside Git editor, duplicated helpers, the `/documents/local` redirect, and similar.

## Scope and verification

The review read the diff from `8faf383` to `2dcdc97` and followed each change into its callers. It covered the untracked document store and its explorer integration, folder and document services, ZIP import and download, Git pull, the content-lifecycle path, the document assistant dialog with its Markdown apply paths, LaTeX delimiter handling, assistant events, and both CI configurations. Code that the diff does not touch or reach was not reviewed.

- **Tracing.** All 17 findings rest on reading the current source and its callers. Fourteen are confirmed. Three (06, 07, 14) are plausible.
- **Executed in isolation.** The LaTeX delimiter conversion and the reply apply path (14), the string cuts behind finding 16, and the request sizes in finding 15.
- **Not run.** `pnpm lint`, `pnpm typecheck`, `pnpm test`, `pnpm format:check`, the database integration suite, the Playwright end-to-end suite, both CI workflows, and any live deployment. No finding was reproduced against PostgreSQL.
