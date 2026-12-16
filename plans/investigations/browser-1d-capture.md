# Browser 1D — adaptive Chrome capture

2026-12-16, Linux i7-1355U, Node 22.23.4, local Chrome via Playwright CLI. Baseline code `e756a412`.

## Decision

Keep JPEG quality 60 and the passive 85 ms Chrome credit interval. Shorten to 42 ms for 300 ms after input from a viewer keeping up. This roughly doubles the frame rate while interacting, not while watching. The window covers the fixture's click sequences and a short scroll tail; it is not a measured optimum. A static page still has no periodic capture job. [Protocol and limits](/server/features/browser/README.md).

Fixed 34 ms cost more CPU and bandwidth for little additional desktop click response benefit over 42 ms. Lower quality reduced bytes but was not evaluated for text legibility. Neither is a good default on this evidence. The boost costs real CPU and raises median key-to-animation latency in this fixture. Recheck with long conversations, concurrent terminals, multiple visible pages and Firefox before increasing it further.

## Method

- Run `npm run --silent bench:browser:live` or add `-- --mobile`. The [1A fixture](browser-1a-baseline.md) now varies the pause after each decoded response (95 + 47i modulo 130 ms, with modulo applied to the product) to avoid locking clicks to a credit interval. It lets animation continue for two seconds after the interaction phase, measuring passive FPS over the last second. No restart or change of target when pacing changes.
- For fixed controls use the same updated evals with `browser-session.ts` and `viewer-socket.ts` from `e756a412`. Substitute only the CDP ACK interval (85, 42 or 34 ms) and, for the quality check, JPEG quality 45 instead of 60. This was done in memory, not via a production switch. Three desktop runs per main condition, two for quality 45; rotate fixed controls, then run adaptive. No parallel workloads intentionally added. Do not compare absolute latency to the older constant 150 ms probe.
- Each run measures 12 click-to-decoded-pixel responses and 32 sibling keydown-to-next-animation callbacks per phase. Percentiles pooled by nearest rank; other columns are means of run values. Key latency is not physical keyboard delay or paint. Incoming JPEG MiB/s is for the interaction phase only. Node CPU % = process CPU / wall time over the CLI probe including static, interaction and passive phases, excluding Chrome and setup. Viewer busy % = Chrome CDP `TaskDuration` delta / wall time over interaction and passive phases. Neither measures total machine CPU. Loop p95 uses a 10 ms probe.

## Desktop 1280×720

| Policy | Active / passive FPS | Click p50 / p95 ms | Active MiB/s | Node CPU % of a core | Viewer busy % | Loop p95 ms | Animated typing p50 / p95 ms |
|---|---:|---:|---:|---:|---:|---:|---:|
| 85 ms | 12.28 / 10.00 | 64.9 / 123.5 | 2.43 | 9.73 | 6.49 | 10.64 | 1.5 / 14.9 |
| 42 ms | 24.02 / 19.00 | 52.6 / 86.5 | 4.74 | 16.75 | 10.06 | 10.76 | 4.6 / 15.5 |
| 34 ms | 29.48 / 23.00 | 56.7 / 82.9 | 5.82 | 19.49 | 11.84 | 11.10 | 6.4 / 15.8 |
| 42 ms, Q45 | 24.05 / 19.50 | 53.7 / 70.4 | 4.11 | 14.16 | 10.05 | 10.70 | 5.2 / 15.4 |
| Adaptive | 23.84 / 10.66 | 56.3 / 79.6 | 4.72 | 12.55 | 8.68 | 10.75 | 4.9 / 15.3 |

The passive sample is a short window on a looping text animation, not an exact rate cap. At 390×844 mobile scale, one check per policy gave 12.38 / 24.33 / 29.75 / 24.20 active FPS for 85 / 42 / 34 ms / adaptive. Adaptive and baseline both returned 11 passive FPS. Adaptive click p95 was 56.9 ms versus 93.3 ms at baseline. These single runs are checks, not estimates of typical mobile performance.

## Isolated Composer check

In a separate temporary Vite production build, replace the probe textarea with Livecraft's `Composer` in a 680 px section alongside a 700 px image. Use `App.css`, an empty synthetic session, `running: true`, draft persistence off and no submission. Three runs per policy in A/B, B/A, A/B order. Each retained all 64 test characters and recorded 65 Composer commits. This exercises real React input handling, not the whole app or a streaming Pi session.

| Policy | Active / passive FPS | Click p50 / p95 ms | Animated key p50 / p95 ms | Static key p95 ms | Node CPU % | Viewer busy % |
|---|---:|---:|---:|---:|---:|---:|
| 85 ms | 12.26 / 10.33 | 66.7 / 106.8 | 1.3 / 15.7 | 15.3 | 8.75 | 6.15 |
| Adaptive | 23.83 / 10.33 | 55.0 / 82.4 | 4.6 / 15.8 | 14.8 | 12.24 | 8.40 |

Across these fixtures there were no ACK timeouts, superseded frames, discarded inputs, decode failures, reconnects or capture restarts. They used one viewer; slow and overlapping viewers are covered separately by the socket and service tests. In actual use compare `browser-activity`, `performance-summary`, `event-loop-lag` and `client-performance` over matched workloads. Minute-level aggregate FPS alone cannot distinguish passive time, static pixels or multiple pages.
