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
