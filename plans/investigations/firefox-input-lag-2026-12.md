# Firefox input lag, 2026-12-12

Investigation at `1fe24a70`, not an implementation plan. The local app log confirms waits of tens of seconds. **The selected tab receiving a busy stream is not a necessary condition.** The strongest lead is loss of responsiveness over the lifetime of a page, sometimes during wider machine or browser slowdown. The logs do not tell us whether those seconds are spent waiting for dispatch, running handlers, or waiting for paint. Do not start a React rewrite on this evidence.

## Incidents after the November changes

`pi-livecraft-app.log`, 2026-12-01 00:00 to 2026-12-12 14:32 exclusive, local time (UTC+1). This is after history windowing, scoped event sockets and stream throttling landed, not a guarantee of which build any page loaded. The [previous investigation](../../docs/PERFORMANCE.md) is important context. The older `plans/investigations/streaming-jank-attribution.md` (at `b6c31314^`) measured six resizes and eight wheel scrolls in headless Chrome. Layout went from 110 to 1,080 ms total as the DOM grew. That was real, but it did not measure typing in a long-lived Firefox page.

| Worst event to next paint | Reports | Distinct page tokens | Zero manager events | At most 10 manager events | Under 3,000 elements at report |
|---|---:|---:|---:|---:|---:|
| All | 1,257 | 193 | 161 | 355 | 711 |
| ≥5 s | 80 | 18 | 15 | 33 | 27 |
| ≥10 s | 13 | 4 | 5 | 9 | 5 |

437 reports reached one second. Of the 80 at five seconds or more, 62 recorded zero hidden milliseconds, and nine across seven pages reported zero conversation messages. One page on December 11 contributed 38 of the 80 and nine of the 13 worst reports. These are clustered observations, not 80 independent incidents.

**Same page on December 11**, all rows with zero reported hidden time:

| Report time | Worst (ms) | Slow event entries | Manager events | Messages | DOM elements |
|---|---:|---:|---:|---:|---:|
| 19:58:11 | 352 | 3 | 5,432 | 420 | 4,437 |
| 21:11:40 | 12,000 | 93 | 0 | 576 | 6,811 |
| 21:17:46 | 13,992 | 94 | 3 | 576 | 6,855 |
| 21:18:52 | 12,160 | 125 | 0 | 576 | 6,819 |
| 22:17:51 | 8,800 | 15 | 25 | 672 | 9,143 |
| 22:23:51 | 21,856 | 126 | 3 | 676 | 2,538 |
| 22:26:27 | 18,280 | 10 | 0 | 683 | 2,654 |

A busy window could be relatively responsive. A much smaller DOM later did not restore responsiveness. No events delivered is not proof of no work: an already blocked thread may not drain its socket, other tabs may be busy, and HTTP responses and viewer sockets are not counted here.

**Age signal.** Use time since the first client record for each `view` as a lower bound on page age. Restrict to pages with no observed long task (Firefox-compatible, not a browser identification) and at least three reports on each side of one hour. In 12 of 14 pages the median reported worst delay rose. The median of those page medians went from 986 to 2,086 ms. Excluding the dominant page and reports with nonzero `hiddenMs`, seven pages still qualified and all seven worsened (1,100 to 1,984 ms). Age also tracks cumulative activity, session growth and changes in workload. This comparison does not establish retention, a leak or a one-hour threshold.

### What the counters really measure

- `src/features/diagnostics/useClientPerformanceLog.ts` observes Event Timing entries ≥200 ms, not just keys or composer interactions. Multiple entries can share one delayed paint. `client-performance.ts` emits only windows with slow entries or long tasks, including early drains on hide. There is no denominator of healthy minutes or keystrokes. Firefox has no Long Tasks API in the previously measured build. Zero long tasks does not mean the thread was idle.
- `src/App.tsx:760–771,1370–1372`: `msgs` is deferred history length **plus** live messages before reconciliation, not mounted rows. `events` counts manager callbacks for the page, not selected deltas, bytes, commits or viewer traffic. `dom` is the whole document when sampled, not at input. The log has the server receipt time, not the event time, browser family, build mode or exact window boundaries.

## What was the backend doing?

For each report, take backend `performance-summary` windows intersecting the preceding 60 seconds by `t` and `windowMs`. Require at least 55 seconds of overlap and take the largest `loopMaxMs` across those whole summaries. This is coarse context across **all** pages, not a request trace. A late POST, early drain or delayed timer can misalign the windows.

- Of 77 covered ≥5 s reports, 62 had a backend maximum under 200 ms; the largest was 1,205 ms. For 12 covered ≥10 s reports the largest was 219 ms. The summaries bracketing the 21.856 s case peaked at 72.4 and 97.4 ms. A stalled backend event loop is a poor explanation for local character echo.
- At 21:11:40 the same page reported a 12 s delay. At 21:11:10 it had reported `browser/workspaces` pending for 15 s, with one terminal socket and no frame socket. The backend minute ending 21:11:37 had no recorded manager broadcasts or Git operations but had nine global browser inventory requests (max 8.17 s), ten Pi process reads and nine agent scans. The loop peaked at 74.9 ms. Long asynchronous waits are real; they do not by themselves block typing. Inventory requests came from the **Processes and sessions** panel, not necessarily an open Browser viewer.
- Across the period, backend summaries counted 332,961 Git operations (mean 26 ms), 43,182 `git:tool-end` requests and 54,044 browser discovery operations (mean 569 ms). There were 2,762 Git burst markers and 5,656 slow browser list operations. These are historical totals across revisions and tabs, not current per-tab rates. The browser cache changed during this period. Slow discovery coincided with the dominant incident, but outside that page only six of 39 covered ≥5 s reports overlapped a Pi process read. The process panel is not required for the symptom.
- There is no corresponding terminal byte/write-time series. A connected terminal is not evidence of heavy output. Neither terminal rendering nor host contention can be cleared or blamed from this log.

## Where work can interfere with input

1. **Typing is local, but has no private main thread.** `Composer.tsx:281–342,563–579` sets local controlled state. `useWorkspaceSessions.ts:446–448` writes a ref, storage is debounced 400 ms, and `App.tsx:1992–2005` skips ordinary textarea keys. No server round trip or root state update is required per ordinary key. A busy main thread or delayed paint can still prevent echo. Firefox sharing a content process between tabs was demonstrated previously; the process assignment during these incidents is unknown.
2. **Throttling happens after per-event work.** `src/api.ts:268–272`, `useConversationRuntime.ts:138–164,371–465` and `tool-protocol.ts:100–142` parse, sequence and apply events, copy live arrays and scan executions before a scheduled flush. The scheduler uses a 100 ms timer, not an animation-frame gate. Message boundaries explicitly flush, and other state updates bypass it. `server/event-scope.ts` filters by selected session, not visibility. Hiding defers automatic snapshots, not this whole path. Of 1,341 visible-return reconciliations, 327 reported ≥1,000 hidden Pi events, including possible replay. One other page returning at 22:23:22 reported 18,532. That is work to test, not proof it blocked the affected page.
3. **Windowing bounds initial rows, not computation or lifetime growth.** `Conversation.tsx:230–359` rebuilds entries, failure/notice sets, visibility, tool indexes and optionally usage before slicing the display window. Changing live messages invalidates the predicate used by the history indexes, even with unchanged history. `message-reconciliation.ts` caches serialized match keys but still walks history. Older batches accumulate; `Conversation.tsx:447–481` reads scroll geometry before paint when following the tail. Measure layout separately from React execution.
4. **Unrelated panels can share a render.** `useConversationRuntime` is mounted in `App`. Deferred conversation props help, but root updates still reach the non-memoized `WorkspaceSidebar`. Tool completion copies a duration map; the failure badge scans on tool changes, though full analysis now runs only when open (`App.tsx:1770–1793`). Git refreshes can originate from other sessions' tool completions; a successful read replaces root workspace Git state (`App.tsx:912–942,1253–1254`). Browser discovery is shared and cached, but `useProcessPanelData.ts:81–146` schedules three reads on a fixed interval and waits for all three. A slow cycle can be superseded; identical in-flight GETs share a fetch. `TerminalView.tsx:135` decodes output and writes to the terminal outside the conversation scheduler.

**Scale check, not a Firefox profile.** Locally on Node 22.23.4, with stable synthetic history repeating user / assistant with one tool call / tool result, and one changing live assistant, timed the actual entry merge, failures, notices, visibility, tool indexes and usage helpers. After 50 warm-ups, 200 passes gave median 0.08 / 0.54 / 8.30 ms at 60 / 600 / 6,000 messages. This shows a scaling cost, not seconds of blocking at the observed sizes. It excludes React, DOM, large real payloads and other panels.

## Next experiment, in order

1. Capture **one affected production Firefox page before reload**. Use Firefox Profiler with the content process, main thread, JS stacks, layout, GC/CC and compositor activity. Include a few seconds of ordinary typing during the freeze and recovery, note local time and which panels and other tabs were active. Keep the recording local; it can contain sensitive page data. Compare with the same session freshly opened. A new page improving while the old one remains slow distinguishes page lifetime from session size better than switching sessions alone.
2. Add a bounded, content-free summary for the worst **composer key** per window, distinct from all events: `processingStart − startTime`, `processingEnd − processingStart`, and approximate residual to paint (`duration − (processingEnd − startTime)`, allowing for rounding). Record page age, build mode, browser capabilities, visibility across the event, window boundaries, a visible timer gap, mounted rows, active panels, manager bytes, terminal output bytes and frame counts. Include healthy typing windows. Never record key values, drafts, URLs or session identifiers.
3. In the same failing page change **one factor at a time**: stop Processes auto-refresh, then independently disconnect a busy viewer, then compare with other Livecraft tabs idle. Recheck the same typing task after each change. A large queue delay calls for main-thread stacks and sibling-process/host checks; long processing calls for the input handler and synchronous React commits; a large residual calls for layout, paint and compositor evidence. Correlate actual render counts and durations before deciding whether to isolate the stream from `App` or change the history work.
