# Performance

The one place for what is measured, what is in place, what is open, and what is only suspected
about Livecraft's performance. Contracts stay with their owners: [data flow](/docs/DATA-FLOW.md)
for server reads and their budgets, [diagnostics](/server/features/diagnostics/README.md) and the
[app log](/server/features/app-log/README.md) for telemetry, and the
[conversation](/src/features/conversation/README.md) for rendering rules. Every number is dated;
re-measure before acting on one that is more than a month old.

## Rules of evidence

- Measure in the browser the person uses, on the build they run. Agents test in Chromium on the
  production build, which reproduces neither Firefox nor the development build.
- Read `pi-livecraft-app.log` first. It answers which layer, which browser family, and how large.
- Separate *busy now* from *grown large*. A freeze that appears only after hours is state, not
  load, and minutes that freeze are no busier than minutes that do not.
- Change one thing, then re-measure on the same page without reloading it.

## Where the cost is

Measured 2026-11-12 from 14 days of the app log and live `/proc` samples.

| Layer | Cost | Source |
|---|---|---|
| Pi, both IPC hops, and the manager | `get_state` 4.5 ms mean round trip (n = 10,333), `get_entries` 16.3 ms; manager 0.3 % of a core | `performance-summary`, `/proc` |
| Backend | event-loop delay p50 10 ms per 10 s window; 1.1 % of a core | `event-loop-lag`, `/proc` |
| Browser main thread | 76–102 % of a core while streams rendered into a 714-message conversation; input delays of 15–29 s | `client-performance` (Firefox) |

The server chain costs about two orders of magnitude less than the browser. Performance work
belongs in the browser until a measurement says otherwise.

## In place

- **History is a sliding window.** Following trims stored history in batches above 100 messages.
  Reading loads both ways near the edges and trims above 200, protecting visible and focused
  rows. Outline jumps mount context around the target. Mounted rows use their actual
  layout heights to keep that scroll stable ([conversation](/src/features/conversation/README.md)).
  The initial implementation, which also skipped offscreen layout, was measured 2026-11-27 in
  Firefox 156 on the production build, 11.4 MB session: 541 → 37 mounted messages,
  48,109 → 3,129 elements, about 230 MB per tab.
- **Streamed text and tools publish locally** to the conversation, not through root React state.
  Scheduled publications are spaced 100 ms apart; message boundaries can flush immediately.
  The rail reads IDs and results, not partial outputs, unless analysis is open. Automatic
  snapshots are deferred while hidden, and a warm snapshot is a delta
  behind an entry cursor ([conversation](/src/features/conversation/README.md),
  [data flow](/docs/DATA-FLOW.md)).
- **Event streams are WebSockets, and their deltas are scoped.** No long-lived stream holds one of
  the browser's six HTTP/1.1 connections per origin, so any number of tabs loads and requests never
  queue behind streams. Only visible tabs subscribe to selected-session output. Every tab receives lifecycle events for
  all sessions (`server/event-scope.ts`); with several sessions working, that is most of what Pi
  emits.
- **A production daily driver and a separate development instance** are scripted: `npm start`
  builds once and serves the app without the Vite dev server, and `npm run dev:second` runs an
  independent instance on other ports with its own app log.
- **Development React timings are drained in batches.** React's Components and Scheduler tracks
  leave User Timing measures in the page, including changed-prop details. In the Firefox 158
  development fixture (2026-12-14), 36 two-message updates grew the timeline from 11 to 383
  entries. With [the observer](/src/features/diagnostics/react-measures.ts), the same samples
  were 11 → 134 → 0 → 126. This proves retention, not the cause of multi-second pauses.
  Measures are cleared by React track name after 256 entries; there is no production observer.
- **Session images are content-addressed references.** Pi supplies a base64 image once; the
  backend stores and deduplicates its decoded bytes, pins images still referenced by a retained
  history, and sends only a hash in snapshots and events. The browser lazy-loads an image only when
  it enters the viewport. A 28.3 MB catherder-dev session with 91 screenshots carries 21 MB of image
  data outside every full snapshot; the tab and Pi session no longer download/parse it repeatedly.
- **Full and delta snapshots use gzip when accepted.** Small deltas stay on the plain JSON path;
  64 KiB and above compress asynchronously off the event loop. The externalized 7.56 MiB
  catherder snapshot compressed to 3.0 MiB (60.3%) in 131 ms; the browser decompresses it.

- **Every expensive server operation is measured** at its chokepoint and attributed to the trigger
  that caused it ([diagnostics](/server/features/diagnostics/README.md)).
- **Each tab reports** its event volume, mounted size, hidden time, and worst input-to-paint delay
  for every active minute ([app log](/server/features/app-log/README.md)).
- **Browser and terminal viewers use WebSockets** with bounded buffers and one outstanding frame
  credit per viewer ([browser](/server/features/browser/README.md),
  [terminal](/server/features/terminal/README.md)).

## Open issues

Ranked by expected effect. None has an owner or a date.

1. **Long-lived pages still need verification in Firefox.** The [December input-lag investigation](/plans/investigations/firefox-input-lag-2026-12.md)
   found multi-second delays even without a busy selected stream. Ordinary stream frames no
   longer update the application root. On 2026-12-13 a Firefox 161 development page grew from
   40 to 389 mounted rows; its worst composer key spent 4,199 ms queued. Verify the new
   sliding window over a comparable session. Stalls also occurred on a small page, so bounded
   history is not proof that the underlying browser pauses are gone.
2. **Cold opens of large sessions still read all entries from Pi.** This protocol has no backward
   pagination command, so the backend reads the whole entry set once after a cold start and caches
   it. The catherder session was 29.9 MB on disk; with images externalized it sent a 7.65 MiB JSON
   snapshot (3.06 MiB gzip) in 12.7 s cold and a 19 KiB delta in 11 ms warm. A recent-window
   change would hide the browser cost but not Pi's cold read, so it is not the next fix.
   `pi-livecraft` now starts the production build to keep this cold read rare.
3. **Event streams dropped for an unknown reason** while they were SSE (2026-10-01 analysis). Of 817 drops, 815 were not
   backend restarts; 256 ended the stream in more than one tab at once; recovery took a median of
   1.0 s and a p99 of 11 s. Each drop costs every tab a reconciliation snapshot. The shared-browser
   theory was neither confirmed nor rejected. The stream has been a WebSocket since 2026-11-28;
   whether drops continue is not yet known.
4. **Session-file scanning.** `childSessionUsage` re-reads a sub-agent child's whole file for its
   usage, the tail scan walks to its chunk limit on unrenamed children, and `list-recent` reached
   13 s in the week ending 2026-11-12; the largest workspace folder now holds 1,104 session
   files. The metadata cache makes an unchanged rescan cheap; whatever grew since the last scan is
   still read in full.
5. **Tool output is one element per syntax token.** A 541-message session was 48,109 elements. One
   message holding hundreds of tool calls mounts as a single unit. The images themselves no longer
   repeat in snapshots, but code highlighting still creates thousands of syntax-token spans.
6. **One backend event loop** serves the HTTP API, the event streams, the screencast relay (one base64 decode per
   frame, [paced near 12 fps passive or 24 fps during responsive interaction](/plans/investigations/browser-1d-capture.md)), terminal I/O, and session scans. Windows with a worst delay of
   1.5–2.9 s were recorded on 2026-11-27.
7. **Firefox lacks Long Tasks in the measured build.** Use `page-start` capabilities, visible
   timer drift and the worst composer key's queue/handler/paint breakdown instead. Healthy
   key and stream windows are included. See the [app log](/server/features/app-log/README.md).
8. **`npm run dev` is still the development entry point.** It deliberately runs Vite with
   `StrictMode` and costs 3.7 times the production build under the same stream (2026-11-27,
   Firefox). `pi-livecraft` now runs the production build; use `pi-livecraft --dev` only while
   developing Livecraft, or `npm run dev:second` beside daily use.
9. **The browser tab inventory can stall or churn.** A busy or dialog-blocked page never answers
   the `title()` RPC; that wait is now bounded at two seconds, so one hung tab no longer freezes
   the inventory (the shared sample used to stay pending forever and show "Loading tabs…"
   indefinitely). Discovery now caches for five seconds, covering the next three-second poll
   instead of spawning another `playwright-cli list` (~0.5 s in the 2026-12-11 sample).
   Failed attaches have a ten-second retry cooldown. Shared inventory GETs time out after
   20 seconds. [Viewer socket status replaces redundant polls](/plans/investigations/browser-1e-inventory.md);
   stable lists back off to 15 seconds. The tab picker intentionally reads on open to
   discover changes made by agents; active inventory surfaces still require CLI discovery.

## Suspected, not proven

- **A slow rise in retained memory per tool call.** A fresh tab gained about 1.3 MB per tool call
  in a sawtooth that fell 150–215 MB at each collection, on a floor that kept rising (509 → 744 MB
  over 222 calls). Whether the rise is allocator retention or a true leak needs a heap snapshot
  before and after, taken in the failing tab.
- **The point at which Firefox packs same-site tabs into one process.** Five windows each had their
  own main thread; twelve were packed three to a thread, and blocking one froze its two room-mates
  for the full 1.5 s. The threshold in between is unknown.

## Ruled out

- **Screenshots as the cause of multi-gigabyte tabs.** Cycling all 1,957 through one document
  peaked at 844 MB, after which Firefox evicted down to about 0.5 GB. Firefox does keep an image in
  memory after its element leaves the DOM, so images add to a large tab until that budget is hit.
- **A leak of one object per event** in application state, console output, or viewer blob URLs.
  Audited 2026-11-27: none.
- **Self-sustaining work in an idle tab.** A tab at 76–102 % main thread while streams arrived fell
  to 2 % when they stopped.
- **Kernel memory pressure as the primary cause.** Memory-pressure stalls were negligible over a
  13-hour boot (2026-11-27). Swap did reach 4–5 GB that evening while one tab held 7 GB, with
  investigation processes also running.

## Environment facts

- **Firefox 156**: no Long Tasks API (Bugzilla 1348405); event timing is supported and its
  `duration` is trustworthy (16–32 ms on a healthy tab); same-site tabs share content processes;
  six HTTP/1.1 connections per origin, which no long-lived stream uses; a WebSocket that ends
  without a close frame counts as a failed connection, and later connections to the host wait
  about 1.5 times longer per failure across all tabs (`network.websocket.delay-failed-reconnects`;
  8 tabs: 4.6–5.7 s to reconnect instead of 0.53 s); `content-visibility: auto` supported.
- **Development build**: `StrictMode` and development React. Any number meant to describe
  production needs `npm run build` and the backend's own port.
- **Memory per element**: about 15 KB of Firefox content-process memory per conversation element,
  on top of roughly 120 MB for an empty tab.

## Measuring

For browser capture, input and frame delivery see the [browser baseline and commands](/plans/investigations/browser-1a-baseline.md).
Compare per-page capture with per-viewer sends and ACKs, then client decode and host responsiveness.
A large frame gap on a static page is not evidence of a stall.

For embedded terminal load, run `npm run --silent bench:terminal` and compare with the
[1A baseline and production comparison protocol](/plans/investigations/terminal-1a-baseline.md).
Correlate `terminal-activity` with `performance-summary` and the same tab's `client-performance`
by overlapping time windows. PTY bytes count raw input to the relay once; socket bytes include
encoding and fan-out; xterm completion measures parsing, not display. See the
[metric definitions](/server/features/terminal/README.md#observability).

1. **Start with the log.** Join by `view` to `page-start`; zero long tasks alone does not identify Firefox. Per view, tab age,
   `dom`, `messages` (formerly `msgs`), `events`, `hiddenMs`, and `worstInteractionMs` answer how large, how busy, and how
   laggy; `event-loop-lag`, `slow-snapshot`, and `sse-drop` answer what the
   server was doing.
2. **Reproduce in the person's browser and build**, with at least as many tabs as they keep. Use
   the production build for any before-and-after comparison.
3. **Split an input delay** into queue, processing, and presentation with `PerformanceEventTiming`
   (`processingStart`, `processingEnd`) and a main-thread availability probe. `duration` alone
   conflates them.
4. **Watch content-process memory per tool call.** A sawtooth is garbage; a rising floor is
   retention.
5. **Inside the heap**, the person at the machine must capture `about:memory` or a Firefox Profiler
   recording. A running instance cannot be attached to.

Pitfalls: `longTasks=0` in Firefox does not mean no jank; hidden tabs throttle timers and defer
paints; a probe that requests animation frames keeps a quiet page repainting and hides its real
behaviour; and a development build never stands in for a production one.

## Targets and baselines

- Targets (set 2026-09): main thread blocked while streaming below 15 %; no long task above 300 ms.
- Production baseline, 2026-10-04, Chromium, 286-message session: 0.5 % blocked, 74 ms longest task.
- Firefox 156, development build, fresh tab of 22,000 elements, 73 tool calls in 66 s (2026-11-27):
  6–16 % busy, longest block 70 ms, keystrokes answered within 56 ms.
- Regression floor: the elements a conversation mounts must not grow with the length of the session.

The investigations this page replaces (large snapshots, connection stability, session-scan reads,
streaming-jank attribution, and the 2026-09 performance plan) are in the Git history of this file.
