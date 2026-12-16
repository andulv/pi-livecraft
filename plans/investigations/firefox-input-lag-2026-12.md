# Firefox input lag, 2026-12-12

Investigation at `1fe24a70`, not an implementation plan. The local app log confirms waits of tens of seconds. **The selected tab receiving a busy stream is not a necessary condition.** The strongest lead is loss of responsiveness over the lifetime of a page, sometimes during wider machine or browser slowdown. The logs do not tell us whether those seconds are spent waiting for dispatch, running handlers, or waiting for paint. Do not start a React rewrite on this evidence.

**Follow-up, 2026-12-16:** The incident data below predates the current [conversation window](/src/features/conversation/README.md)
and [client and viewer counters](/server/features/app-log/README.md). It does not establish a
cause or describe current latency. Use the [performance guide](/docs/PERFORMANCE.md) for
the current measurement procedure.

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

### Limits of the incident logs

The old client summaries only covered slow Event Timing entries (≥200 ms) or long tasks.
Multiple events could share one paint. There was no denominator of healthy minutes or
keystrokes, and the measured Firefox build lacked Long Tasks. `msgs` counted history plus
live messages, not mounted rows; `events` counted manager callbacks, not selected deltas
or viewer traffic. `dom` was sampled for the document, not at input time. Timestamps were
server receipt times, without exact window boundaries, browser family or build mode.

## What was the backend doing?

For each report, take backend `performance-summary` windows intersecting the preceding 60 seconds by `t` and `windowMs`. Require at least 55 seconds of overlap and take the largest `loopMaxMs` across those whole summaries. This is coarse context across **all** pages, not a request trace. A late POST, early drain or delayed timer can misalign the windows.

- Of 77 covered ≥5 s reports, 62 had a backend maximum under 200 ms; the largest was 1,205 ms. For 12 covered ≥10 s reports the largest was 219 ms. The summaries bracketing the 21.856 s case peaked at 72.4 and 97.4 ms. A stalled backend event loop is a poor explanation for local character echo.
- At 21:11:40 the same page reported a 12 s delay. At 21:11:10 it had reported `browser/workspaces` pending for 15 s, with one terminal socket and no frame socket. The backend minute ending 21:11:37 had no recorded manager broadcasts or Git operations but had nine global browser inventory requests (max 8.17 s), ten Pi process reads and nine agent scans. The loop peaked at 74.9 ms. Long asynchronous waits are real; they do not by themselves block typing. Inventory requests came from the **Processes and sessions** panel, not necessarily an open Browser viewer.
- Across the period, backend summaries counted 332,961 Git operations (mean 26 ms), 43,182 `git:tool-end` requests and 54,044 browser discovery operations (mean 569 ms). There were 2,762 Git burst markers and 5,656 slow browser list operations. These are historical totals across revisions and tabs, not current per-tab rates. The browser cache changed during this period. Slow discovery coincided with the dominant incident, but outside that page only six of 39 covered ≥5 s reports overlapped a Pi process read. The process panel is not required for the symptom.
- The incident logs predate terminal byte and parser counters. A connected terminal is not evidence of heavy output. Neither terminal rendering nor host contention can be cleared or blamed from this log.

## What remains to verify

Capture an affected production Firefox page **before reloading**. Include the content
process, main thread, JS stacks, layout, GC/CC and compositor in Firefox Profiler.
Note the time, visible panels and other tabs. Keep recordings local; they may contain
sensitive page data. Compare with the same session freshly opened to distinguish page
lifetime from session size.

Use the worst timed composer key's queue, handler and approximate paint breakdown.
Change one factor at a time: pause Processes auto-refresh, disconnect a busy viewer,
then compare with sibling tabs idle. Correlate with the current stream, viewer, DOM
and backend counters. The original log cannot answer those questions retroactively.
