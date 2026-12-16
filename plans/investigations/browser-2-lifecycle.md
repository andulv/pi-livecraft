# Browser lifecycle latency

Run `npm run --silent bench:browser:lifecycle` with installed Chrome and Playwright CLI.
The probe builds production components, starts a loopback backend without a manager, and
uses separate temporary CLI workspaces for the viewer and two target browsers. Only those
randomly named sessions are closed. Run sequentially, not alongside other benchmarks.

The list starts at navigation, actions at DOM click, and completion is sampled on animation
frames (roughly 17 ms resolution). Selection requires a **new**, decoded, visible image and
enabled viewport control. The picker must list all expected tabs. The first picker after a
5.2 s idle period exercises expired discovery. Closing a browser measures row removal after
confirmation, not process exit. Processes measures the real panel data hook with live browser
discovery and fixed 100 ms Pi / 1,000 ms agent responses, not host scans or panel paint.
This isolates waiting between sources. No full-app, long-lived Firefox or Pi load is simulated.

## Control: 3a7ac6fb

Three local runs on 2026-12-16, milliseconds in run order:

| Action | Control |
|---|---|
| Empty workspace list, cold | 641 / 464 / 640 |
| First browser → frame | 3130 / 1965 / 2730 |
| Warm picker, one tab | 33 / 21 / 40 |
| New tab → frame | 1249 / 694 / 1126 |
| Switch tabs | 65 / 49 / 65 |
| Expired picker | 383 / 366 / 383 |
| Second browser → frame | 2583 / 1716 / 1816 |
| Switch browsers | 65 / 49 / 66 |
| Close viewed tab → remaining page | 3082 / 3066 / 3081 |
| Close first of two browsers | 833 / 782 / 999 |
| Close last browser | 1517 / 1250 / 1200 |
| Processes: browsers, Pi and agent scan all published together | 1052 / 1067 / 1057 |

The HTTP and UI timings answer different questions. In the December 12–16 log sample,
three tab-close requests averaged 47 ms, yet the fixture consistently waited a full 3 s
recovery interval. The viewer received `stopped` **before** Playwright removed the page,
so the immediate reconciliation could still include the closed tab. In the latest backend
run through 22:35 local time, 223 pane list requests averaged 910 ms and accounted for 177
CLI listings averaging 1,036 ms. Four browser creates averaged 2,734 ms, of which the `open`
operation averaged 1,417 ms. These are sums divided by operation counts, not CPU costs.

## Matched lifecycle comparison

The first uncontrolled follow-up suggested a possible launch slowdown (first browser
median 2,997 → 3,829 ms; second 2,597 → 3,049 ms). To separate host variation from
viewer latency the probe now reports Resource Timing for the creation POST, time from
response end to first usable image and that POST's existing operation-ledger entries.
It takes one diagnostics snapshot per browser phase **after** all timed interactions.

Rebuilt both variants in separate temporary directories with the same installed
dependencies and instrumented benchmark. Control: `b65b0ba3` (benchmark only). Final:
`e0620a96` (scoped observers and page lifecycle), `9df7bb5a` (selection and inventories),
`1f882498` (independent panel publication) and the close-cache change recorded here.
Run order: control, final, final, control, control, final. Medians of three per variant,
milliseconds. Differences of a single animation frame are not reliable speedups.

| Action | Control | Final |
|---|---:|---:|
| Cold empty workspace | 654 | 698 |
| First browser → frame | 3080 | 2996 |
| Warm picker, one tab | 39 | 38 |
| New tab → frame | 876 | 594 |
| Warm picker, two tabs | 18 | 33 |
| Switch tabs | 48 | 48 |
| Expired discovery → connected browser's two tabs | 417 | 33 |
| Second browser → frame | 2150 | 2233 |
| Picker, two browsers and three tabs | 34 | 33 |
| Switch browsers | 66 | 49 |
| Close viewed tab → remaining page | 3065 | 98 |
| Close first of two browsers | 816 | 649 |
| Close last browser | 1050 | 599 |
| Processes: browser result | 1050 | 51 |
| Processes: Pi result | 1050 | 151 |
| Processes: scan result | 1050 | 1051 |

- **Tabs:** check existing membership immediately around `tab-new`, not after a mandatory
  250 ms sleep. Notify on actual tab close, not before it. A failed close leaves the viewer
  connected. The active browser stays first in the picker and can serve tabs while other
  browsers are still being discovered. The 33 ms figure is **not** a full cold discovery.
  The Chromium pane regression test holds both discovery and subsequent title reads open
  while switching. Warm switching was already fast; the win is removing the slow dependency.
- **Browser close:** remove a row on success, then reconcile. A confirmed close subtracts
  that descriptor from the existing sample without extending its lifetime. A concurrent
  refresh invalidates that shortcut. This avoids a fresh CLI process between consecutive
  closes within the original five seconds.
- **Processes:** no extra scans. Independent publication removes the artificial wait for
  sibling reads but does not accelerate the scan. Pi membership is still required before
  classifying subprocesses. The probe times hook publication, not rendering a large table.

### Launch and discovery limits

Across all six launches per variant, **mean** click-to-frame was 2,615 → 2,659 ms.
The request took 2,523 → 2,578 ms and response-to-frame 92 → 82 ms. Mean operation
times per launch: two listings combined 1,115 → 1,213 ms, CLI open 1,196 → 1,181 ms,
connection 194 → 173 ms, title sample 7 → 0 ms. No demonstrated launch or cold-list
speedup. The initial slowdown did not reproduce consistently; these small samples are
not an equivalence test.

Compared five alternating pairs of installed `playwright-cli list --all --json` vs
`list --json` (median 1,445 vs 1,360 ms in a separate, busier period). The workspace
form returns browser metadata, not the endpoint and matching library. `open --json`
also lacks them. Only the installation-wide listing supplied both in a disposable
session. Keep discovery shared and the fresh pre-launch check: replacing a same-name
session loses its tabs. Do not infer endpoints from private CLI files. No new background
watcher, inventory poll or telemetry timer was added.
