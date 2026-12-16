# Performance

Start with the symptom and the affected process. The Browser pane, embedded Terminal and
conversation have separate WebSockets, but still share the backend event loop and the
Livecraft tab's main thread. A separate connection does not isolate CPU or memory use.
See [architecture](ARCHITECTURE.md) for ownership and [data flow](DATA-FLOW.md) for read budgets.

## What runs where

| Workload | Backend | Livecraft tab |
|---|---|---|
| Conversation | The manager owns Pi. The backend scopes stream deltas to the selected session, retains history for cursor reads, serves images by hash and compresses large snapshots when accepted. | [Conversation rendering](/src/features/conversation/README.md) publishes locally, normally 100 ms apart. Message boundaries can flush immediately. Following trims history above 100 stored messages; reading trims above 200, protecting visible and focused rows. |
| Browser | One CDP screencast per viewed page, shared by all viewers. Chrome credits target ~12 fps, briefly ~24 fps after qualifying input. Capture stops with the last viewer. | Each viewer decodes JPEG Blobs directly in an image. It acknowledges a successful current decode, not paint. While waiting, the server keeps only the newest pending frame **for that viewer**. Offline input is discarded. |
| Embedded Terminal | One PTY, replay ring and headless mirror per shell. Live output is encoded once for all viewers, never for an unwatched shell. The mirror still parses unwatched output. | Each viewer passes binary bytes to xterm and resumes by cumulative byte offset. Ordered output is not superseded. Mirror backlog or a congested viewer can pause the shared PTY. Up to 64 pending input/resize messages survive a reconnect. |

Browser and Terminal have different flow control. Browser's per-viewer decode credit is
separate from Chrome's page-wide capture pacing. Terminal has **no decode ACK**. Its binary
output requires matching frontend and backend versions. Closing a viewer is not a backend
restart: CLI browsers and Pi survive a backend restart, embedded shell processes do not.

- [Browser capture, pacing and delivery](/server/features/browser/README.md) · [viewer lifecycle and polling](/src/features/browser/README.md)
- [Terminal binary format, mirror and pressure](/server/features/terminal/README.md) · [viewer lifecycle](/src/features/terminal/README.md)

## Diagnose a slowdown

1. **Identify the workload.** In `pi-livecraft-app.log`, join client entries by `view` to
   `page-start`. Record build, browser, tab age, visible windows, selected surfaces and
   session size. Compare the same workload in the affected browser. A Chromium fixture
   cannot establish Firefox behavior. `npm start` builds and serves production; `npm run dev`
   uses Vite and development React. Do not restart a working backend just to take a sample.
2. **Match overlapping windows.** [Diagnostics](/server/features/diagnostics/README.md#stability-monitor)
   retains 60 ten-second windows in `GET /api/diagnostics`. Compare `browser-activity`,
   `terminal-activity` and backend `performance-summary` with each tab's `client-performance`.
   Use the reported duration, not an assumed minute. A window can end when the tab hides.
   Viewer-only work can produce reports without HTTP traffic. See the [log schema](/server/features/app-log/README.md).
3. **Separate input delay from server work.** For the same worst timed composer key compare
   `queueMs`, `handlerMs` and approximate `paintMs`. Fast keys may not produce Event Timing
   entries. Check visible timer drift, mounted rows and DOM size. Zero long tasks is not
   proof of responsiveness when the browser lacks that API. Compare backend CPU, memory,
   `event-loop-lag` (window maximum ≥200 ms), request causes and operation counts.
4. **Change one factor at a time.** Compare closed, idle and busy viewers, then a second
   visible viewer. Keep conversation, viewport, stream workload and build fixed. Capture a
   long-lived failing tab before reloading. A continuous animation-frame probe can itself
   keep an idle page repainting.

| Symptom | Signals to compare |
|---|---|
| Browser feels slow | Compare captured frames and bytes **per page** with sends and ACKs **across viewers**, pending replacements, timeouts and client decode results. Aggregate capture FPS is not a per-viewer target. Static pages can have long frame gaps. |
| Browser discovery is busy | Split `browser:list`, `browser:tabs`, `browser:inventory-tabs` and `processes:browser-list` requests from actual `browser-sessions:list` CLI operations. A confirmed live viewer needs no inventory polling; the open picker and Processes panel have separate triggers. |
| Terminal lags | Compare raw PTY bytes, live encodes, fan-out bytes, mirror/socket backlog and paused time. Client pending bytes measure work awaiting xterm parser callbacks, not visible paint. |
| A tab reconnects or stalls | Check stream closures, recovery snapshots and HTTP stalls separately. `sse-` log names are retained for continuity; all current long-lived streams use WebSockets. |

## Reproduce and interpret the measurements

Run these from the repository root. The commands emit JSON. The live benchmark requires
installed Chrome and `playwright-cli`; it creates and closes its own named browsers.

| Command | What it tests |
|---|---|
| `npm run --silent bench:terminal` | Synthetic PTY output through mirror drain and socket doubles, with and without counters. No real shell, network or frontend. |
| `npm run --silent bench:browser` | Synthetic frame fan-out, slow-viewer replacement and bounded input. No CDP or decoder. |
| `npm run --silent bench:browser:live` | Local Chromium capture, WebSocket delivery, decoded click response, typing probe and passive tail. Append `-- --mobile` for mobile emulation. The normal probe uses a sibling textarea, not the full application. |
| `npm run --silent bench:browser:lifecycle` | [Browser lifecycle and Processes probe](/plans/investigations/browser-2-lifecycle.md) with two temporary target browsers, a separate viewer, and simulated Pi and agent read delays. |

Dated results are comparisons on one host, not universal targets:

- **Terminal, 2026-12-15:** [binary output vs JSON](/plans/investigations/terminal-1a-baseline.md#binary-output-comparison--2026-12-15)
  reduced submitted payload by 25% and CPU per MiB with viewers. Event-loop p95 did not improve.
- **Browser, 2026-12-15:** the [renderer comparison](/plans/investigations/browser-1a-baseline.md#browser-1c--frame-decoding)
  favored direct Blobs over wrapping an ArrayBuffer. Canvas did not justify replacing the image.
- **Capture, 2026-12-16:** in the [isolated Composer check](/plans/investigations/browser-1d-capture.md#isolated-composer-check),
  interactive throughput rose from 12.26 to 23.83 fps and click-to-decoded-pixel p95 fell from
  106.8 to 82.4 ms. Median key delay and CPU rose; key p95 was 15.7 vs 15.8 ms.
- **Discovery, 2026-12-16:** the [18-second live-view check](/plans/investigations/browser-1e-inventory.md)
  went from nine inventory GETs and three CLI listings to zero of each with the picker closed.
  Stable lists trade freshness for fewer launches: the next automatic read can wait 15 seconds.

- **Lifecycle, 2026-12-16:** [paired Chromium runs](/plans/investigations/browser-2-lifecycle.md#matched-lifecycle-comparison)
  measured a median 3,065 → 98 ms to show the next page after closing a tab and
  417 → 33 ms for the active browser's tabs with expired discovery. Browser launch
  and cold discovery did not get measurably faster.

## Open questions

- **Combined host impact.** Measure concurrent Pi streaming, Terminal output and Browser
  interaction in the full production app. Use the [terminal workload and comparison protocol](/plans/investigations/terminal-1a-baseline.md#production-host-impact-comparison-not-measured-here).
  Separate package installation and process isolation are not implemented.
- **Long-lived Firefox tabs.** The [December incident data](/plans/investigations/firefox-input-lag-2026-12.md)
  showed multi-second pauses even without a busy selected stream. Verify the current history
  window and per-view diagnostics in a failing session. Compare main-thread work, layout,
  garbage collection and other tabs sharing a content process. Keep profiles local.
- **Cold reads and large individual messages.** A cold snapshot can still require all entries
  from Pi. A bounded row count does not bound syntax-highlighted spans or tools inside one
  message. Check `slow-snapshot`, the operation ledger and actual mounted DOM before changing
  the history window or attributing a stall to the viewer.

The existing streaming targets are less than 15% main-thread blocking and no long task over
300 ms where measurable. They are goals, not results from the viewer benchmarks.
