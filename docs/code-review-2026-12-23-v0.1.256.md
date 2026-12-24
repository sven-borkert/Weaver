# Weaver code review and security audit · 0.1.256

Reviewed `main` at `dbdba4b7ae004b7e91009769cfc2451a0a67620d` on December 23, 2026. This report covers the application as a whole: web app, workers, MCP server, shared packages, database, deployment files and both CI pipelines. No code was changed. An [earlier report of December](code-review-2026-12-12-project-log.md) covered the project Log only.

**Result.** No way was found for an ordinary user to read or change the content of a project they do not belong to. Global Admins cannot do so directly either. By design they decide about the membership of everybody except themselves, and that exception can be bypassed (finding 04). The most serious problems are two ways in which saving a document deletes part of it (01 and 02). After those come inputs with which any signed-in user can stall or stop a process that everybody shares (09 to 14).

## Status on December 24, 2026

All 44 findings are fixed in 0.1.257. The line links in this report refer to the reviewed commit. The [decisions to confirm](#decisions-to-confirm) are unchanged.

Two fixes take another way than this report recommends. Both do without a worker thread:

- **Finding 10.** The slow parts of the parser were replaced or limited. Reading and saving 200,000 characters of the tested patterns now takes about a second.
- **Finding 14.** The tool list is checked in short steps with a time limit. Other requests are answered in between. Each discovery also left its tool list in the server's memory for good, which the review had missed; this is fixed too.

The work also uncovered related defects, among them further ways to lose content on save. They are fixed as well and listed in the [changelog](CHANGELOG.md).

## Highest priorities

1. **Stop saving from deleting document content (01, 02).** Pictures and diagrams in table cells, and lines such as `[Warning]: Restart!`, disappear without a warning.
2. **Convert IDs to lower case where they enter (04).** An Admin who writes their own user ID in capitals can make themselves Owner of any project.
3. **Limit the parsers that run in shared processes (09 to 14).** A CSV file of 100 KB is enough to end the web process.
4. **Update three dependencies (41).** The required dependency audit fails today, so neither pipeline can build an image.
5. **Repair the diagrams that 0.1.256 broke (23, 24).** Flowcharts with line breaks no longer appear, and small diagrams are stretched to the page width. A tested repair is described below.
6. **Protect content during Git pulls (20, 21).** A pull can undo folder settings made in Weaver, and one attribute file makes documents unreadable.
7. **Give a failed migration a way back (40).** The upgrade leaves Weaver stopped, and the documented rollback does not start it either.

The review found 44 issues: two are P1, 17 are P2 and 25 are P3. P1 denotes loss or corruption of content in normal use, content leaving the store its owner chose, or access by an ordinary user to a project they do not belong to. P2 denotes a material correctness, access-control or operational failure. P3 denotes a narrower defect.

## All findings

"Reproduced" means that the repository's code was run and showed the result. "Read" means that the defect was traced in the source only. "Plausible" means that the mechanism is confirmed and the trigger is not.

| No. | Priority | Finding                                                                 | Evidence   |
| --- | -------- | ----------------------------------------------------------------------- | ---------- |
| 01  | P1       | Pictures, diagrams and rules in table cells are deleted on save         | Reproduced |
| 02  | P1       | Lines that look like link definitions are deleted on save               | Reproduced |
| 03  | P3       | HTML entities, linked pictures and raw HTML change on save              | Reproduced |
| 04  | P2       | An ID in capitals passes checks that compare IDs in code                | Reproduced |
| 05  | P3       | A form sent too early puts the password in the address                  | Read       |
| 06  | P3       | The rate limiter can be filled and counts IPv6 addresses one by one     | Read       |
| 07  | P3       | The sign-in page says that sign-ins are audited                         | Read       |
| 08  | P3       | Reports of blocked scripts go to an unreachable address                 | Read       |
| 09  | P2       | A CSV file of 100 KB ends the web process                               | Reproduced |
| 10  | P2       | Parsing one document can hold the process for most of a minute          | Reproduced |
| 11  | P2       | A long title line holds the process for seconds                         | Reproduced |
| 12  | P2       | A PDF export can use gigabytes of memory                                | Reproduced |
| 13  | P2       | One heading line blocks the ingestion worker                            | Reproduced |
| 14  | P2       | The tool list of an external MCP server blocks the process              | Reproduced |
| 15  | P3       | Grouping by two multi-select columns multiplies the groups              | Reproduced |
| 16  | P3       | A Git pull has no total size limit                                      | Read       |
| 17  | P3       | ZIP downloads hold all files kept out of Git in memory                  | Read       |
| 18  | P3       | The total size limit for images is missing on two write paths           | Read       |
| 19  | P2       | One document can keep a project from ever becoming searchable           | Reproduced |
| 20  | P2       | A pull undoes local folder settings                                     | Reproduced |
| 21  | P2       | A pulled attribute file makes documents unreadable                      | Reproduced |
| 22  | P3       | One file name blocks every ZIP download above it                        | Reproduced |
| 23  | P2       | Flowcharts with line breaks in labels no longer appear                  | Reproduced |
| 24  | P2       | Small diagrams are stretched to the page width                          | Reproduced |
| 25  | P2       | Approval cards leave out part of what will be written                   | Read       |
| 26  | P2       | A six-character patch can flatten a wiki page within its budget         | Reproduced |
| 27  | P2       | Scheduled tasks do not tell the model that content is untrusted         | Plausible  |
| 28  | P3       | A repeated table creation can leave the table invisible                 | Reproduced |
| 29  | P3       | Revert can skip pages of a wiki run that ended early                    | Read       |
| 30  | P3       | One failing run keeps other expired task runs open                      | Read       |
| 31  | P3       | AI correction of Log entries can change their meaning                   | Reproduced |
| 32  | P3       | Audit entries of four admin tools lose project and arguments            | Reproduced |
| 33  | P3       | Folder review leaves the review exemption in place                      | Read       |
| 34  | P3       | Two documents created at the same moment can share a slug               | Read       |
| 35  | P3       | Importing several hundred folders into a folder kept out of Git fails   | Reproduced |
| 36  | P3       | The ZIP size check can read another directory than the parser           | Reproduced |
| 37  | P3       | Anonymous requests can block external feeds                             | Read       |
| 38  | P3       | ZIP imports drop single documents while two other imports run           | Read       |
| 39  | P3       | Unsaved text is lost on the Log page and in import review               | Read       |
| 40  | P2       | A failed migration during an upgrade leaves Weaver stopped              | Read       |
| 41  | P2       | Both pipelines stop at the dependency audit                             | Reproduced |
| 42  | P3       | The example deployment sets the wrong proxy variable for the MCP server | Read       |
| 43  | P3       | The documented key rotation cannot run on a Docker deployment           | Read       |
| 44  | P3       | A waiting release build can be cancelled                                | Plausible  |

## Content that disappears on save

### 01 · P1 · Pictures, diagrams and rules in table cells are deleted on save

A Markdown table cell holds one line of text, so `flattenTableCells` reduces each cell to its inline content. A block that has no children and is not a paragraph is reduced to nothing. This removes pictures, Mermaid diagrams and horizontal rules. The editor accepts all three in a cell, because the toolbar and the validation refuse only function plots there. The save reports success.

This was reproduced in three ways. In the TipTap editor, a cell with text and a picture is stored as `| before |`. On import, a cell that holds `![Login](https://example.com/login.png)` is stored empty with `warnings: []`. In a pulled document, adding an unrelated paragraph removed the picture from the table. The picture then exists only in Git history, and for a document kept out of Git it is gone.

Write pictures in cells as inline Markdown and read them back. Refuse diagrams and rules in cells on the server, in the toolbar, and on paste and drop. Test a round trip of every block type inside a cell. [Cell flattening](../packages/core/src/editor/markdownEscapes.ts#L174) · [Validation](../packages/core/src/editor/markdown.ts#L86) · [Plot guard](<../apps/web/src/app/(workspace)/projects/[projectId]/documents/_components/document-toolbar-groups.ts#L533>) · [Insert picture](<../apps/web/src/app/(workspace)/projects/[projectId]/documents/_components/EditorToolbar.tsx#L386>)

### 02 · P1 · Lines that look like link definitions are deleted on save

Markdown reads `[label]: target` as a link definition, which has no visible output. `parseDocumentBody` drops these lines, and the saved file no longer contains them. `[Warning]: Restart!`, `[10:00]: Deployed` and a list of sources that nothing links to (`[1]: https://…`) disappear. `- [x]: done` becomes an empty bullet. A footnote `[^1]: note` is removed, and its mark in the text becomes a link to `note`.

An import reports no warning. In a pulled document, any later edit removes the lines. Both were reproduced. The source view and MCP writes use the same parser. Text typed in the formatted view is escaped and safe. The project Log had this defect and received `parseBodyKeepingStatusLines`, which keeps such lines as text. No other caller uses it.

Use the protective parser for every document body. Test import, source view, MCP writes and an edit after a pull with the lines above. [Body parser](../packages/core/src/editor/markdown.ts#L317) · [Protective parser](../packages/core/src/editor/markdown.ts#L341)

### 03 · P3 · HTML entities, linked pictures and raw HTML change on save

`&copy; 2026` is saved as `&amp;copy; 2026` and then shows the code instead of the sign. A picture inside a link, such as a badge in a README, keeps the picture and loses the link. `<details>` blocks and comments become visible text. This happens on import, and on the first edit after a pull. Decode entities when parsing, keep the link around a picture, and list what was changed in the import warnings. [Body parser](../packages/core/src/editor/markdown.ts#L317)

## Identity and access

### 04 · P2 · An ID in capitals passes checks that compare IDs in code

`z.uuid()` accepts capital letters and leaves them unchanged. PostgreSQL ignores case when it compares UUIDs, JavaScript does not. A check written as `input.userId === actor.userId` can therefore be passed while the query after it still finds the row. Three effects were reproduced:

- An Admin calls `user.setMembership` with their own ID in capitals and becomes Owner of a project they did not belong to. They can then read its documents. The comment above the function calls this boundary "absolute".
- A second Owner removes the owner of a personal workspace from it.
- A Maintainer who calls `document.rebuildIndex` with the project ID in capitals empties the project's document list. A normal rebuild restores it. `table.rebuildIndex` is written the same way.

The first effect breaks a rule rather than opening content that was out of reach: an Admin may already make any other account Owner, including one they created. Both ways leave an event in diagnostics. Advisory locks hash the text of the ID, so a request with capitals also takes a different lock. Use one shared schema, `z.uuid().toLowerCase()`, for every ID that enters, and forbid plain `z.uuid()` in input schemas with a lint rule. Test each self-check with an ID in capitals. [Self-check](../packages/core/src/services/users.ts#L635) · [Workspace owner](../packages/core/src/services/projectMembers.ts#L267) · [Document rebuild](../packages/core/src/services/documents.ts#L2355) · [Table rebuild](../packages/core/src/services/tables.ts#L2210) · [Membership lock](../packages/core/src/services/projectMembers.ts#L304) · [Credential lock](../packages/auth/src/userCredentialLock.ts#L40) · [Input schemas](../packages/core/src/services/userSchemas.ts#L26)

### 05 · P3 · A form sent too early puts the password in the address

The sign-in and change-password forms have no `method`, so the browser's default `GET` applies. If a person submits before React controls the form, the browser sends it itself. The password then stands in the address, in the browser history and in the proxy log. Add `method="post"` to both forms. [Sign-in](<../apps/web/src/app/(auth)/login/LoginForm.tsx#L95>) · [Change password](<../apps/web/src/app/(workspace)/account/password/_components/ChangePasswordCard.tsx#L126>)

### 06 · P3 · The rate limiter can be filled and counts IPv6 addresses one by one

The shared limiter holds at most 10,000 keys. When all of them are in use, it refuses every new key and copies the whole map for each attempt. Limits that apply before sign-in use the client address as key, and one IPv6 connection usually has a whole /64 network of addresses. A single client can avoid its own limit and lock out new clients at the same time. Count IPv6 addresses by their /64 network, and drop the least recently used key instead of refusing. [Limiter](../packages/core/src/security/rateLimit.ts#L25) · [Web address](../apps/web/src/server/clientAddress.ts#L3) · [MCP address](../packages/mcp/src/http.ts#L366)

### 07 · P3 · The sign-in page says that sign-ins are audited

A successful sign-in updates only the time of the last login. A failed password sign-in writes an event that names neither the account nor the source address. A failed single sign-on writes none. Address and browser stand only in the session row, which is deleted at sign-out. After a stolen password, nothing shows when and from where it was used. Record both outcomes with user, method and address, or remove the sentence. [Sentence](<../apps/web/src/app/(auth)/login/LoginForm.tsx#L220>) · [Event](../apps/web/src/app/api/auth/[...all]/route.ts#L19)

### 08 · P3 · Reports of blocked scripts go to an unreachable address

The `Reporting-Endpoints` header is built from `request.url`. Next.js builds that address from `HOSTNAME`, which the web image sets to `0.0.0.0`. Browsers that support `report-to` use this address and ignore the correct `report-uri` next to it, so violations of the content security policy stay unseen. Build the address from the configured public URL. This follows from the Next.js 16.4.6 source and was not observed on a deployment. [Header](../apps/web/src/proxy.ts#L23) · [Hostname](../docker/web.Dockerfile#L56)

## Inputs that stall or stop a shared process

The code below runs on the main thread of a Node process. While it runs, that process answers nobody else. The times are from a development Mac with Node 24.7.

### 09 · P2 · A CSV file of 100 KB ends the web process

`parseCsv` fills every row up to the width of the widest one before any limit is checked. `importCsvTable` parses the file before it checks the caller's project role. One very wide row followed by many short ones multiplies the size: 20 KB takes 638 MB of memory, and 100 KB with 50,000 columns and 25,000 rows ends Node with an out-of-memory error. Any signed-in user can send such a file for any project ID. Check the role first, and stop reading as soon as the column, row or cell limit is passed. [Padding](../packages/core/src/tables/csv.ts#L115) · [Import](../packages/core/src/services/tableImport.ts#L43) · [Procedure](../apps/web/src/server/api/routers/table.ts#L46)

### 10 · P2 · Parsing one document can hold the process for most of a minute

`parseDocumentBody` accepts up to 200,000 characters, and for simple patterns its time grows with the square of the length. 50,000 characters of one-letter paragraphs take 15.7 seconds, and 100,000 characters of `_a ` take 45.6 seconds. Ordinary prose of 200,000 characters takes 1.8 seconds. Part of the cost is Weaver's own list tokenizer, which splits the whole remaining text at every block. The rest is emphasis handling in the Markdown library. Saving, importing and opening a document all run this parser. Split the lines once in the tokenizer, and parse in a worker thread with a time limit. [List tokenizer](../packages/core/src/editor/orderedList.ts#L196) · [Reading](../packages/core/src/services/documents.ts#L803) · [Projection](../packages/core/src/services/documents.ts#L1139)

### 11 · P2 · A long title line holds the process for seconds

The pattern that reads a title heading retries every split of a long run of spaces. 50,000 characters take 1.8 seconds, 100,000 take 7.1 seconds and 200,000 take 28 seconds. It runs for every imported file, and for pulled files of up to 2 MB. Remove trailing spaces and hashes with plain string functions, and limit the length of the line before matching. [Pattern](../packages/core/src/documents/frontmatter.ts#L256) · [Import](../packages/core/src/documents/importMarkdown.ts#L49)

### 12 · P2 · A PDF export can use gigabytes of memory

The export limits a document to 64 MiB of different pictures, but it writes a picture into the page once per use. A 1 MiB picture used 380 times gives a page of 531 MB and a peak of 1.24 GB. A 5 MiB picture used 300 times fails after 2.2 GB. Up to five users can export at the same moment. Count the bytes of every use against the limit before the page is built. [Embedding](../apps/web/src/server/documents/pdf/html.ts#L74) · [Limit](../apps/web/src/server/documents/pdf/export.ts#L50) · [Admission](../apps/web/src/server/documents/pdf/limiter.ts#L17)

### 13 · P2 · One heading line blocks the ingestion worker

`headingsOf` uses a pattern with three neighbouring groups that all match spaces, so its time grows with the cube of their number. 1,000 spaces take 0.17 seconds, 4,000 take 10.6 seconds, and 8,000 take more than a minute. The text comes from uploads and external feeds. The worker cannot renew its claim while it is blocked, so the job is delivered again. Trim the line first, then match a simple pattern. Two more patterns in the same file, in lines 37 and 134, take quadratic time. [Pattern](../packages/core/src/ingestion/links.ts#L56) · [Caller](../packages/ingestion/src/linkStage.ts#L38)

### 14 · P2 · The tool list of an external MCP server blocks the process

Weaver compiles every tool schema that an external server returns, all in one go. 40 tools with 1.25 MB take 6.7 seconds. Any signed-in user can add a connection to a server they control and call `externalMcp.discover`, which has no rate limit. Running a tool loads and compiles the list again. Lower the total size, compile a schema only when its tool is called, and move the work to a worker thread. [Definitions](../packages/external-mcp/src/schemas.ts#L293) · [Compile](../packages/external-mcp/src/schemas.ts#L203) · [Discover](../apps/web/src/server/api/routers/externalMcp.ts#L62) · [Execution](../packages/core/src/services/externalMcp/execution.ts#L193)

### 15 · P3 · Grouping by two multi-select columns multiplies the groups

Each combination of options becomes its own group. 400 rows with 200 options in both columns give 40,000 groups, 4.8 seconds and 752 MB before the result is cut. Stop with an error once a limit of groups is reached. [Grouping](../packages/core/src/tables/aggregate.ts#L366) · [Tool](../packages/assistant-tools/src/tools/aggregate.ts#L192)

### 16 · P3 · A Git pull has no total size limit

A pull is limited by 60 seconds of fetching and 2 MB per file, but not by its total size or number of files. The text of all documents and tables is then read into memory. Every user can own a project and connect a remote. Limit the fetched size and the number of entries, and read files in batches. [Fetch](../packages/git-store/src/remote.ts#L533) · [Reading](../packages/core/src/services/projectGitRemoteMerge.ts#L366) · [File limit](../packages/git-store/src/gitStore.ts#L111)

### 17 · P3 · ZIP downloads hold all files kept out of Git in memory

Files from Git are streamed. Files kept out of Git are loaded from the database at once after the size check, and nothing limits how many downloads run in parallel. Load them one at a time, and limit parallel downloads per user. [Download](../packages/core/src/services/documentDownload.ts#L61) · [Loading](../packages/core/src/services/untrackedDocuments.ts#L1258)

### 18 · P3 · The total size limit for images is missing on two write paths

The archive import limits the images of one document to 64 MiB in total. The import of a single file and the writes of MCP and the assistant pass no total, and the default is unlimited. Make the limit the default. [Default](../packages/core/src/services/documentImageImports.ts#L283) · [Single file](../packages/core/src/services/documentImport.ts#L145) · [MCP and assistant](../packages/core/src/services/contentOperations.ts#L1891)

## Knowledge index

### 19 · P2 · One document can keep a project from ever becoming searchable

PostgreSQL refuses text that contains a NUL character. `document.create`, `document.update`, the MCP tool `create_document`, and the names and cells of tables accept it. The keyword step then fails on every attempt. Only a `RangeError` is recorded as final, so the build of the index never ends. After three reconciliation passes it still showed one of two documents as ready and none as failed. The project gets no semantic search and no graph, and nothing names the document at fault. A long heading that is cut at 200 characters in the middle of an emoji has the same effect.

Refuse NUL when content is saved, cut headings by whole characters, and record data errors as final so that the build can end without the document. Test the whole build with one such document among good ones. [Failing write](../packages/core/src/services/keywordIndex.ts#L187) · [Final errors](../packages/core/src/services/keywordIndex.ts#L246) · [Heading cut](../packages/core/src/knowledge/chunking.ts#L349) · [Anchor cut](../packages/core/src/knowledge/sectionAnchors.ts#L24)

## Git remotes

### 20 · P2 · A pull undoes local folder settings

When both sides have new commits, the merge starts from the remote files and puts the local documents and tables back. It does not put back a `.folder.json` that only the local side changed. In the reproduced case the remote had added one unrelated text file. After the pull, the reviewers set on a folder in Weaver were gone. Folder names, icons and review defaults are stored in the same file. The old settings remain only in Git history. Also restore every path that changed locally and is unchanged on the remote. Test a pull with a local folder change and an unrelated remote commit. [Restored paths](../packages/core/src/services/projectGitRemoteMerge.ts#L1092) · [Kept documents](../packages/core/src/services/projectGitRemoteMerge.ts#L493)

### 21 · P2 · A pulled attribute file makes documents unreadable

Weaver switches off the Git attributes that change files on checkout, except `working-tree-encoding`. After a pull of a `.gitattributes` file with `*.md working-tree-encoding=UTF-16LE`, the next save of a document either failed or committed unreadable characters. In one case it did both. The document can then be neither opened nor edited, and has to be recovered from Git history. The trigger needs push access to the remote. Add `!working-tree-encoding` to the override, which restored normal behaviour in a test repository. [Override](../packages/git-store/src/gitStore.ts#L704)

### 22 · P3 · One file name blocks every ZIP download above it

A file named `notes: monday.md` is valid in Git and can be pulled. The archive writer refuses the colon with an exception, so the download of every folder above the file ends in an internal error. Replace the character in the archive, or skip the file and name it in the result. [Path check](../packages/core/src/documents/archiveZip.ts#L6) · [Selection](../packages/core/src/documents/archive.ts#L58)

## Diagrams

Both findings came with 0.1.256, which shows a diagram as an image instead of inline SVG. That isolates it from the page and should stay. The existing tests replace Mermaid with a mock, so they cannot see either defect.

### 23 · P2 · Flowcharts with line breaks in labels no longer appear

Mermaid writes HTML such as `<br>` and `&nbsp;` into the labels of a flowchart. An SVG image must be valid XML, so the browser rejects it. A flowchart with `<br/>` or `&nbsp;` in a label now shows "Diagram could not be rendered", and a PDF contains its source text. Sequence diagrams are not affected. Parse the SVG as HTML and write it with `XMLSerializer` before it becomes an image. With this change both cases appeared in Chromium. Add a browser test with the real Mermaid bundle. [Page](<../apps/web/src/app/(workspace)/projects/[projectId]/documents/_components/MermaidRenderer.tsx#L61>) · [PDF](../apps/web/src/server/documents/pdf/html.ts#L123)

### 24 · P2 · Small diagrams are stretched to the page width

Mermaid sets the width of the SVG to `100%`. As an image it then has no size of its own, and the browser fills the available width. A flowchart of 168 × 152 pixels was drawn at 900 × 814, and an entity diagram of 116 × 285 at 900 × 2,211, which covers several pages of a PDF. Set `width` and `height` from the `viewBox` in the same step as the repair for finding 23. Both were tested together, and the diagrams kept their size. [Page](<../apps/web/src/app/(workspace)/projects/[projectId]/documents/_components/MermaidRenderer.tsx#L116>) · [PDF](../apps/web/src/server/documents/pdf/html.ts#L123) · [PDF style](../apps/web/src/server/documents/pdf/styles.ts#L37)

## Assistant, wiki, tasks and Log

### 25 · P2 · Approval cards leave out part of what will be written

The card is the only check before a change by the assistant is committed. It does not show everything:

- **Tables.** A new or removed row appears as "Added Row" or "Removed Row" with seven characters of its ID, without its cells. Changed text is cut to its first line and 120 characters. Each section ends after 50 entries and gives only the number of the others.
- **Documents.** The card holds the first 2,000 lines of the comparison, including unchanged ones, and then a note that it was shortened. A change near the end of a long page can be missing.
- **Title and folder.** A new document or table shows neither. `document.edit` does not show a changed title. Only the summary mentions them, and the model writes the summary.

A model that was misled by text it read can get a change approved that the user could not see. Show the cells of added and removed rows, skip unchanged stretches of a document, and take title and folder from the operation itself. If something stays hidden, say what is missing next to the Accept button. [Document preview](../packages/core/src/services/assistantProposals.ts#L195) · [New document](../packages/core/src/services/assistantProposals.ts#L413) · [Table rows](../apps/web/src/lib/tables/presentation.ts#L223) · [Text cut](../apps/web/src/lib/tables/presentation.ts#L67) · [Card](../apps/web/src/components/assistant/ProposalCard.tsx#L293)

### 26 · P2 · A six-character patch can flatten a wiki page within its budget

The wiki agent may change only a limited amount of text. The budget counts the characters of the patch. A patch that puts `<!--` and an empty line at the top counts as six characters added and none replaced. When the page is stored, everything after it becomes escaped plain text, and headings, lists and links are gone. `<pre>` does the same. The agent reads sources that nobody has checked, and such a source can suggest the patch. Revert can restore the page once someone notices. Compare the stored page before the patch with the page as it would be stored after it. [Budget](../packages/core/src/wiki/budget.ts#L20) · [Use](../packages/core/src/services/wikiOperations.ts#L381)

### 27 · P2 · Scheduled tasks do not tell the model that content is untrusted (plausible)

The other prompts in Weaver state that content is data and that instructions inside it must be ignored. The prompt for scheduled tasks says so only for input from external MCP servers. A task can read several projects of its owner and writes its result into one of them. An Editor of one project can place instructions in a document and try to make the next run copy text from another project into the result. The model has no tools in this run, so the effect is limited to the output document. Add the rule to the prompt, and mark each source and the current output as quoted data. This was not tried with a live model. [Task prompt](../packages/ai/src/taskPrompt.ts#L1) · [Current document](../packages/ai/src/taskPrompt.ts#L49) · [Assistant rule](../packages/ai/src/prompt.ts#L79)

### 28 · P3 · A repeated table creation can leave the table invisible

When the process stops right after the Git commit, a retry with the same key recovers the earlier result. For a document it also restores the missing database row. For a table it reports success without the row, so the table is missing from every list until the index is rebuilt. Call `repairTableProjectionInRepo` in the table branch. [Recovery](../packages/core/src/services/contentOperations.ts#L968) · [Repair function](../packages/core/src/services/tables.ts#L870)

### 29 · P3 · Revert can skip pages of a wiki run that ended early

A page is entered as `reserved` before it is written and as `committed` afterwards. When the worker is lost in between and the run has used all its attempts, the run is closed and the entry stays `reserved`. Revert reads only `committed` entries and leaves that page unchanged without a message. Settle open entries when a run ends. [Run end](../packages/core/src/services/wikiTick.ts#L182) · [Revert](../packages/core/src/services/wikiRevert.ts#L446)

### 30 · P3 · One failing run keeps other expired task runs open

Expired runs are checked one after the other, without error handling for each run. If one throws, for example because its output file cannot be parsed, the rest wait for the next minute, which stops at the same place. Some branches also return without ending the run, so it stays `running` for good. Handle each run separately, and end it in every branch. [Loop](../packages/core/src/services/scheduledTasks.ts#L1090) · [Early return](../packages/core/src/services/scheduledTasks.ts#L1162)

### 31 · P3 · AI correction of Log entries can change their meaning

The filter that accepts a corrected line compares it loosely with the original. It accepted an added and a removed "not", "failed" in place of "succeeded", and another host in a link. It rejects changed numbers. Reject changes to negations and links, and accept only small differences in spelling. [Filter](../packages/core/src/services/projectLogAi.ts#L87)

### 32 · P3 · Audit entries of four admin tools lose project and arguments

`list_ai_usage`, `list_queue_jobs`, `list_mcp_audit_events` and `list_assistant_runs` turn `since` into a date during validation. The audit step then validates the converted input again, which fails, and records neither project nor argument names. Take both from the first validation. [Second validation](../packages/mcp/src/tools.ts#L208) · [Date schema](../packages/assistant-tools/src/tools/admin/paging.ts#L17)

## Documents, folders and imports

### 33 · P3 · Folder review leaves the review exemption in place

Pages written by the wiki agent are exempt from review. The documented rule is that a person who sets reviewers or marks a page as reviewed ends the exemption. The action for a single page does that. The folder actions write the review data and keep `reviewExempt`, so a page is exempt and under review at once. Use the same helper in both. [Set reviewers](../packages/core/src/services/folderReview.ts#L252) · [Mark reviewed](../packages/core/src/services/folderReview.ts#L639) · [Single page](../packages/core/src/services/documentReview.ts#L145)

### 34 · P3 · Two documents created at the same moment can share a slug

Documents in Git and documents kept out of Git check each other's slugs, but each kind holds a different lock. Two creations at the same moment can both succeed. They then share links and the image folder. The check for an empty folder before it is deleted has the same gap. Take both locks in a fixed order. [In Git](../packages/core/src/services/documents.ts#L1258) · [Kept out of Git](../packages/core/src/services/untrackedDocuments.ts#L292) · [Folder deletion](../packages/core/src/services/folders.ts#L1030)

### 35 · P3 · Importing several hundred folders into a folder kept out of Git fails

For each new folder the import reads the project's Git folders again, inside a transaction of at most 5 seconds. 300 folders took 4.3 seconds. 450 folders ended in an internal error and none was created, although 1,000 are allowed. Read the list once and pass it on. [Import](../packages/core/src/services/untrackedDocuments.ts#L1482) · [Repeated read](../packages/core/src/services/untrackedDocuments.ts#L1410)

### 36 · P3 · The ZIP size check can read another directory than the parser

The check against archive bombs uses the last directory record that ends exactly at the end of the file. JSZip can use another one. A file of 41 KB passed the check and was then unpacked to 40 MB. The parser runs in its own process with limits on time and memory, which contains the damage. Refuse files with more than one directory record or with data behind it. [Check](../packages/artifact-readers/src/archive.ts#L57)

### 37 · P3 · Anonymous requests can block external feeds

The feed endpoint counts a request before it checks the key. Without `WEAVER_AUTH_TRUST_PROXY`, all callers share one counter of 120 requests per minute, and anyone who can reach the endpoint can use it up. Check the key first, then count by key, and keep a separate counter for failed attempts. [Counter](../apps/web/src/app/api/ingestion/external/route.ts#L37)

### 38 · P3 · ZIP imports drop single documents while two other imports run

The server handles two archive requests at a time and answers further ones with 503 and `Retry-After`. The browser repeats a request only after 429, so it lists the document as failed and goes on. The request was already charged to the user's allowance. Repeat after 503 as well, and charge a request only once it is admitted. [Server](../apps/web/src/app/api/projects/[projectId]/documents/import/route.ts#L75) · [Browser](../apps/web/src/lib/documents/zip-import-upload.ts#L29)

### 39 · P3 · Unsaved text is lost on the Log page and in import review

Both forms lack the warning that the document, table and exam editors show when a person leaves with unsaved changes. Use `useUnsavedChangesGuard` there too. [Log](<../apps/web/src/app/(workspace)/projects/[projectId]/log/page.tsx#L94>) · [Import review](<../apps/web/src/app/(workspace)/projects/[projectId]/imports/_components/ReviewScreen.tsx#L197>)

## Operations and dependencies

### 40 · P2 · A failed migration during an upgrade leaves Weaver stopped

The upgrade stops the application containers and then runs the migration. If the migration fails, the script ends at once. The containers stay stopped, and the promised line with the last healthy image tag is not printed. The documented rollback pins the older image and reloads, which runs `prisma migrate deploy` again. Prisma refuses to continue while a failed migration is recorded (error P3009), so the older version does not start either. The setup guide covers this for one past migration only.

Print the recovery steps when the migration fails, document `prisma migrate resolve --rolled-back`, and rehearse the procedure once. The scripts were read. The behaviour of Prisma is taken from its documentation. [Stop and migrate](../deploy/weaver-compose-up#L20) · [Reload](../deploy/weaver-upgrade#L89) · [Rollback](../deploy/README.md#rollback)

### 41 · P2 · Both pipelines stop at the dependency audit

`pnpm audit --prod` has been a required step since 0.1.256, and it fails today for three packages. Until they are updated, no image can be built, not even for an urgent repair.

| Package     | Installed           | Fixed in | Advisory                       | Reachable in Weaver                                                                                                    |
| ----------- | ------------------- | -------- | ------------------------------ | ---------------------------------------------------------------------------------------------------------------------- |
| mammoth     | 1.12.2              | 1.12.3   | GHSA-fp33-4hh4-xjj5 (high)     | Yes. A prepared Word file keeps the parser process busy until its limit of 60 seconds ends it. The worker is not hurt. |
| es-toolkit  | 1.51.0, via mermaid | 1.53.1   | GHSA-mc5p-3gj7-h877 (high)     | No. Mermaid does not call the affected `template` function.                                                            |
| cron-parser | 5.10.0              | 5.10.1   | GHSA-r9w7-75q6-r884 (moderate) | No. Weaver builds its schedules from checked numbers.                                                                  |

es-toolkit and cron-parser need only a new lockfile, since the declared ranges allow the fixed versions. mammoth is pinned in `packages/ingestion/package.json`. Also pass `includeEmbeddedStyleMap: false` to mammoth, so that an uploaded file cannot bring its own style map. Keep the audit, but add a list of reviewed exceptions with an end date. An advisory that does not apply should not be able to stop a security release. `postcss-selector-parser` is reported as well, for development only. [GitHub step](../.github/workflows/build-images.yml#L34) · [GitLab step](../.gitlab-ci.yml#L43) · [Word parser](../packages/ingestion/src/native/docx.ts#L13)

### 42 · P3 · The example deployment sets the wrong proxy variable for the MCP server

The example sets `WEAVER_AUTH_TRUST_PROXY` for the MCP server, which reads `WEAVER_MCP_TRUST_PROXY`. Behind a proxy, all MCP clients then count as one address and share its rate limit. The main Compose file is correct. [Example](../deploy/examples/docker-compose.yml#L144) · [Variable read](../apps/mcp-server/src/index.ts#L95)

### 43 · P3 · The documented key rotation cannot run on a Docker deployment

The setup guide says to run `pnpm secrets:rotate`. The command requires the `.env` file and the `./data` folder of a development checkout. No other way is documented, so keys on a server cannot be rotated by the book. Document a command for the `tools` image and test it. [Guide](setup.md#rotate-encryption-keys) · [Command](../package.json#L29)

### 44 · P3 · A waiting release build can be cancelled (plausible)

All pushes to `main` and all tags share one concurrency group in the GitHub workflow. GitHub keeps one waiting run for each group and cancels an older one. If a commit reaches `main` while the build of a tag is waiting, the tag is not built. Give tags their own group. This follows from GitHub's documentation and was not observed. [Group](../.github/workflows/build-images.yml#L43)

## Decisions to confirm

These points work as written. Whether they are wanted is a decision for the maintainers.

- **Admins with a second account.** An Admin can create an account and make it Owner of any project, without the defect in finding 04. Only an event in diagnostics records it. If Admins must not reach project content alone, such a change needs the approval of a second person.
- **Exam attempts.** A trainee can delete their own attempt in any status. The next attempt starts with a fresh timer and can take the same number. Only a diagnostic event remains.
- **Trainer role.** A Maintainer can make themselves trainer, and can then read and grade every attempt.
- **Automatic approval.** With several projects in scope, the assistant can write text it read in one project into the pinned one without asking. Only the target project is checked.
- **Member search.** Adding a member by e-mail address tells an Owner or Maintainer whether an account exists.
- **Member list.** Every member, Viewers included, sees which members are global Admins.
- **Document list.** `document.list` returns all documents of a project in one answer when `pageSize` is 0.

## Checked and found sound

- **Project boundary.** All 279 tRPC procedures were called with real IDs. Without a session, all are refused except the health check. For a user outside the project, and for an Admin outside it, no answer contained project content. Two groups were left out for signed-in callers: changing the own password, and administration changes as an Admin. Admins see project names in the administration pages, which is intended. An ID from another project together with the caller's own project was refused in each of the combinations tried. Successful writes by a Viewer touched only their own account.
- **Sessions and keys.** A ban or a forced password change takes effect on every page and route that uses the browser session. API keys are checked against their current policy on each request. Consent and login redirects accept only safe targets. Stored credentials are encrypted and bound to their record.
- **Requests from the browser.** Changes need the exact origin and a JSON body, and request size and batch size are limited. The content security policy blocks foreign scripts and pictures.
- **Outgoing connections.** Requests to user-supplied addresses are resolved once, pinned to that address and do not follow redirects.
- **Git.** Refs, paths and remote addresses are checked, symbolic links are refused, and host keys are pinned. Pushes never overwrite the remote. References move only when they still have the expected value.
- **Assistant and MCP.** The user's rights are checked again at every step. Proposals belong to their author and are bound to the revision they were made for. A tool that is not allowed looks the same as one that does not exist. A changed definition of an external tool disables it.
- **Knowledge and tables.** Search and graph queries are bound to the caller's projects and pass values as parameters. Table filters never become SQL or patterns.
- **Files.** Parsers run in child processes without credentials and with hard limits. Stored files are checked against their digest.
- **Editor output.** Formulas, diagrams and links cannot run scripts. Function plots use their own parser instead of `eval`.
- **Database.** The migrated test database matches `schema.prisma`, apart from search columns and indexes that Prisma cannot describe.
- **Secrets.** A search for common key and token formats in the files and the whole Git history found only the keys of self-signed test certificates.

## Scope and verification

The review read the source by area: authentication and access, tRPC and HTTP routes, documents and folders, tables, Git, knowledge, assistant, MCP in both directions, wiki, tasks, exams, Log, ingestion and files, diagnostics, web interface, deployment and CI. Every finding was checked against the source at the reviewed commit. Line links refer to that commit.

- **Passed.** `pnpm check`, `pnpm format:check` and `pnpm test` in all 14 packages, with Node 24.7. CI uses Node 22.
- **Failed.** `pnpm audit --prod`, see finding 41.
- **Reproduced against PostgreSQL and Git.** Temporary integration specs in the `weaver_test` database for findings 01, 02, 04, 19 to 22, 28 and 35, and for the access check. They were removed afterwards.
- **Reproduced in Chromium.** Findings 23 and 24, with the real Mermaid bundle and the code of the PDF export.
- **Reproduced in isolation.** The other findings marked "Reproduced", by calling the function with prepared input.
- **Not run.** The existing integration and end-to-end suites, a deployment or upgrade, a restore from backup, and any live model.
- **Read only in part.** The screens for exams, tasks, diagnostics and the graph, the readers for Word and OneNote files, the change feed of the wiki agent, migrations before October 2026, and the administration of LLM connections. Graph lookups by entity ID were read but not called successfully in the access check.
