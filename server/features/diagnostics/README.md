# Diagnostics

Content-free, in-memory diagnostics for the local backend, consumed by the right-sidebar
Diagnostics widget through `GET /api/diagnostics`. Defined per the performance plan's
observability handoff; nothing here logs payloads, prompts, session ids, or paths.

## Policy

- **Collected:** per-route request counters, the [operation ledger](#operation-ledger), failed-request count, manager event stream openings,
  snapshot totals (full/delta counts and byte totals), and the last stage timings per
  snapshot (RPC phase, individual overlapping RPC waits, active-message build, template reads,
  total, bytes, mode, and concurrent snapshot loads at RPC start).
- **Retention:** ring buffers in memory only — 100 recent events, 50 recent snapshot
  stages, monotonic counters. Nothing is persisted; a backend restart starts empty. Its persistent companion is the [app log](/server/features/app-log/README.md), which survives restarts.
- **Correlation:** each event and stage carries a monotonic `sequence` and wall-clock `t`.
  The optional per-fetch `requestId` links an originating client failure or stall to backend and manager operations (including Pi RPCs), never a metric key; concurrent loads are counted without
  retaining session identifiers in diagnostic entries.
- **Overhead:** one `Date.now()` plus counter arithmetic per request, and one
  `AsyncLocalStorage` context per request plus map updates per measured operation;
  serialization only happens when `/api/diagnostics` is polled. Each finished operation and
  API request also feeds the [performance recorder](performance.ts) — bounded map updates,
  drained by the existing stability timer, so no extra timer runs. No logging framework; the
  only I/O is the app-log append and a best-effort Linux `/proc/meminfo` read per active summary.
- **Content safety:** routes are stored as caller-provided templates (session identifiers
  replaced before recording). Entries carry counts, durations, byte totals, modes, and ok
  flags — never request bodies, tool output, prompts, or file paths.

## Stability monitor

[`stability.ts`](stability.ts) samples signals for diagnosing lost connections and views
that never finish loading. Every 10 s window records the backend's event-loop delay (p50,
p99, max from Node's `monitorEventLoopDelay`), the long-lived streams open at that moment
(`events`, `browser-socket`, `terminal`, across all clients), the [browser service's capture, delivery and input counters](../browser/README.md#observability),
and the [terminal service's window](../terminal/README.md#observability).
The last 60 windows (ten minutes) appear as `stability` in `GET /api/diagnostics`. The widget
shows a subset of these signals; full viewer counters are in `stability.recent[].browser` and `stability.recent[].terminal`.

The app log receives `event-loop-lag` (a window whose worst delay is at least 200 ms), `sse-close`
(every manager event stream closure with its lifetime), `browser-state` (an instance changed state
between windows), and up to one `browser-activity` and one `terminal-activity` per six windows,
aggregated from that same ring. Use their actual `durationMs` for rates. The browser summary
requires a viewer or browser work; terminal output, replay or pressure qualifies, not idle shells.
Browser totals sum across windows except peaks, maxima and live/viewer gauges, which take maxima.
All long-lived streams are WebSockets, outside the browser's HTTP/1.1 connection pool, so
the open-stream counts describe load, not a connection limit; see
[long-lived connections](/docs/DATA-FLOW.md#long-lived-connections).

The sampler also drains the [performance recorder](performance.ts) once a minute. When the
minute had any work (including terminal-only work or browser frames without HTTP traffic)
or event-loop delay of at least 200 ms it writes one
`performance-summary` to the app log: per-trigger request and operation latency, work
counters, worst event-loop delay, resident and heap bytes, backend CPU time, host memory and swap use where available, peak same-kind concurrency at operation start (grouped by completion window), the cost of logging itself, and
suppressed client reports. Unlike the anomaly signals it is a baseline — the denominator for
the slow outliers — rather than a threshold crossing.

The work counters include the event push path, which the operation ledger does not cover because a
streamed event is pushed rather than requested (the `sse-` prefix predates the stream's move to a
WebSocket): `sse-pi-events` (Pi events received from the manager), `sse-events`
(all events broadcast, including this backend's own), `sse-broadcast-chars` (serialized frame size, one
serialization per event) and `sse-client-writes` (one per stream that received the event: every tab for lifecycle
events, only the tabs showing that session for its stream deltas). They are the server-side
counterpart of `client-performance.events`: together they show how much of a streaming turn's cost is Pi's output volume,
how much is this backend's fan-out, and how much is the browser's rendering.

## Operation ledger

[`operations.ts`](operations.ts) measures every expensive operation at its owning
chokepoint, in both the backend and the manager, and attributes it to the trigger that
caused it. Its purpose is to make fan-out
visible: one UI event that spawns dozens of Git processes shows up as a single trigger with a
large operation count.

| Process | Kind | Chokepoint | `detail` |
|---|---|---|---|
| backend | `git` | `runGit` in `server/features/git/git.ts` (one per spawned process) | subcommand (`status`, `diff`, …) |
| backend | `manager-rpc` | `ManagerClient.request` (round trip, including the manager's work) | manager action, or `command:<type>` for Pi commands |
| backend | `session-store` | `listRecentPiSessions` (whole scan), `loadPiSession` (one file) | `list-recent`, `load` |
| backend | `prompt-templates` | `loadPromptTemplates` | `load` |
| backend | `browser-sessions` | `BrowserService` (shared CLI discovery, lazy matching-client connection, cached tab reads and lifecycle actions) | `list`, `connect`, `tabs`, `create`, `close`, `tab-create`, `tab-close` |
| backend | `bailian-cli` | `readQwenTokenPlanUsage` in `server/features/quotas/qwen-cli.ts` (one per spawned process) | `usage` |
| manager | `pi-rpc` | `PiProcess.request` (every Pi RPC, including the manager's own `get_state` reconciliation and isolated prompts) | Pi command type |
| manager | `pi-process` | `PiProcess` constructor (one per started `pi --mode rpc`; duration is spawn latency only) | `session` or `isolated` |
| manager | `project-map` | `generateProjectMap` for prompt improvement | `scan` |

- **Attribution:** `backend.ts` opens one context per HTTP request and runs the handler inside
  `AsyncLocalStorage`, so nested operations inherit its route template (`/api/` dropped,
  session and instance ids masked) and its **cause**. Work outside any request, such as
  manager-event handlers, is labelled `background`. Work started by one request and awaited
  by another (shared in-flight promises) counts for the request that started it.
- **Manager attribution:** `ManagerClient` forwards the current request ID, route and cause as the
  manager request's `origin`; the manager runs each request in its own context with that
  origin, so `sessions ← sessions:session_created` names the same trigger in both ledgers.
  Requests from backend background work, and Pi work outside any request, are `background`.
- **Cause:** the frontend names the trigger in the `x-livecraft-cause` header
  (`requestCauseHeader` in `shared/types.ts`). `src/api.ts` requires a `RequestCause`
  (`<area>:<trigger>`, for example `git:tool-end`, `sessions:session_created`) on the
  repeatable reads whose trigger the route cannot reveal — Git snapshot and project, session
  listing, recent sessions, pin resolution, session snapshots, quotas, and environment — so a
  new caller must name its trigger. Other routes are attributed by route alone until they
  gain a cause. Missing
  headers are recorded as `unspecified`; values outside `[A-Za-z0-9:_-]{1,64}` as `invalid`.
  Concurrent identical GETs share one fetch, so only the first caller's cause is recorded.
- **Exposed:** `operations` (backend) and `managerOperations` in `GET /api/diagnostics` —
  `kind:detail` totals (count, failures, total and max ms), `route ← cause` triggers
  (requests that did work, operations), operations currently running, and the newest 40
  entries (ring of 100). The backend reads the manager's ledger through the manager
  `diagnostics` action with a 750 ms timeout and does not measure that read;
  `managerOperations` is `null` while the manager is unreachable or still runs a revision
  without the action (the poll then waits for the timeout until the guarded restart).
- **Persisted anomalies** (to the [app log](/server/features/app-log/README.md)):
  `slow-operation` (≥ 1000 ms), `operation-burst` (once per 10 s window when one kind reaches
  its threshold: Git 40, manager RPC 120, session store 20, prompt templates 20, Pi RPC 150,
  Pi processes 6, project maps 5, diagrams 20, browser debug 20) and `request-fanout` (one request performing ≥ 20
  operations). Each line carries `process` (`backend` or `manager`). The manager sends its
  anomalies as `operation_anomaly` events; the backend validates them, keeps only known
  fields, writes them as the app log's single writer, and never broadcasts them to tabs.
  The app log folds backend Git burst notifications and successful browser discovery
  reads below five seconds into a minute-level `operation-summary`. Baseline totals are
  unaffected. Manager anomalies raised while no backend is connected are lost. Thresholds are
  heuristics for finding regressions; adjust them in `operations.ts` when real usage shows
  they are noisy.
- **Manager runtime:** `operations.ts` is declared in `server/manager-runtime-files.json`, so
  editing it marks the manager stale until the user's guarded restart.
- **Bounds and safety:** aggregate maps keep at most 200 keys and fold the rest into `other`.
  Entries never carry paths, arguments, commit messages, or identifiers.

**Adding an expensive operation** (a new process spawn, file scan, or RPC path): wrap
it once at its chokepoint with `measureOperation(kind, detail, run)`, adding a kind to
`OperationKind` only for a new family. A new frontend trigger of such work passes its own
`RequestCause` rather than reusing another trigger's name.

Focused coverage: `test/stability.test.ts` (stream pressure, closures, lag, browser
capture), `test/diagnostics.test.ts` (counters, ring bounds, payload shape),
`test/operations.test.ts` (attribution, cause and origin validation, anomaly parsing, slow,
burst, and fan-out reports), `test/performance.test.ts` (windowed summary, latency buckets,
key overflow), and the `attributes Pi processes and RPCs to the forwarded
request origin` case in `test/manager.integration.test.ts`.
