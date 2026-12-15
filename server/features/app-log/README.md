# App log

Append-only JSONL log at the repository root (`pi-livecraft-app.log`, gitignored via
`*.log`). The file has a single writer, so the instance started by `npm run dev:second` writes
`pi-livecraft-second-app.log`, and `PI_LIVECRAFT_APP_LOG` names any other path. It is the
persistent companion to the in-memory
[diagnostics](/server/features/diagnostics/README.md): its purpose is post-hoc stability
analysis — use Livecraft normally, and when errors or instability appear, read the log
and work from that evidence instead of simulating heavy usage.

## Recorded kinds

| Kind | Trigger | Fields |
|---|---|---|
| `boot` | backend start | `pid`, `schemaVersion` (log format, bumped when entry shapes change), `previousRun` (`{uptimeMs, clean}` or `'unknown'`) |
| `shutdown` | run ends; first write wins | `reason` (`exit` / `crash`), `uptimeMs` |
| `uncaught` | `uncaughtException` / `unhandledRejection` | `source`, `fault`, `fingerprint`, numeric `framesAt` when available |
| `request-error` | failed HTTP request with status ≥ 500 (and guard/socket rejections) | `route` (template, e.g. `sessions/:id/snapshot`; fixed routes like `sessions/recent` stay whole), `status`. 4xx validation failures are counted in diagnostics only |
| `manager` | one disconnect per outage, a retry summary per minute and recovery | `state`, `durationMs` and `failedRetries` on retry/recovery |
| `sse-open` | a manager event stream opened (loads and reconnects) | — |
| `slow-snapshot` | successful snapshot ≥ 1000 ms | `mode`, `rpcMs`, `buildMs`, `templatesMs`, `totalMs`, `bytes` (wire bytes, compressed when the client accepts gzip), `rpcWaitMs`, `sameSessionInFlight`, `totalInFlight` |
| `slow-operation` | one measured operation ≥ 1000 ms except successes included in `operation-summary` | `process` (`backend`/`manager`), `operation` (kind), `detail`, `route`, `cause`, `durationMs`, `ok`, `inFlight` |
| `operation-summary` | on the minute tick or shutdown, only when nonempty | successful backend browser list/tabs reads ≥1 s and <5 s by trigger (count/total/max ms, peak concurrency, slowest request ID), backend Git burst count and summed top-three trigger contributions at threshold crossing (not all Git operations) |
| `operation-burst` | one operation kind other than backend Git reaches its threshold within 10 s (once per window) | `process`, `operation` (kind), `count`, `windowMs`, `topTriggers` (`route ← cause` with operation counts) |
| `request-fanout` | one request performed ≥ 20 operations | `process`, `route`, `cause`, `operations`, `byKind`, `durationMs` |
| `event-loop-lag` | a 10 s window whose worst backend event-loop delay is ≥ 200 ms | `p50Ms`, `p99Ms`, `maxMs`, `windowMs`, `streams` (open by kind), `browserFrames`, `browserSentBytes`, `browserSupersededFrames`, `browserAckMaxMs`, PTY `terminalBytes`, `terminalPausedMs`, `mirrorPeakBytes`, `socketPeakBytes` in that window |
| `sse-close` | a manager event stream closed | `lifetimeMs`, `reason` (`transport-closed`; a WebSocket is never finished by the server), `open` (remaining streams by kind) |
| `browser-state` | a shared-browser instance changed state between samples | `from`, `to` |
| `browser-activity` | once per six windows with viewers or browser work | [capture, delivery, ACK and input metrics](../browser/README.md#observability), sampled `maxViewers`, aggregate capture `fps`, `durationMs` |
| `terminal-activity` | once per six windows with output, replay or pressure | [terminal counters](../terminal/README.md#observability), sampled maximum `maxViewers`, `durationMs` |
| `performance-summary` | once per minute that had work or event-loop delay ≥ 200 ms | `process`, `windowMs`, `requests` and `operations` (per trigger: `count`, `failures`, `totalMs`, `maxMs`, latency `buckets`), `work` (named counters), `loopMaxMs`, `rssBytes`, `heapUsedBytes`, backend `cpuMs`, optional host `memory` (`availableBytes`, `swapUsedBytes`; occupancy, not paging rate), `peakInFlight` by operation kind, `logWrites` (append `count`, `failures`, `totalMs`, `maxMs`), `clientSuppressed` |
| `snapshot-failure` | one failed Pi snapshot load | first failing RPC name (`rpc`), `durationMs`, `sameSessionInFlight` — no error text |
| `provider-failure` | Pi provider request failed | `model`, `fault`, `fingerprint` (no raw provider text) |
| `client` | client POST `/api/client-log` | `source`, `message`, `view`, optional structured `fields`, `suppressed` (reports the tab dropped before this one, when any) |
| `client-cap` | client cap reached | `note`, `windowMs` (once per minute) |

The `sse-` names predate the manager event stream's move from SSE to a WebSocket on 2026-11-28 and
are kept so the log stays comparable across it.

New client exceptions are classified locally, with up to four numeric line:column pairs and a grouping fingerprint (not a message hash). A repeat report includes the first occurrence in its count. JSON fetch failures distinguish network, HTTP and response decoding and carry a masked route, trigger, method, status, duration and 16-hex `requestId`. The same ID on backend errors, snapshot anomalies and slow operations links nested work including forwarded Pi operations without logging request data. It is not an identity or a metric label.

Client sources: `page-start`, `window-error`, `unhandled-rejection`, `fetch-failure` (network errors
and HTTP ≥ 500 only — 4xx is user-visible validation, not instability), `sse-drop`,
`sse-reopen`, `session-reconcile`, `connection-stall`, `fetch-stall`, and `client-performance`. `sse-drop`, `sse-reopen`,
`connection-stall`, and `fetch-stall` end with the tab's connection load:
`streams=e<events>/f<browser frames>/t<terminal>; pending=<requests awaiting a response>; oldestPendingMs=<age>`.
`fetch-stall` reports a GET that is still pending after 15 s, once, with its route template
(no query or identifiers); POSTs are excluded because prompt runs, quota refreshes, push, and
pull are legitimately slow. A report is itself a request, so while connections are exhausted
it arrives late rather than not at all. Every client message begins with a random, page-lifetime
`view=<8 hex digits>` token to correlate reports across open tabs without identifying a project,
workspace, or Pi session. `page-start` reports browser family/major, Event Timing and Long Tasks capabilities, build mode and bundle revision. Schema 3 adds a separate `view` and structured `fields` to client entries. Old string entries remain readable. New reports include client wall time (`observedAt`) and monotonic `pageAgeMs`. The server validates fields against [a fixed allowlist](/shared/client-log.ts).
`client-performance` reports visible activity windows and partial windows on hide. Browser frames or terminal work alone qualify. `terminalBytes` counts decoded bytes submitted to xterm, `terminalWrites` the writes, `terminalParsedBytes` the bytes completed by parser callbacks (not paints). `terminalPendingBytes` and `terminalPeakBytes` are outstanding bytes at the end of the window and the high point. A write may complete in another window; disposing a surface discards unfinished work without counting it as parsed.

Browser fields separate received JPEGs from `browserDecodedFrames` and `browserDecodeFailures`.
`browserDecodeMs` (total) and `browserDecodeMaxMs` measure receipt to successful decode, including
first-image mounting, not paint. `browserFirstFrameMaxMs` starts at the socket attempt.
`browserFrameGapMaxMs` includes legitimate static-page pauses but not time between connections.
`browserReconnects` counts unexpected closes scheduling a retry. Throttled moves and coalesced
wheels are client-side counts before transmission. No input values, URLs or pixels are logged.

Other fields include duration, manager events/chars, history + live messages (not mounted rows), mounted history rows, tool count, DOM size, hidden time, panel/viewer, commits by subtree, stream publications, browser frames/bytes, peak snapshot merge and window reconciliation times, and maximum drift of a visible one-second timer. Slow Event Timing entries start at 200 ms. `composerKeys` counts all visible composer keydowns, not typed characters. `timedKeys` counts only delivered keydown timings (minimum threshold 16 ms); buckets end at 50, 200 and 1000 ms, with the last bucket ≥1000. `queueMs`, `handlerMs`, and approximate `paintMs` describe the *same worst timed key*. Counts may cross a window as painting completes. No key value or text is recorded. Manager-stream drops and recoveries include browser visibility, the event socket's state
(`connecting`, `open`, or `closed`), and time since the last valid event. That interval can also mean an idle stream; it is not proof
of a broken connection. The recovery duration uses wall-clock time, so laptop suspension counts.
Reopen attempts during the same outage stay silent.

Successful empty deltas under one second without hidden settles are counted as
`emptyVisible` and `emptyReconnect` in client performance windows. `session-reconcile`
reports each other selected-session recovery. It includes reason, elapsed hidden and snapshot times, counts of selected Pi events and settle
events handled while hidden (which can include snapshot replay), time since the last selected Pi
event and manager event, result (`applied`, `failed`, or `stale`), message count (appended messages for delta, returned history for full), and Pi streaming status.
`connection-stall` is sent once when the in-conversation cable label remains current for at
least ten seconds in an existing view, including a background tab. It distinguishes a connecting event stream from
a session still starting and includes the event socket's state, session status (not ID),
visibility, and stream silence. The timer is not a heartbeat and says nothing about Pi work.

Unreachable log posts are dropped, not queued. A page reload starts a new view token.

`rpcWaitMs` records individual waits for state, entries, stats, models, commands, fork messages,
and thinking levels. These waits overlap and include queueing/cache lookup; **do not sum them**
or equate them with Pi CPU. `sameSessionInFlight` and `totalInFlight` count concurrent snapshot
loads at the beginning of the RPC phase; they do not identify a session or tab.

## Policy

- **Retention: none.** The file grows unbounded by explicit decision (2026-09-07): handle size
  later, when real usage shows it matters. Each line is one JSON object with `t` (epoch ms) and
  `kind`. Update 2026-11-27: after 80 days of use the file is 27.5 MB / 54,000 entries (about 680 a
  day) — growth is unbounded. When it is next revisited, the suggested shape is size-based rotation
  on boot (keep `app.log` and one `app.log.1`, compress neither), which preserves the crash-analysis tail
  without a rotation daemon. Not yet implemented.
- **Bounds per entry:** client messages ≤ 300 chars (client truncates at 500 first),
  structured fields validated separately. Client reporting is bounded on both ends: the browser
  ([`client-log-limit.ts`](/src/features/diagnostics/client-log-limit.ts)) holds at most two
  reports in flight and twenty per minute **per lane** (faults separate from routine reports), drops duplicates, and attaches the
  `suppressed` count it dropped; the backend caps 500 stored entries **per minute** (not per
  run), reserving 50 of those entries for faults, with one `client-cap` marker, so an error storm cannot blind the log for the rest of
  the run. Suppressed counts also surface in `performance-summary.clientSuppressed`.
- **Content-free discipline:** no prompts, payloads, project paths, or Pi session identifiers
  in new diagnostic fields. The view token is random and never persisted across reloads. Older clients may still send truncated exception text with file names.
- **Writes are synchronous appends** so the `exit` and crash handlers complete them;
  volume is low (errors, lifecycle, slow snapshots, one summary per active minute). Append
  failures are swallowed, and the append cost is itself measured and reported in each
  `performance-summary.logWrites`, so logging that starts to hurt the event loop is visible.
  Reading the previous run's tail on boot never blocks startup: an unreadable log is ignored.
- **Crash semantics:** an uncaught exception logs `uncaught`, writes
  `shutdown {reason: 'crash'}`, then rethrows, keeping the terminal stack trace and
  the development watcher's behavior unchanged. The next `boot` reports that run as
  `clean: false`; a `reason: 'exit'` shutdown reports `clean: true`.
- **Backend restart starts a new segment** — the log itself survives.

Coverage: `test/app-log.test.ts`; client-side bounding in
`test/client-log-limit.test.ts`; the per-minute performance summary in
`test/performance.test.ts`.
