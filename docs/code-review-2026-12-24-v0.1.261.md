# Weaver 0.1.261 code and security review

Reviewed `main` at `990e5767bcc4d997d578fb978752a170e25387ec` on 24 December 2026.

## Summary

**Prioritize reviewer authorization and the pause on automatic Git pushes.** Weaver can mark a document as reviewed by combining a former role with newer group membership. A worker interruption can also leave a divergent Git merge eligible for automatic publication before an Owner reviews it. Both gaps remain in workflows changed in 0.1.260.

The review found **five medium and four low severity issues**. No critical or high severity issue was confirmed in scope. The clearest risk in ordinary use is an imported Word table that displays one email address and links to another.

| ID  | Severity | Finding                                                             | Evidence        |
| --- | -------- | ------------------------------------------------------------------- | --------------- |
| 01  | Medium   | A review can use a combination of permissions that never existed    | Service probe   |
| 02  | Medium   | A failed pull can leave automatic pushes enabled after a merge      | Source trace    |
| 03  | Medium   | ZIP Replace can overwrite a document that left the previewed folder | Service probe   |
| 04  | Medium   | Pull recovery can put notes under the wrong folder                  | Git fixtures    |
| 05  | Medium   | A Word table can link to the wrong email recipient                  | DOCX and render |
| 06  | Low      | Deeply nested Word tables lose row breaks                           | DOCX and parser |
| 07  | Low      | Requests receiving 429 still incur credential verification          | Source trace    |
| 08  | Low      | Some failed single sign-ons leave no sign-in event                  | Source trace    |
| 09  | Low      | A password change advances the displayed last sign-in               | Source trace    |

**Scope.** I reviewed all 25 changed files in `e9676b49..990e5767` (`b3e73a75`, `1336e239`, `990e5767`) and traced their callers. Findings 01–06 concern those workflows, including gaps that predate the fixes. Findings 07–09 come from a narrower check of authentication, diagnostics and API admission changes since `dbdba4b7`, the snapshot in the [previous review](code-review-2026-12-23-v0.1.256.md). This review did not re-audit the entire application or retest all 44 previous findings. Line numbers refer to the reviewed commit.

## Medium severity

### 01. Reviewer checks can combine incompatible membership states

For documents kept outside Git, moving `committedReviewerCheck` inside the transaction catches revocations that happen [while a review waits for the write lock](../apps/web/tests/integration/untrackedDocuments.spec.ts#L1321-L1376). Changes can still occur after that wait. The [write lock](../packages/core/src/services/untrackedDocuments.ts#L241-L243) uses `weaver:untracked:` plus the project ID. [Role changes](../packages/core/src/services/projectMembers.ts#L176-L184) and [group edits](../packages/core/src/services/reviewerGroups.ts#L253-L273) use a [different lock](../packages/core/src/services/projectMembers.ts#L299-L305). Group deletion [takes neither](../packages/core/src/services/reviewerGroups.ts#L277-L285).

The [reviewer check](../packages/core/src/services/reviewerGroups.ts#L77-L114) reads the project roster and then the groups. Under PostgreSQL's default [Read Committed isolation](https://www.postgresql.org/docs/17/transaction-iso.html#XACT-READ-COMMITTED), these reads can see different commits. An Owner outside the assigned group cannot review while the group has a member. If another Owner demotes the first to Viewer and then empties the group between reads, the first read supplies the old Owner role and the second supplies an empty group. That combination activates the Owner fallback.

**Evidence.** With in-memory database responses, [markUntrackedDocumentReviewed](../packages/core/src/services/untrackedDocuments.ts#L867-L889) rejected all three consistent states. The mixed reads reached the update with the acting user's ID as reviewer. This demonstrates the decision error. Its frequency under real scheduling is unknown.

**Fix and test.** Acquire the membership lock before the untracked lock, following the [pull job's order](../packages/core/src/services/projectGitRemoteJobs.ts#L515-L526). Include group deletion in the same locking protocol. Test both commit orders with two database connections and assert the stored reviewer and revision as well as the response.

### 02. An interrupted divergent pull can publish without Owner review

The worker [records repair tokens](../packages/core/src/services/projectGitProjectionRepairs.ts#L24-L42) before merging. It [publishes the Git ref](../packages/core/src/services/projectGitRemoteMerge.ts#L1011-L1019) before PostgreSQL commits the [automatic push pause](../packages/core/src/services/projectGitRemoteJobs.ts#L533-L560). If the worker exits in between, or the database transaction rolls back and the [fallback update](../packages/core/src/services/projectGitRemoteJobs.ts#L563-L585) loses its lease, the previous `enabled: true` can survive. The new repair path [rebuilds content and clears tokens](../packages/core/src/services/projectGitProjectionRepairs.ts#L81-L101) without settling that decision.

After lease expiry, [discovery](../packages/core/src/services/projectGitRemoteJobs.ts#L141-L176) and [push admission](../packages/core/src/services/projectGitRemoteJobs.ts#L261-L291) can select the project again. The remote tip is a [parent of the merge](../packages/core/src/services/projectGitRemoteMerge.ts#L1147-L1157), so an [ordinary push](../packages/git-store/src/remote.ts#L522-L534) can succeed if the remote has not advanced. The risk concerns tracked content on an already configured remote. Documents kept outside Git remain in PostgreSQL.

**Fix and test.** Persist a pending pull outcome before publishing the ref. Block all push paths while it is unresolved. Record the original and proposed SHAs and whether review is required, so a restart can resolve the outcome safely. Combine the [lost-lease case](../apps/web/tests/integration/projectGitRemotePull.spec.ts#L2907-L2989) with the [divergent pull assertions](../apps/web/tests/integration/projectGitRemotePull.spec.ts#L3124-L3170). Simulate a restart and advance past lease expiry. No push should be admitted until an Owner re-enables it. Until fixed, leave automatic pushes off during divergent pulls that require review.

### 03. ZIP Replace accepts a stale location

For an entry without a Weaver ID, [collision detection](../apps/web/src/lib/documents/zip-import.ts#L249-L278) matches title **and folder**. The dialog [shows the path](<../apps/web/src/app/(workspace)/projects/[projectId]/documents/_components/ImportZipDialog.tsx#L479-L485>) and sends the [selected ID and revision](<../apps/web/src/app/(workspace)/projects/[projectId]/documents/_components/ImportZipDialog.tsx#L275-L296>). If another editor moves that document while the import is queued, the collision may no longer exist.

The [untracked replacement](../packages/core/src/services/documentImport.ts#L554-L589) uses the ordinary draft save. Its [revision comparison](../packages/core/src/services/untrackedDocuments.ts#L627-L630) checks only the first 24 characters, which [survive moves](../packages/core/src/services/untrackedDocuments.ts#L103-L112). A service probe supplied the old revision for an import aimed at `team/notes.py`. The [save](../packages/core/src/services/untrackedDocuments.ts#L723-L743) wrote the replacement to `archive/notes.py`. There is no Git history for that document. This was already possible when moves left the entire revision unchanged.

**Fix and test.** Keep open drafts saveable after a move. For Replace, compare the full preview revision under the row lock, as the [tracked path](../packages/core/src/services/documentImport.ts#L654-L665) does. Test a move between preview and replacement for Python and Markdown. Expect `CONFLICT` and unchanged content and assets.

### 04. Pull recovery guesses folder identity from later history

The [repair](../packages/core/src/services/projectGitProjectionRepairs.ts#L44-L52) passes `head, head` to `followPulledTree`. The original tree is gone from the comparison. [readFormerFolderMetadata](../packages/core/src/services/folders.ts#L250-L278) requires the last metadata change and last directory change to share a commit, then accepts the first parseable metadata among five history entries. Both assumptions can fail.

I ran the [folder mapping](../packages/core/src/services/projectGitRemoteMerge.ts#L800-L863) against temporary Git repositories using Weaver's Git reader and recorded the requested database writes for `team/notes.md`.

| Git history                                                             | Ordinary pull                      | Recovery after rollback          |
| ----------------------------------------------------------------------- | ---------------------------------- | -------------------------------- |
| Move `team` to `crew` in one commit                                     | Move to `crew`                     | Move to `crew`                   |
| Move the metadata first, then the remaining tracked file                | Move to `crew`                     | Recreate `team` outside Git      |
| Move the original to `crew`, reuse `team` with metadata `{}`, delete it | Keep the second `team` outside Git | Move to the first folder, `crew` |
| Move the original to `crew` and create a new `team` with a different ID | Leave under the new `team`         | Leave under the new `team`       |

In the third case the lookup skips the unreadable file and finds the retired identity. In the last case, [the existing path check](../packages/core/src/services/projectGitRemoteMerge.ts#L805-L811) skips identity resolution entirely. The rows stay in the same project and outside Git, but users find them under an unrelated folder.

**Fix and test.** Retain the pre-pull SHA or a durable move plan with the repair token. Resolve unique folder IDs before accepting a reused path. Treat unreadable or ambiguous identities as unknown and preserve the content separately. Add these histories to the [existing reuse test](../apps/web/tests/integration/projectGitRemotePull.spec.ts#L2461-L2524), including images, subfolders and a second repair pass.

### 05. Imported Word email links can address someone else

A plain DOCX cell containing `user_name@example.org` displayed that address, but only the suffix was clickable. The [Word converter](../packages/ingestion/src/native/htmlToMarkdown.ts#L62-L70) retained Turndown's escape before the underscore. The [renderer](../apps/web/src/lib/editor/render.tsx#L37-L71) produced the equivalent of the following markup before and after a save.

```html
user_<a href="mailto:name@example.org">name@example.org</a>
```

A reader could send mail to the wrong recipient. No message was sent. The previous converter also built an incorrect link, but left a visible backslash. A plain URL containing `user_guide` likewise acquired a backslash in its destination.

**Fix and test.** Preserve complete plain email addresses and URLs at the text conversion step, then escape Markdown table delimiters. Extend the [cell tests](../packages/ingestion/src/native/htmlToMarkdown.test.ts#L36-L51) to check the full rendered label and destination after DOCX conversion, save and reopen. A text-only assertion misses the email error.

## Low severity

### 06. A third table level joins distinct rows

The [inner table conversion](../packages/ingestion/src/native/htmlToMarkdown.ts#L59-L69) joins rows with newlines. The next enclosing table turns every newline in a cell into a space. A DOCX fixture with two port rows produced one text run, `ports 80 | http 443 | https`. The [deep nesting test](../packages/ingestion/src/native/htmlToMarkdown.test.ts#L25-L34) checks that each string occurs once. Preserve row boundaries separately from paragraph whitespace and assert a hard break between the two rows at depth three.

## Earlier security fixes checked in this review

These three low severity findings concern changes between `dbdba4b7` and `e9676b49`.

### 07. Repeated failures still cost a credential check after rate limiting

The [project API](../apps/web/src/server/projectApi/dispatch.ts#L49-L59) performs a [key lookup](../packages/core/src/security/projectMachine.ts#L36-L48) before checking the [failure counter](../apps/web/src/server/projectApi/dispatch.ts#L131-L149). The [external feed](../apps/web/src/app/api/ingestion/external/route.ts#L65-L88) also calls the [verifier](../packages/core/src/security/bearer.ts#L74-L90) before counting a rejected, well-formed credential. An integration retrying a revoked key continues to incur verification work even when every response is 429. No outage or load threshold was measured.

Preserve access for valid keys sharing the same address. Bound concurrent verification and coalesce repeated failed checks without retaining raw credentials. Extend the [shared-address test](../apps/web/src/server/projectApi/dispatch.test.ts#L76-L84) with a delayed verifier and assert both the work bound and successful admission of a valid key.

### 08. Direct single sign-on errors can be absent from diagnostics

The [auth route](../apps/web/src/app/api/auth/[...all]/route.ts#L13-L31) checks POST failures only for email sign-in. The [OIDC callback logger](../apps/web/src/server/auth/signInEvents.ts#L73-L86) returns on `!location` and expects a redirect with an error parameter. A direct HTTP refusal, such as a [blocked sign-in start](../packages/auth/src/oidc.ts#L72-L80) or [session gate rejection](../packages/auth/src/index.ts#L267-L296), can therefore leave no `auth.signin.failed` event despite the [operator guide](setup.md#L1106-L1112).

Record terminal errors at both OIDC boundaries with a fixed reason and status. Retain the confirmed-account rule and omit request bodies. Test direct errors alongside the [existing redirect case](../apps/web/tests/integration/signInAudit.spec.ts#L176-L195), with one event per failed attempt.

### 09. Changing a password advances the last sign-in time

The [session hook](../packages/auth/src/index.ts#L331-L345) passes an undefined sign-in description for replacement sessions. The [web handler](../apps/web/src/server/auth/index.ts#L43-L49) checks it before recording a diagnostic, then updates `lastLoginAt` unconditionally. The [password change flow](../packages/auth/src/passwordChange.ts#L24-L32) requests session replacement. The [admin list](<../apps/web/src/app/(workspace)/admin/users/_components/UsersAdminPage.tsx#L75-L80>) can therefore show a later sign-in than the audit log.

Update the timestamp only for a recognized sign-in. Extend the [password change test](../apps/web/tests/integration/signInAudit.spec.ts#L73-L87) to verify that both the event count and the timestamp stay unchanged.

## Verification and limits

**191 checks passed** across the following focused runs. The probes above were separate from these counts.

| Checks                                                                   | Passed |
| ------------------------------------------------------------------------ | -----: |
| Git merge, native DOCX and HTML conversion, external MCP schema tests    |     60 |
| Authentication hooks, OIDC and password change gate                      |     23 |
| Project API dispatch, ZIP import helpers and auth request paths          |     24 |
| Editor links                                                             |     68 |
| Compose and Dockerfile assertions in `scripts/compose-services.test.mjs` |     16 |

The [worker](../docker/worker.Dockerfile#L40-L44) and [MCP](../docker/mcp.Dockerfile#L33-L37) images set `pnpm_config_verify_deps_before_run=false` in their runtime stages. The [MCP pause test](../packages/external-mcp/src/schemas.test.ts#L553-L561) now checks the longest pause as a share of elapsed time. The [implementation](../packages/external-mcp/src/schemas.ts#L424-L431) includes deliberate sleeps in that elapsed time, so the result does not establish an absolute latency bound.

Service probes used in-memory database doubles. Git fixtures used real local commits with recorded database operations. Word checks used generated DOCX files and static rendering. No live database integration, browser suite, container startup, external Git push or load test was run. Only this report was added.
