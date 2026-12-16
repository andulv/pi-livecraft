# Browser 1E — discovery and polling

2026-12-16, baseline `8b61d28d`, Node 22.23.4, local Chromium via Playwright CLI.

## Why change this

Of the last 5,500 local app log records inspected before 1E, 664 backend performance summaries included browser activity attributed to `browser:*`. They included 6,702 scoped session-list GETs and 6,559 CLI discovery operations attributed to those GETs. The 120 most recent matching summaries alone contained 1,356 such GETs and 1,353 list operations (~434 seconds summed operation duration, not CPU). These are selected historical windows, not a continuous trace. The logs do not report title RPC counts or whether two inventories were identical.

## Isolated comparison

Use the `test/browser-pane.browser.test.mjs` fixture with a temporary workspace, isolated backend and Vite, one CLI browser and two tabs (tally page plus pane). In a temporary probe, count calls at `BrowserService.#readListing()` and `page.title()` in the backend and count session and tab GETs at the fixture's `fetch`. Compare each response to the preceding one of the same kind within the phase, retaining only change counts. No production logging added. After initial listing, wait 18 s in the full list, select the target, wait for the live image, then wait 18 s with the picker closed. Exclude setup and selection. One run per revision; CLI command overhead and poll boundaries introduce timing variation. The backend count spans the CLI reporting boundary too, so title calls need not equal twice the client request count.

| Phase | Session GETs | Tab GETs | CLI lists | Title RPCs |
|---|---:|---:|---:|---:|
| Full list, before | 3 | 1 | 3 | 2 |
| Full list, after | 2 | 1 | 2 | 2 |
| Live viewer, before | 3 | 6 | 3 | 14 |
| Live viewer, after | 0 | 0 | 0 | 0 |

No differing repeat responses were observed. Initial discovery still cost one CLI list and two titles per run. The fixture does not establish how often real users change their inventories or a speedup for the entire application.

## Decision and checks

The existing viewer socket already reports page closure. Let it replace the viewer's reconciliation reads while healthy; do not introduce a second event channel, a filesystem watcher or permanent new backend work. Keep polling when the socket cannot report closure. The open picker still reads independently, so a newly opened agent tab is discoverable without interrupting the view. Stable session lists now wait up to 15 s between completed reads instead of 5 s. This trades automatic freshness for fewer CLI launches. Explicit refresh still works within the shared five-second discovery cache. No change to the Processes panel's user-selected interval or workspace authorization.

- `LIVECRAFT_BROWSER_TEST=1 npm test -- test/browser-pane.browser.test.mjs` checks no viewer inventory GET across both old deadlines, new-tab selection from the picker, and fallback to the first page after an external close.
- `npm test -- test/browser-inventory.test.ts test/browser-service.test.ts test/api-dedupe.test.ts` checks the stable-list cadence and reset, page membership changes inside the title cache TTL, sharing and timeout recovery.
