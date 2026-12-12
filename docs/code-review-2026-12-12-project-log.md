# Weaver code review · Project Log (0.1.252)

Reviewed the Project Log change on `main` on December 12, 2026: the 13 commits after `27d13b54`, ending at `7e42b0b89eb3808319a0ebc044d5cb13ef3df2d1` (Weaver 0.1.252). The change touches 33 files. It adds the log settings and day-page tables, the settings and append services, AI correction, the Log compose page, the settings card and the sidebar entry. This report covers that change only, not the application as a whole. [Design](superpowers/specs/2026-12-12-project-log-design.md) · [Plan](superpowers/plans/2026-12-12-project-log.md) · [Skill](../.claude/skills/weaver-log/SKILL.md)

## Highest priorities

1. **Stop entries from losing text.** A status line inside a list or quote, or one whose label appears again in the entry, is dropped while the page reports success and clears the draft (01, 02). One of these shapes also blocks every later append to that day's page.
2. **Check the model's reply before it replaces an entry.** With AI correction on, whatever the model returns is stored as the user's update, and the original is kept nowhere (07).
3. **Let appends continue when a folder kept outside Git occupies the year or month path.** Every Editor's append fails with a folder-creation message until an Owner changes the layout (12).

The review found 21 issues. Two are P1, ten are P2 and nine are P3. P1 denotes a path to lost user work or corruption of live content. P2 denotes a material correctness or operational failure. P3 denotes a narrower reporting, presentation or documentation defect. The stored results quoted in findings 01 to 08 are the observed output of the real functions. Findings 09 to 21 are based on tracing the source and its callers. None of them was run against a database, a Git repository, a model provider or a browser.

A _status line_ in this report is a line such as `[14:30]: restart` or `[api]: ok`: a bracketed label followed by a colon. Markdown reads such a line as a link reference definition, which renders as nothing, so the log escapes the bracket to keep the line visible. In the examples, `\n` marks a line break.

## Entry parsing and storage

### 01 · P1 · A status line inside a list or quote is saved as an empty item

| Entry as typed                  | Stored on the day page                 |
| ------------------------------- | -------------------------------------- |
| `- [api]: ok\n- [db]: degraded` | Two empty bullets                      |
| `- deploy\n  - [api]: ok`       | `- deploy` with an empty nested bullet |
| `- deploy\n\n  [api]: ok`       | `- deploy`                             |
| `> status\n>\n> [api]: ok`      | `> status`                             |

Each entry saves with the "Added to the log" toast and clears the draft, so the status text is gone. Ordered and task-list items keep the line, and a quote that holds only a status line is refused as unsupported Markdown. The second shape also blocks the page. The stored empty nested bullet reads back as a heading inside a list item, the document schema rejects that on the next save, and every later append to that day's page fails with `Invalid content for node listItem` until someone repairs the page by hand.

The escape looks only at the top-level blocks the lexer returns. A status line nested in a list or quote is never escaped, and the parser consumes it as a link definition. Escape such lines at any depth, or refuse an entry when text from the input is missing from the parsed result. Add nested cases to the entry tests. [Status-line escape](../packages/core/src/documents/logEntry.ts#L40) · [Top-level blocks only](../packages/core/src/editor/markdown.ts#L322) · [Schema check on save](../packages/core/src/services/documents.ts#L1129) · [Existing tests](../packages/core/src/documents/logEntry.test.ts)

### 02 · P1 · A status line is dropped when its label appears elsewhere in the entry

| Entry as typed                                                       | Stored on the day page                   |
| -------------------------------------------------------------------- | ---------------------------------------- |
| `[deploy]: done\n\nDetails: [deploy](https://ci.example.com/run/42)` | Only the Details paragraph               |
| ``Use `[x]` for done.\n\n[x]: shipped``                              | Only the first paragraph                 |
| `[14:30]: restart\n[14:30]: all services back up`                    | `[14:30](restart): all services back up` |

Each append succeeds and clears the draft. A status line stays a live link definition when its label occurs anywhere in the entry's other blocks, fenced code excepted, and the check is a plain substring match. Inline-link text, a code span and a second status line with the same label all count as a use. Two status lines with the same label survive when a blank line separates them, which an existing test covers, but not when they are adjacent. The 0.1.252 changelog entry about preserving `[14:30]: restart` therefore holds only for a top-level line whose label is not repeated. Decide from the parsed reference links instead, or keep a definition only when its destination looks like a URL or path and escape it otherwise. [Label match](../packages/core/src/documents/logEntry.ts#L46) · [Changelog entry](CHANGELOG.md#L9)

### 03 · P2 · A status line followed by a closing checklist is saved as literal text

`[14:30]: restart\n\n- [x] verify\n- [ ] cleanup` is stored as one paragraph of escaped text: `\[14:30\]: restart`, then `\- \[x\] verify` and `\- \[ \] cleanup`. The checkboxes are gone. The same entry without the status line, or with a sentence after the list, is stored as a real task list. `See [docs]\n\n[docs]: https://example.com\n\n- [x] verify` also loses its link.

To notice definitions the lexer dropped, the code compares the lexer blocks' joined source with the entry text. A task-list block carries a trailing newline that the trimmed entry lacks. The comparison therefore fails whenever a checklist is the last block, and the whole entry takes the literal fallback. Detect dropped definitions directly, or compare with trailing newlines removed. [Source comparison](../packages/core/src/documents/logEntry.ts#L45) · [Literal fallback](../packages/core/src/documents/logEntry.ts#L81)

### 04 · P2 · A later append rewrites earlier entries on the day page

Each append parses the whole stored page and serializes it again together with the new blocks. With timestamps and the author prefix off, nothing separates two entries, so adjacent lists merge and ordered items are renumbered. Appending `1. stop service\n2. patch`, then `1. start service`, then `1. verify` leaves one list `1. stop service`, `2. patch`, `3. start service`, followed by `1. verify`. The second entry's number changed in the commit of the third append, and its boundary is gone. With the author prefix on and a display name that is an e-mail address, the second append turns the first entry's `**bob@example.com:**` into `**[bob@example.com](mailto:bob@example.com):**`. Append the new entry's serialized Markdown to the stored body instead of serializing the page again, or separate adjacent lists and build the prefix in its canonical form. [Page re-parse](../packages/core/src/services/projectLog.ts#L474) · [Combined content](../packages/core/src/services/projectLog.ts#L499) · [Author prefix](../packages/core/src/documents/logEntry.ts#L28)

### 05 · P2 · Leading indentation on the first line changes the entry's structure

The text is trimmed in four places, which removes the first line's indentation and leaves the rest. `  - a\n  - b\n  - c`, as pasted from a nested list, is stored as `- a` with `b` and `c` nested under it instead of three siblings. An entry that starts with a four-space indented code block is stored as a paragraph. Strip leading blank lines and trailing whitespace only, or remove the indentation common to all lines, in all four places. [Entry parser](../packages/core/src/documents/logEntry.ts#L69) · [Input schema](../apps/web/src/server/api/schemas/log.ts#L34) · [Append service](../packages/core/src/services/projectLog.ts#L425) · [Compose page](<../apps/web/src/app/(workspace)/projects/[projectId]/log/page.tsx#L147>)

### 06 · P3 · An invisible control character is refused with a file-import message

`Agenda\u000BItem one` (a vertical tab, as pasted from a slide) and terminal output with color codes such as `tests passed \u001b[32mOK\u001b[0m` are refused with "The file is not a text file (it contains binary or control characters)". No file is involved, the compose page shows the message as it is, and nothing tells the user which character to remove. The entry parser reuses the file-import guard, which rich-text document saves do not apply. Use `isPlainText` with a log-specific message, or normalize vertical tabs and form feeds and strip other control characters while still refusing NUL. [Guard call](../packages/core/src/documents/logEntry.ts#L76) · [Guard and message](../packages/core/src/documents/text.ts#L7) · [Toast](<../apps/web/src/app/(workspace)/projects/[projectId]/log/page.tsx#L112>)

## AI correction

### 07 · P2 · Any model reply is saved as the entry

The reply check trims the text and compares its code-fence lines with the original's. Everything else passes. For the entry `Restarted the databse` the check accepted each of these replies:

- the corrected text wrapped in the `<entry>` tags that the prompt itself adds, which is stored with `&lt;entry>` and `&lt;/entry>` lines around the text
- "I'm sorry, but I can't help with that request."
- "Here is the corrected text:" followed by the text
- the shortened "Restarted."

The accepted reply replaces the entry, the result reports it as corrected with no warning, the draft is cleared, and the original text is kept nowhere. How often a model replies this way was not measured, which is why this is P2 and not P1. Strip an echoed `<entry>` wrapper. Add a divergence check, such as a length ratio or word overlap with the original, that keeps the original and sets `correctionWarning` when it fails. [Reply check](../packages/core/src/services/projectLogAi.ts#L39) · [Prompt wrapper](../packages/core/src/services/projectLogAi.ts#L26) · [Existing tests](../packages/core/src/services/projectLogAi.test.ts)

### 08 · P2 · Entries with a status line are never corrected

A correction is parsed again in strict mode, which throws whenever the status-line escape changed the source. That includes the ordinary, lossless escape of the author's own status line. For `[14:30]: restart\n\nTeh server is back.` the model call is made and billed, the strict parse of the corrected text throws "The update contains unsupported Markdown", the original with its typo is saved, and "Saved without AI correction." appears. This repeats for every entry that contains a status line. Reject only the whole-entry literal fallback and definitions the model introduced. The existing test "rejects invisible model output even with visible metadata" pins the strict rejection of a lone status line and has to change with the fix. [Strict parse](../packages/core/src/documents/logEntry.ts#L79) · [Fallback to the original](../packages/core/src/services/projectLog.ts#L517)

### 09 · P2 · Long entries are billed but can never be corrected

The correction always sends the whole entry, up to 20,000 characters, with a flat output cap of 4,096 tokens or the route's lower limit. It never looks at the entry's length or the route's context window. A corrected text is about as long as its entry, so an entry beyond the cap ends with a length stop, which the Anthropic and OpenAI-compatible adapters reject as an invalid completion. The tokens are billed, or the request times out first (30 seconds by default) while the compose box is disabled, and the original is saved with the warning. The design calls for an output limit bounded by the input budget. Estimate the reply size the way document generation does and skip the call when it cannot fit. Also compare the reply's length with the entry's, because a provider that truncates the prompt could return a partial text that would replace the entry. [Output cap](../packages/core/src/services/projectLogAi.ts#L88) · [Entry limit](../packages/core/src/documents/log.ts#L4) · [Length stop rejected](../packages/core/src/ai/openaiCompatible.ts#L158) · [Budget in document generation](../packages/core/src/services/documentGeneration.ts#L146) · [Design §8](superpowers/specs/2026-12-12-project-log-design.md#L317)

### 10 · P2 · A dropped connection during correction commits the entry and invites a duplicate

The router passes the request's abort signal into the correction. When the connection closes during the model call, the correction returns the original text, and the append goes on to commit it because nothing checks the signal before writing. The entry is saved uncorrected, the warning reaches nobody, and a correction that had already finished and been paid for is discarded. The browser shows an error and keeps the draft, so the natural retry appends the entry a second time. Either stop passing the signal so the correction completes, or check it after the correction and commit nothing once it has fired. [Signal passed in](../apps/web/src/server/api/routers/log.ts#L35) · [Abort handling](../packages/core/src/services/projectLogAi.ts#L126) · [Write after correction](../packages/core/src/services/projectLog.ts#L432) · [Draft kept on error](<../apps/web/src/app/(workspace)/projects/[projectId]/log/page.tsx#L111>)

### 11 · P3 · The correction service falls back to global fetch

`correctLogEntry` uses `deps.fetchImpl ?? fetch`. The router skill says never to call global fetch inside an LLM service. The log router passes `ctx.llmFetch`, so no current caller reaches the fallback. Make `fetchImpl` required. [Fallback](../packages/core/src/services/projectLogAi.ts#L98) · [Rule](../.claude/skills/weaver-trpc-routers/SKILL.md#L60) · [Router call](../apps/web/src/server/api/routers/log.ts#L38)

## Day pages, folders and settings

### 12 · P2 · A folder kept outside Git on the year or month path blocks every append

Take the default layout (project root, year and month folders) and a root folder named `2026` that was created with Keep out of Git. Any append on a day without a page then fails. The day-folder step checks only the Git worktree, where the folder does not exist, and asks the folder service to create it. That service refuses with CONFLICT "A folder with this (slugified) name already exists here". The compose page shows that message and every retry by every Editor fails the same way. Each retry still pays for the AI correction when that is on, because the correction runs first. The settings card shows nothing wrong: it checks the target folder only, and it already hides folders kept outside Git from the picker. Check the year and month folders for a counterpart outside Git before staging, and raise a log-specific PRECONDITION_FAILED that names the folder. [Day folders](../packages/core/src/services/projectLog.ts#L367) · [Folder guard](../packages/core/src/services/folders.ts#L607) · [Correction runs first](../packages/core/src/services/projectLog.ts#L432) · [Picker filter](<../apps/web/src/app/(workspace)/projects/[projectId]/settings/_components/LogCard.tsx#L148>)

### 13 · P2 · Settings changes can report failure after they were committed

Enable, Save and Disable build their response after the transaction, with a read that takes the shared Git lock whenever the log folder is not the project root. If another operation holds the project's exclusive lock past the lock timeout (10 seconds by default), for example a pull that merges, that read throws CONFLICT "project repository is busy". The mutation then fails although the change is committed, and the `log.settings.changed` diagnostic is skipped. The card maps every CONFLICT to "The log settings changed. Reload and try again." and keeps showing the old state. A retry with the old revision fails as stale because of the user's own change. The same timeout makes the settings query render "Log settings could not be loaded. Maintainer access is required." Read the folder list without taking the lock, as other read paths do through `openProjectRepo`, or tolerate a failed read after the commit. Distinguish a busy repository from a stale revision in the card. [Read after commit](../packages/core/src/services/projectLog.ts#L322) · [Folder check under the shared lock](../packages/core/src/services/projectLog.ts#L126) · [Busy mapping](../packages/core/src/services/projectRepo.ts#L15) · [Card messages](<../apps/web/src/app/(workspace)/projects/[projectId]/settings/_components/LogCard.tsx#L122>)

### 14 · P2 · A deleted day page leaves a row that triggers a full projection scan

When a day page is deleted, its `ProjectLogDay` row stays. On the next append the resolver finds the row, fails to find the document, and runs a projection repair that lists and reads every tracked document in the project while the append holds the exclusive Git lock. The design says a null repair result deletes the stale row. The code falls through and keeps it, and the row is replaced only after a successful write. If the log folder was deleted too, the append then fails with "The log folder is missing; an Owner must choose a new one", the row survives, and every retry by every Editor repeats the scan until an Owner picks a folder. On a large project other writers can meanwhile time out with "project repository is busy". The cost of the scan was estimated from the code and not measured. Delete the stale row when the repair returns null. [Row lookup falls through](../packages/core/src/services/projectLogDay.ts#L96) · [Repair scan](../packages/core/src/services/documents.ts#L2159) · [Missing-folder error](../packages/core/src/services/projectLog.ts#L455) · [Design §7.2](superpowers/specs/2026-12-12-project-log-design.md#L258)

### 15 · P3 · Saving unchanged settings counts as a change

Save is enabled without a draft and sends all five options, and the guarded update always increments the revision. A Save that changes nothing therefore fails an append that is in flight with "Log settings changed. Review them before submitting again." and marks another Owner's draft as stale. Skip the write when no value differs, or disable Save until the draft differs. [Save button](<../apps/web/src/app/(workspace)/projects/[projectId]/settings/_components/LogCard.tsx#L308>) · [Revision increment](../packages/core/src/services/projectLog.ts#L98) · [Append revision check](../packages/core/src/services/projectLog.ts#L356)

### 16 · P3 · A settings change can time out behind the membership lock

The settings transaction waits for the project's membership advisory lock inside a Prisma transaction that uses the default five-second limit. A pull that merges takes the same lock inside a transaction with a much longer limit. A settings change made during such a pull would fail with a server error, and the card would say "Could not update the log settings. Check your access and try again." This was not reproduced and is the least certain finding in this report. Give the transaction an explicit timeout and map the failure to a retryable message. [Lock inside the transaction](../packages/core/src/services/projectLog.ts#L105) · [Pull taking the lock](../packages/core/src/services/projectGitRemoteJobs.ts#L514) · [Card message](<../apps/web/src/app/(workspace)/projects/[projectId]/settings/_components/LogCard.tsx#L125>)

## Compose page and navigation

### 17 · P3 · The Log page's breadcrumb says Documents

On `/projects/<id>/log` the top bar reads "&lt;Project&gt; / Documents" and marks Documents as the current page, while the sidebar and the heading say Log. The change adds the route and the sidebar entry but no breadcrumb branch, so the path falls through to the Documents default. Add a branch next to the Wiki one that renders the project crumb and a Log page crumb, with a unit case. The older `/artifacts` and `/wiki/runs` routes have the same gap. [Sidebar entry](<../apps/web/src/app/(workspace)/_components/ProjectSections.tsx#L60>) · [Wiki branch](<../apps/web/src/app/(workspace)/_components/WorkspaceBreadcrumbs.tsx#L609>) · [Documents default](<../apps/web/src/app/(workspace)/_components/WorkspaceBreadcrumbs.tsx#L766>)

### 18 · P3 · The compose box loses keyboard focus after every submit

The textarea is disabled while the append runs. Browsers move focus off a control that becomes disabled, and nothing restores it when the mutation settles. After Ctrl/Cmd+Enter the user cannot type the next update, or edit a draft kept after an error, without clicking or tabbing back into the box. Keep the textarea enabled and use `readOnly` while the append is pending, or move focus back when the mutation settles. This follows from the HTML focus rules and was not run in a browser. [Disabled while pending](<../apps/web/src/app/(workspace)/projects/[projectId]/log/page.tsx#L169>)

### 19 · P3 · A paste over 20,000 characters is cut off silently

The textarea's `maxLength` truncates a longer paste without a message. The character counter is the only hint that text is missing. Accept the paste and show an over-limit error that blocks submit, or warn when a paste was shortened. [Length limit](<../apps/web/src/app/(workspace)/projects/[projectId]/log/page.tsx#L168>)

## Documentation

### 20 · P3 · Two cross-cutting skills were not updated for the new router and event

Standing rule 6 asks for skill updates in the same commit. The Log skill itself documents the router and its event. The router inventory in the tRPC skill does not list `log`, and the event list in the diagnostics skill does not list `log.settings.changed`. The inventory was already 13 routers short before this change, so it needs a full refresh from `root.ts`. [Router inventory](../.claude/skills/weaver-trpc-routers/SKILL.md#L97) · [Registered routers](../apps/web/src/server/api/root.ts#L72) · [Diagnostics skill](../.claude/skills/weaver-diagnostics/SKILL.md#L42) · [Event registration](../packages/core/src/diagnostics/events.ts#L110)

### 21 · P3 · The sidebar order in the implementation notes omits Log

The sentence that lists the sidebar sections still reads Documents, Tables, Graph, Imports, Tasks, Activity, Settings (standing rule 1). It lacked Files, Wiki and Exams before this change and now lacks Log too. [Sidebar order](IMPLEMENTATION.md#L1436) · [Sections](<../apps/web/src/app/(workspace)/_components/ProjectSections.tsx#L51>)

## Scope and verification

The review covered the diff of the range and traced the callers and shared services the change relies on: the document writer and projection repair, folder staging, the Git lock wrappers, the LLM route and adapters, the Markdown parser and the workspace navigation. Candidate findings from six independent passes were each checked against the code in a separate verification step, and a final sweep looked for gaps. None of the checked candidates was refuted. Finding 07 is confirmed as a mechanism, and its likelihood depends on model behavior.

| Check               | Result                                                                                                                                                                                                     |
| ------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Entry parser probes | Ran the real `parseLogEntry`, the Markdown parse and serialize functions and the document schema check on the inputs in findings 01 to 06 and 08. The stored results quoted there are the observed output. |
| Reply-check probe   | Ran the real `normalizeLogCorrection` on the four replies in finding 07. All four were accepted.                                                                                                           |
| Existing unit tests | The six log test files pass: 33 tests in `packages/core` and 38 in `apps/web`. They do not cover the inputs above, and one of them pins the strict rejection described in finding 08.                      |
| Not run             | `pnpm lint`, `pnpm typecheck`, the full `pnpm test`, the two log integration specs (`projectLogAppend.spec.ts`, `projectLogSettings.spec.ts`), the Playwright suite, a browser and a live model provider.  |

Probes ran with `tsx` from `packages/core` against the working tree at the reviewed commit. No database, Git repository or provider was touched. The review changed nothing in the repository apart from adding this report.
