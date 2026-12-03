# Data flow and expensive operations

Pi Livecraft gets slower when features each fetch what they need on their own: one UI event can then start dozens of Git processes or session-file scans, and every open tab repeats the work. This guide is the shared contract for **how data is retrieved and when**. Read it before adding a fetch, a process spawn, a file scan, a Pi RPC path, or a new trigger for an existing one.

Measurements come from the [operation ledger](/server/features/diagnostics/README.md#operation-ledger): the Diagnostics widget shows live totals per operation and per
`route ← cause` trigger, and `pi-livecraft-app.log` keeps slow operations, bursts, and request fan-outs. What this guide does
not cover, the cost of rendering in the browser, is in [performance](/docs/PERFORMANCE.md).

## Rules

1. **The server owns expensive data.** Each resource below has one owning module. Components ask for the resource through `src/api.ts`; they do not combine cheaper calls or re-derive it.
2. **Measure at the chokepoint.** Every process spawn, file scan, and RPC goes through `measureOperation` once, at the narrowest owning function.
3. **Name every trigger.** A frontend call that can cause expensive work passes its own `RequestCause` (`<area>:<trigger>`). Reusing another trigger's name hides the new cost.
4. **Share instead of repeating.** Identical concurrent reads share one in-flight execution on the server, across tabs, and repeated reads reuse a cached result until a named invalidation. Every open tab is a separate client: N tabs must not cost N times the work.
5. **Coalesce event-driven refreshes.** A burst of events produces one refresh, and only events that can change the resource trigger it.
6. **Pay for what changed.** Re-reads use cheap change detection (`stat`, revisions, cursors) and only reprocess changed items.
7. **Declare a budget.** Each trigger below has an expected operation count. Non-trivial resources keep a focused test that asserts it.

## Resource catalog

Costs are per request. "Cache" means server-side unless stated otherwise.

| Resource | Owner | Cost | Cache and sharing | Invalidated by |
|---|---|---|---|---|
| Git snapshot (`GET /api/git`) | `getGitSnapshot`, `server/features/git/git.ts` | 6 `git` processes (8 in a linked worktree) | Shared runs per directory (`FreshRuns`): callers within 25 ms share one run, mid-run callers share the next one, never an older result; per tab, a stale-response guard and a 250 ms debounce for tool-end refreshes | — (each run reads current state) |
| Git project (`GET /api/git/project`) | `getGitProject` | 3 `git` + 1 `stat` per worktree | None | — |
| Local folder project (`GET /api/projects/folder`) | `resolveWorkingDirectory`, `folderProject` | 1 `realpath` + 1 `stat`, no Git | None | — |
| Create project (`POST /api/projects`) | `server/features/projects/projects.ts` | Canonicalize the parent, reserve one child with `mkdir`, then zero Git for a plain folder or one init/clone and one Git project discovery | None; exclusive destination prevents overlapping creates | — |
| Git diffs, outgoing changes, commit files | `getGitFileDiff`, `getGitOutgoing*`, `getGitCommitFiles` | shared Git snapshot (diffs, outgoing) + 2–5 `git` | The snapshot part is shared | — |
| Git mutations (commit, push, pull, reset, revert, discard) | `git.ts` | shared Git snapshot for validation + the mutation | — | — |
| Saved session library | `server/features/session-library/` worker | Open/Refresh enumerates JSONL buckets and stats files, reading metadata for changed revisions. Selection reads one file (32 MiB cap) and gzip-encodes large responses. Search loads uncached files in scope; warm searches do no file I/O. | Concurrent catalogs shared; 96 MiB searchable-text budget; incomplete coverage reported | Refresh or restart |
| Live session list (`GET /api/sessions`) | manager `list` | 1 manager RPC + 1 `get_state` per live Pi session | None | — |
| Recent sessions (`GET /api/sessions/recent`) | `listRecentPiSessions`, `server/pi-session-store.ts` | `readdir` + `stat` of every session file in the workspace folder; only new or changed files get head and tail reads (tail scan up to 4 MB), and changed sub-agent children a full read for usage | Parsed metadata per file, keyed by path, size, and mtime (5,000 files); concurrent scans of one folder share one execution | A file's size or mtime changes |
| Pinned sessions (`POST /api/sessions/resolve`) | `resolvePiSessions` | path checks + 1 `stat` per pin; content reads only for changed files | The same per-file metadata cache | A file's size or mtime changes |
| Workspace activity (`POST /api/sessions/activity`) | `latestPiSessionActivity`, `server/pi-session-store.ts`; per-workspace fan-out in `backend.ts` | per requested workspace (at most 64 per request): 1 `readdir` plus 1 `stat` per session file; no session content is read | Concurrent scans of one workspace folder share one execution | — (each request reads current mtimes) |
| Session images (`GET /api/images/:hash`) | `SessionImageStore`, `server/session-images.ts` | one in-memory Map lookup per GET; one base64 decode plus SHA-256 when Pi first supplies that content | 512 MiB decoded LRU, soft cap: images referenced by one of the 8 retained session histories are pinned; a browser's response is immutable for one year | Backend restart, then refilled with the next Pi history read; unpinned LRU eviction |
| Session snapshot (`GET /api/sessions/:id/snapshot`) | `backend.ts`, `server/snapshot-requests.ts`, `server/session-history.ts` | `get_state`, `get_session_stats`, and the conversation entry read always — the entry read asks Pi for `get_entries since` the last entry id of the retained conversation, and only a cold session or a rewired branch pays a full `get_entries` —; models, commands, fork messages, thinking levels, and prompt templates when not cached | `MetadataCache`: 60 s TTL, 20 sessions LRU, in-flight sharing; `SessionHistoryCache`: rebuilt conversation per session, 8 sessions and 96 MiB LRU; per tab, one in-flight load per session plus delta reads with a `since` cursor; wire responses ≥64 KiB gzip on an async zlib worker | Session exit or reassignment, manager connect or disconnect, prompt-template save; a history that no longer continues from its cursor re-reads in full |
| Pi compaction instructions (`GET /api/pi/compaction-prompts`) | `server/pi-compaction-prompts.ts` | resolve the `pi` command and its package root, then synchronous reads of the bundle's `.js` files (about 10 MB, capped at 64 MiB; ~30 ms) to find four instruction constants; no process spawn | None | — (each request reads the installed Pi) |
| Captured compaction input (`GET /api/sessions/:id/compaction-inputs/:runId`) | `server/compaction-inputs.ts`; written by `pi-extensions/compaction-telemetry.ts` | 1 `get_state` for Pi's session file, then 1 `stat` + 1 `readFile` (capped at 32 MiB) of `<session>.compaction-inputs/<uuid>.json`; nothing unless the opt-in capture setting wrote it | None; the card holds the loaded text until it unmounts | — |
| Quotas (`GET /api/quotas`, `POST /api/quotas/refresh`) | `server/features/quotas/` | `GET`: manager `list` + shared extension-settings read; refresh: a `/livecraft-quotas` prompt command in Pi; optional autostart: one isolated Pi process per explicitly inactive provider | Last valid report per provider; one refresh and one autostart batch in flight; ten-minute per-provider retry cooldown | New report events from Pi; the shared extension setting |
| Qwen console sign-in (`GET/POST /api/quotas/qwen/login`) | `server/features/quotas/qwen-login.ts` | one `bl auth login --console --no-browser` process, at most one at a time, killed after 16 min | In-memory login state until a fresh attempt resets it | The widget polls while the CLI waits for the browser callback |
| Installed Pi extensions (`POST /api/pi-extension-catalog`) | `server/features/pi-extension-catalog/` | One bounded offline Node worker, resolving personal configuration and at most 64 registered workspace paths with Pi's public package resolver; no extension loading, installs, or Pi RPC | Concurrent reads of the same workspace set share one worker | Widget open, workspace catalog changes, or manual refresh |
| Observed Pi extension details (`GET /api/pi-extension-catalog/details`) | `EnvironmentCache` | In-memory lookup of the latest reported registration at the requested path; no processes, file reads, or RPC | Reuses existing per-session reports | Row expansion; newer reports replace the source data |
| Extension settings (`GET /api/extension-settings`) | `server/features/extension-settings/` | one `readFile` of the shared extension settings document | None | Global Pi extensions widget's Settings view opens; manual refresh |
| Pi settings (`GET /api/pi-settings`) | `server/features/pi-settings/pi-settings.ts` | one global plus one optional project `settings.json` read | Per tab: held for the current workspace after the first request | Settings opens, manual retry, or a compaction card first expands |
| Session environment (`GET /api/environment`, refresh, `POST /api/environment/tools`) | `server/features/session-environment/` | `GET`: manager `list`; refresh: a `/livecraft-environment` prompt command; tool update: one `/livecraft-set-tool` command; the extension builds resource provenance, bounded registered tool definitions (512 Ki-characters total per report) with current declaration visibility, and aggregate model-visible context metadata in-process from Pi's public APIs and session projection; it never publishes conversation content | One report per session; one refresh and one serialized tool change in flight per session; no new file scan | New report events from Pi |
| Workspace files and directories | `server/workspace-file.ts`, `listDirectories` in `backend.ts` | one `readdir`, or one `readFile` of at most 2 MiB of text (binary content refused), 25 MiB of allow-listed raw media, or 25 MiB of an allow-listed web asset for an HTML site preview | None | — |
| Project folder browser (`GET /api/directories?project=…`) | `listDirectories` and `getGitWorktreeRoot` | Existing directory listing + home canonicalization for breadcrumbs; Add folder runs 1 Git root probe, parent selection runs none | Same-path concurrent Git probes share a fresh run | — |
| Plan folder (`GET /api/plans`) | `getPlan`, `server/features/plans/plans.ts` | 1 `realpath` + one bounded 32 KiB head read per `planNNN*.md` document and `tasks/*.md` file of the one folder; `null` when the folder is not a `planNNN-…` folder | None | — |
| Rendered diagram (`GET /api/files/diagram`) | `renderWorkspaceDiagram`, `server/features/diagram/` | 1 `reladraw` process; none on a cache hit | SVG per resolved path, keyed by size and mtime (32 files); concurrent renders of one path share one spawn | The diagram's size or mtime changes |
| Pi processes | `server/manager.ts`, `server/pi-process.ts` | one `pi --mode rpc` per new session beyond the pool, per session reload (`POST /api/sessions/:id/reload`, always a fresh process), per temporary rename, and per isolated prompt | Process pool rules in the [manager lifecycle](/docs/MANAGER-LIFECYCLE.md#pi-process-allocation) | The manager sweep terminates processes that stay idle past the shutdown horizon; the session reopens on demand | |
| Pi process inventory (`GET /api/pi-processes`) | manager `pi_processes` + `server/features/pi-processes/process-snapshot.ts` and `livecraft-processes.ts` | 1 manager RPC that touches no Pi process; one `/proc` directory listing plus up to five small reads per numeric pid to find this checkout's own processes; then two `/proc` reads per sampled pid for memory and CPU. Absent on non-Linux, reported as `sampleError` | None; the panel polls while it is open | A Pi child spawns, exits, or is reassigned to another session; a Livecraft process starts or stops |
| Agent processes (`GET /api/agent-processes`, `POST /api/agent-processes/kill`) | `server/features/agent-processes/agent-processes.ts` | Scan: one `/proc` listing plus one `environ` read per pid; per marked process `stat`, `status`, `cmdline`, `cwd`, then after a 1 s window a second `stat`, plus one `stat` per unlisted parent; `resolvePiSessions` for the distinct session files. Kill: one `/proc` listing and one `stat` per pid, the Livecraft scan for manager and supervisor, then signals and `stat` polls every 100 ms for at most 4 s. Absent on non-Linux, reported as `sampleError` | None; the response reports its own `durationMs` and is not in the operation ledger | — (each Scan reads current state) |
| Browser sessions (`GET /api/browser/sessions`, global `GET /api/browser/workspaces`) | `BrowserService`, `server/features/browser/` | 1 `playwright-cli list --all --json` process plus one `realpath` per distinct reported workspace; no browser connection | Installation-wide in-flight sharing and 2 s TTL, including errors; `browser-sessions:list` operation | TTL expiry; closed browser descriptors release their observer connections; a UI create or close invalidates the sample |
| Browser tabs and viewing | `BrowserService.tabs/session`, `BrowserSession` | Matching-library Playwright connection per browser requested by the tab inventory or viewer; one title RPC per page per tab read; one CDP screencast per viewed page, plus `Page.enable` and one `Page.getFrameTree` on that capture session for loading events; one `Runtime.evaluate` per throttled viewer hover (≤10 Hz) for pointer cursor feedback | Shared connections; tab reads share in-flight work and a 1 s TTL; `browser-sessions:connect/tabs` operations | Browser disconnect or tab close; capture stops when the last viewer leaves |
| Browser page UI (dialog, loading, native picker) | `BrowserSession` | Dialogs: Playwright event subscription per viewed page, no RPC. Picker: one isolated-world `Runtime.evaluate` per probe, plus one `Page.createIsolatedWorld` per document | One snapshot per page, shared by its viewers and pushed on change | Dialog closes; capture stops (loading, picker) |
| Browser lifecycle (`POST /api/browser/sessions`, `.../tabs`, `.../close`) | `BrowserService.createSession/createTab/closeSession`, `server/features/browser/browser-service.ts` | one `playwright-cli open`/`tab-new`/`close` process per action, plus one discovery `list` before it (a create must not replace an open browser) and one after it reports the new session; a create also runs one recursive `mkdir` for the workspace marker | Concurrent creates of one workspace and name share a single run; measured as `browser-sessions:create/tab-create/tab-close/close` | — (each action runs the command) |
| Delegated browser verification (`subagent_browser`) | `pi-extensions/shub-agents/` | One bounded, persisted `pi --mode json --print` child per attempt through the existing Shub runner; a fresh named browser and task-specific Playwright commands inside the child | No shared browser profile or conversation; the parent receives the bounded text report, not the trace | — |
| Agent browser identity | `pi-extensions/browser-session.ts` | One recursive `mkdir` for the workspace `.playwright` marker per logical session start; no config/profile contents read | Existing marker/configuration preserved | Pi startup, new session, resume, reload, or fork; shub children also get their own identity |
| Isolated prompt profile (`.pi/livecraft-isolated`) | `server/run-isolated-prompt.ts` | one `readFile` of the profile's `settings.json` per prompt that names no model; `get_available_models` polled every 400 ms for at most 20 s while Pi discovers providers | Profile directory setup is memoised per manager run | — |

## Triggers

What runs when something happens. "Per tab" work is repeated by every open Livecraft view.

| When | Cause | What runs |
|---|---|---|
| A Pi tool call finishes (`tool_execution_end`) | `git:tool-end`, `snapshot:tool-end` | Per tab, after 250 ms, unless the tool is read-only (`read`, `grep`, `find`, `ls`): one Git snapshot request for the session's workspace; concurrent tabs share one run. Also a delta snapshot after 100 ms. |
| `message_end`, `queue_update`, `agent_settled`, `compaction_end` | `snapshot:settled`, `snapshot:queue-update`, `snapshot:compaction-end` | Per tab: a delta snapshot for the selected session (compaction may require a fresh full read if it rewires the active branch). `agent_settled` also refreshes quotas (`quotas:agent-settled`), at most once per 30 s per session and provider. |
| A session is created or reassigned, or the manager (re)connects | `sessions:session_created`, `sessions:session_reassigned`, `sessions:manager_connected` | Per tab, once per 250 ms window of such events (cause of the first event): live session list + recent-sessions scan. After a manager restart, every reopened session emits `session_created`. |
| The manager connects | — | Backend: clears `MetadataCache`; refreshes quotas and environment through one idle session. |
| Project view opens, the worktree list changes, or the workspace switches | `git:workspace-paths`, `sessions:workspace-switch`, `workspaces:activity` | Per tab: one Git snapshot request per worktree of the project (shared across tabs); one recent-sessions scan. Whenever the project's worktree list is (re)discovered, one workspace-activity batch for all of its worktrees. |
| The project registry loads or the project changes | `projects:discovery`, `projects:activity` | Per tab: one detail read per registered project (Git discovery or folder validation), then one workspace-activity batch per project. |
| A project view opens or Refresh workspaces is pressed | `projects:workspaces` | Discover Git worktrees or validate the single folder. Plain projects never request Git snapshots. |
| A project folder browser opens or explicitly navigates | `projects:browse`, `projects:pick-parent` | One directory listing per navigation; no requests while typing. Opening with a stale remembered path may fall back once to Home. |
| Add or create a project | `projects:pick`, `projects:create` | One Git discovery or plain folder validation for Add; one creation request for New. No cloning or writes before confirmation. |
| Pi extensions Inventory opens, registered workspace paths change, or manual refresh | `extension-catalog:open`, `extension-catalog:refresh` | One shared, offline resolver run for the workspace set; no polling. |
| Installed extension row first expands | `extension-catalog:details` | One observed-metadata cache lookup, no runtime refresh. |
| Pi extensions Settings opens or is refreshed | `extension-settings:open`, `extension-settings:manual` | Per tab: one read of the shared extension settings document. A write returns the refreshed snapshot; session changes and environment reports do not trigger a read. |
| Saved library opens / refreshes / reads / searches | `library:open`, `library:refresh`, `library:read`, `library:search` | Catalog, selected saved branch or literal search only; no polling or live runtime. |
| Session selected | `snapshot:selection`, `environment:selection` | Per tab: a full snapshot and the environment report. Stale remembered paths are tried once, forgotten, and excluded from the newest-session fallback; no extra session-file scan is added. |
| New session / navigation away from an unmessaged session | — | The New session action reuses a workspace's live empty session or creates one Pi runtime; no durable conversation file is created until prompt delivery. Navigation closes only draft-empty transient sessions. Nonempty text drafts retain their existing runtime and restore from browser-local storage, with no additional backend read or process spawn. |
| Tab becomes visible after missed events, or its event stream reconnects | `snapshot:visible`, `snapshot:reconnect` | Per tab: a delta snapshot reconciliation. |
| Session starts, is renamed, moved to another worktree, closed, or a dialog closes | `sessions:session-started`, `sessions:rename`, `sessions:move`, `sessions:close`, `sessions:dialog-*` | Live session list + recent-sessions scan. A move scans both the source and destination worktree. |
| Git widget action or manual refresh | `git:after-*`, `git:manual` | The action, then one Git snapshot. |
| Pinned sessions load or manual refresh | `pins:mount`, `pins:manual` | One session-file read per pin. |
| A dialog response, composer command, or `/agent` activation completes | `snapshot:dialog-response`, `snapshot:composer-command`, `snapshot:agent-activated` | One snapshot for the affected session. |
| Pi Settings opens, retries, a compaction disclosure expands, or the compaction dialog opens | `pi-settings:modal`, `pi-settings:manual`, `pi-settings:compaction-card` | One global plus one optional project settings-file read for that tab; compaction cards and the dialog reuse the held snapshot after the first read. |
| The compaction dialog's "Pi instructions" tab opens | — | Per open: one Pi compaction-instructions read. |
| A compaction card's "Show sent text" is clicked | — | Per click: one captured-input read for that run. Compaction telemetry itself arrives inside the session snapshot as a hidden `livecraft.compaction-run` entry, with no extra read. |
| Quota or environment reports arrive from Pi, or the widgets load or act | `quotas:mount`, `quotas:manual`, `quotas:status-report`, `quotas:after-reset`, `quotas:enable-autostart`, `quotas:disable-autostart`, `environment:manual`, `environment:status-report`, `environment:tool-toggle`, `environment:tool-toggle-error` | Cached reports; a refresh sends one prompt command to an idle session. A tool toggle sends one private prompt command, serializes changes per session, persists the exact branch-specific active set, and republishs the report. When autostart is enabled, a report with an explicitly inactive reset time sends one minimal isolated prompt per affected provider, shared across tabs, then refreshes once to verify. |
| Files panel first opens in a workspace, folder first expands, or Explorer Refresh | — | Per tab: root listing on first open; one listing per first expansion (cached across panel switches and collapse/expand); Refresh rereads root and loaded surviving folders, following fresh parents. Failed reads retain old listings. |
| A folder tab activates, its workspace switches, or the tab is reopened | — | Per tab: one plan-folder read (`/api/plans`, bounded head reads of that one folder) plus the folder-rooted file listing. No polling; the panel unmounts on tab switch and re-reads on return. |
| Folder tab tree Refresh | `onRefresh` in `FileExplorer.tsx`, `FolderTabPanel.tsx` | Same plan-folder read as activation, re-read alongside the listing refresh; the previous card stays on screen while re-reading. |
| A workspace file becomes active or Viewer Refresh | `files:diagram-preview` (diagram renders only) | Per tab: one text or raw-media read. An active HTML preview needs no API read: its iframe loads the document and relative allow-listed web assets directly from the site route, and the source text is fetched only while the Source view is shown. An active `.reladraw` file additionally requests one diagram render, whose spawn the server cache and in-flight sharing deduplicate. No per-path content cache. Requests abort on deactivation; caller-cancellable GETs bypass frontend in-flight sharing. Refresh keeps the displayed content until replacement, marking it potentially outdated on failure. View preferences persist; Git diff snapshots do not refresh. |
| A session image is visible | — (one lazy `<img>` load per unique referenced image) | Backend: one Map lookup plus image bytes; the browser keeps the immutable response. Inline composer previews are still data URLs and never request the backend. |
| Diagnostics or Pi-process widget open | — | Polls every 5 s (diagnostics also reads the manager ledger; Pi process inventory uses one manager RPC plus `/proc` reads per pid). |
| Scan pressed in the Agent processes widget | `agent-processes:scan` | One agent process scan. Never on mount, on a timer, or after a kill: the panel removes ended pids from the displayed result instead. |
| Browser pane, global Browser sessions widget, or open tab picker mounted/visible; manual refresh | `browser:list`, `browser:global-list` | Scoped or global session list on mount/refresh, then every 5 s after completion while the document is visible. The global list shares the same backend discovery; it does not fetch each workspace or connect to browsers. |
| Browser tab inventory mounted (sidebar, full list, or open dropdown); manual refresh | `browser:inventory-tabs` | One tab-list request per listed browser in the current workspace on mount/refresh, then every 3 s after completion while the document is visible. Foreign workspace rows stay metadata-only. Frontend requests and backend's 1 s samples share identical reads with the viewer; inventories never start capture. |
| Open a browser, add a tab, close a tab, or close a browser in the Browser pane or Browser sessions widget | — (POST action, no cause) | One CLI process for the action and one fresh backend discovery read. The requesting surface refreshes its inventory once and shows the new page immediately; a browser the UI started is listed there before discovery reports it. No new polling. |
| Page selected in viewer | `browser:tabs` | Tab list on selection and every 3 s after completion while visible, for closed-page reconciliation. Selected page opens one viewer socket; hidden document or offscreen page surface releases capture and reports read-only to the local inventory. |
| Viewer input other than pointer movement | — (socket input) | Shared per page: one picker probe 150 ms after the burst; while a picker is open, one probe per second until it closes or capture stops. None during a dialog. |

## Long-lived connections

Connections are a shared resource too. The app is served over HTTP/1.1, by the Vite proxy in
development and by the backend in production, and browsers allow **six concurrent HTTP/1.1
connections per origin, shared by every tab of one browser profile** (verified in Chrome and Firefox
156). A long-lived stream on HTTP would hold one of them for as long as it is open, so every
long-lived stream is a WebSocket, outside that pool: the six connections are left to ordinary
requests (snapshots, Git, input, client logs), whatever the number of open tabs.

| Stream | Route | Held by |
|---|---|---|
| Manager events, and the session the tab shows | one WebSocket per tab (`/api/events`) | every open tab, always |
| Browser frames and input | one WebSocket per selected-page viewer (`/api/browser/sessions/:id/tabs/:pageId/socket`) | every visible tab showing the Browser pane; hidden tabs close it |
| Terminal output, input, and resize | one WebSocket per viewer (`.../socket`) | every tab showing an embedded terminal |

Until 2026-11-28 the manager event stream was SSE: one HTTP connection per tab, so six open tabs held
the whole pool and a seventh never finished loading. A new long-lived stream belongs on a
WebSocket, preferably an existing one. When the backend stops it sends every WebSocket a close
frame first: a browser counts a connection that vanishes without one as failed and delays its
next connections to the host, and Firefox compounds that across every tab, so an abrupt end held
all tabs offline for seconds after each restart. The
[stability monitor](/server/features/diagnostics/README.md#stability-monitor) reports open streams
by kind, and client drop and stall reports include each tab's own load.

## Measured hotspots

Measured on 2026-10-01 with four tabs open and an agent working.

- **Recent-sessions scans** averaged 1.1 s, peaked at 11 s, and ran up to six at once; 40 scans followed one manager restart within 36 s. The workspace folder held 174 session files (138 MB), about 112 of them sub-agent children. Main triggers: `projects:activity` and repeated `session_created` events. With the per-file metadata cache, an unchanged rescan of that folder takes about 3 ms; only the first scan after a backend start pays the full cost.
- **Git tool-end refreshes** produced bursts of at least 40 `git` processes in 10 s throughout agent work, about 13 per refresh and tab, including after read-only tools.
- **Full session snapshots** of a long session reached 6 MB and 1.9 s, dominated by `get_entries`; their serialization correlates with the backend's worst event-loop stalls. That wait was removed by the cursor read below. The payload itself keeps growing with the session (11.8 MB on 2026-11-27) and is serialized synchronously; the open work is listed in [performance](/docs/PERFORMANCE.md).
- **`get_entries` is Pi-side serialization of the whole session file**, measured on 2026-10-27 at 2.5 s and 8.8 MB for a 2,569-entry session and 18.7 s and 23 MB for a 22 MB one. Pi answers every other RPC in that process only afterwards, so a settle refresh in a large session blocked `get_state`, `switch_session`, and session selection in the same Pi process, and the backend's worst event-loop stalls came from parsing the same response. Reading entries through Pi's entry-id cursor instead costs 2-4 ms once the session's conversation is retained: that snapshot went from 19.0 s to 0.30 s (full response) and 0.02 s (client delta), measured against the running app.

## Budgets

Targets that new work must not exceed. A budget marked *not yet* is a known gap.

| Trigger | Budget | Status |
|---|---|---|
| Any number of tabs reading the same resource at the same time | one execution on the server | Met for recent sessions, Git snapshots (`test/git.test.ts`) and the library catalog (`test/session-library.test.ts`) |
| Saved-library search after its cache is built | zero session-file reads or stats until an explicit catalog Refresh | Met for retained sessions (`test/session-library.test.ts`) |
| Recent sessions, nothing changed on disk | `readdir` + one `stat` per file; no file content reads | Met (`test/pi-session-store.test.ts`) |
| A burst of `session_created` events | one session-list refresh per tab | Met: one per 250 ms window (`test/session-refresh-batch.test.ts`) |
| `git:tool-end` during agent work | at most one Git snapshot per worktree per refresh interval, shared by all tabs; none after read-only tools | Met: 6 processes per refresh for any number of tabs (13 per tab before) |
| A snapshot for a session whose conversation is retained | one `get_entries since` read; no full history read, no full-history serialization in Pi or the backend | Met (`test/session-history.test.ts`) |

## Adding a data source or trigger

1. Find the resource in the catalog. If it exists, use its owner and add only a named cause.
2. For a new resource, put the owner on the server, measure it with `measureOperation`, and add a catalog row with its cost, cache, and invalidation.
3. Add the trigger row: which event, how often, per tab or shared.
4. Verify in the Diagnostics widget that the new trigger costs what the row says; add a focused budget test for non-trivial resources.
