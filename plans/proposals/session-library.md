# Session Library: browse and filter saved Pi conversations

**Implemented proposal.** The `/sessions` page now sits alongside the projects start page and the live workspace. Answer “which sessions mention this text?” with a newest-first filter, not a relevance-ranked search engine. Deliver the reader first and body search second. Neither needs a running Pi session, a new dependency, or a database.

## 1. Folder browser and read-only chat

Add a native **Session library** link to `src/features/workspace/ProjectHome.tsx`. Dispatch `/sessions` in `src/App.tsx` before mounting project discovery, `useWorkspaceSessions` or `useConversationRuntime`. Keep the existing project URLs untouched. The library owns its selection and filters in page state; there are no per-session or per-message URLs in v1.

- **Browse:** show recorded folders with a path filter and session counts. Show sessions newest first across all folders or in the selected folder, filterable by title. Distinguish equal folder names by path; include unnamed and subagent sessions. Selecting a session opens its chat in a separate panel. On narrow screens, step back from chat to results without losing the filter.
- **Discover:** `server/features/session-library/` enumerates regular JSONL files under the configured root from `server/pi-session-directory.ts` (root and immediate workspace buckets only). Group by the session header's `cwd`, not the encoded directory name or the Livecraft project registry. Missing or unregistered projects still list. Reuse `server/pi-session-store.ts` title, activity and child-marker rules, not its capped recent-session list. Read metadata in bounded batches; don't parse every transcript to display the catalog.
- **Read:** resolve a server-issued key through that catalog; never accept a client file path or follow a header's `cwd` or `parentSession` to read other files. Verify root containment and opened-file identity; reject symlinks and non-regular files. Read the selected revision without writing. In Pi 1.6.1 the ordinary loader can append a missing newline or migrate a file, so don't open it through `SessionManager.open`, resume it, or switch the live session. Use the [persisted JSONL format](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/session-format.md): select the last valid saved entry as leaf and pass entries to `server/session-snapshot.ts:sessionHistoryFromEntries`. This follows the saved parent chain and retains pre-compaction history. Handle a partially written final line without repairing it; report unsupported versions, unreadable or oversized files explicitly.
- **Render:** in `src/features/session-library/`, reuse `Conversation.tsx` and its normal history window, Markdown, image route, tool disclosures, compaction cards and copy actions. Add an explicit read-only presentation mode: omit the composer, retry/fork/delete/steering controls, OS file launch and callbacks that open a live subagent or request live settings/captures. Hiding the composer alone is insufficient. Opening a result uses ordinary chat scrolling, not a jump to the matching entry.

**Acceptance:** fixture folders include duplicate names, missing working directories and more than 30 sessions. Opening a branched transcript shows the saved branch, not an abandoned reply. The bytes of every source file remain unchanged, including files without a final newline. Test path containment, partial/unsupported files, stale selections and image references. A browser test should open the page with the manager unavailable, exercise folder/title filtering and transcript disclosures, and verify that no live controls, Pi calls or project discovery are triggered.

## 2. Literal conversation search, on demand

Offer **Search conversations** for all folders or the selected folder. Match the entire input as a case-insensitive literal substring within a title or a single visible user/assistant message. Punctuation and spaces are literal. Return one row per matching session, newest first, with a short plain-text excerpt for a body match. Tool arguments/results, reasoning, system prompts, images, hidden extension entries and abandoned branches are not searchable. No regex, role filter, phrase grammar or ranking.

The first body search lazily builds a **shared, bounded in-memory text cache** for the requested scope on a backend worker. Use the same saved-branch projection as the reader; retain searchable strings, not raw JSONL, tool payloads or full message objects. Keep metadata browsing usable during a cold request. Concurrent tabs share per-file work; repeated searches over a warm, unchanged scope need no session-file reads or stats. The cache disappears on backend restart. Do not persist or log transcripts, excerpts or queries.

On library open or manual **Refresh**, reconcile file identity, size and mtime. Drop confirmed deletions and invalidate changed files. The next body search reparses new or changed files **in full**, replacing their cached text rather than patching the old branch. No per-keystroke scans, watcher, append checkpoints or background polling. Bound response pages and retained text; if a limit or unreadable file prevents complete coverage, say how many sessions were searched out of the requested scope. A partial result is not “no matches”; users can narrow to one folder.

**Acceptance:** test literal identifiers and phrases, title-only matches, snippets, duplicate hits in one session and excluded content. After a refresh, an append, rewrite, branch change or deletion must not leave stale results. Assert shared work across tabs and zero transcript I/O on a warm query. Before shipping, measure cold first-search time on physical storage, peak worker memory (including a large single file), and latency of an unrelated live-chat request during search. Use those results to set and test the cache budget; do not silently cut off history to meet it.

## Three backend operations

Route in `server/backend.ts`; keep DTOs in `shared/session-library.ts` and browser requests in `src/api.ts`.

| Operation | Contract |
|---|---|
| `GET /api/session-library` | On open or Refresh, return folder/session metadata and coverage; share concurrent scans. Folder and title filtering use the returned metadata locally. |
| `POST /api/session-library/search` | Accept literal text, optional folder key and page. Return bounded session summaries, optional snippets and coverage. Text stays out of URLs. |
| `GET /api/session-library/sessions/:key` | Read the selected saved transcript, or report changed, missing, unsupported or over limit. Reuse `server/session-images.ts` for archive image references and bounded retention. |

Apply the existing request guard, no-store responses, input limits and content-free operation metrics. When implementing, record triggers and budgets in `docs/DATA-FLOW.md`. Run focused feature tests, the existing snapshot/image/scroll regressions and browser checks for the read-only panel. No manager changes or source-session writes.

## Evidence and fallback

The [synthetic probe](../investigations/session-archive-probe.mjs) compared an unranked in-memory scan with ranked SQLite FTS5 snippets on Node 24.22.1, and now also exercises the shipped worker. At **3,072 sessions / 253,680 searchable messages**, the original memory scan built in **608 ms** on tmpfs and had an 8.41 ms warm p95 for a rare term. The worker covered all 3,072 fixture sessions and completed its second literal search in milliseconds. These are synthetic, warm-filesystem figures, not a replacement for the production cache/memory check.

[Pi Session Manager](https://github.com/Dwsy/pi-session-manager) is the browse/preview reference; [pi-session-peek](https://github.com/Jeffropz/pi-session-peek) is the reference for excluding tool noise. Keep [Sesame](https://github.com/aliou/sesame/blob/main/docs/library-usage.md) and the FTS5 probe as references **only if** real measurements show unacceptable cold searches or memory use, or users need persistent relevance ranking. Do not build a second engine, index administration, exact-hit navigation or bidirectional history windowing in v1.
