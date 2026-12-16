# Browser 1A — capture, delivery and decoder baseline

2026-12-15, Linux i7-1355U, Node 22.23.4, installed Playwright CLI and Chrome, code in the commit introducing this file. No change to JPEG quality 60 or the 85 ms CDP credit interval. All commands emit JSON; no dependencies are installed.

For the subsequent variable click cadence, passive tail, CPU and renderer measurements,
see [Browser 1D](browser-1d-capture.md). Use the historical revision for fixed-rate 1A–1C comparisons.

## Transport

`npm run --silent bench:browser` runs five repetitions with counters on and off after warmup. It fans out 12,000 references to preallocated 128 KiB buffers through the real viewer socket adapter. No actual CDP capture, encoding, network or decode. All draining viewers received 12,000 frames each (1, 2 and 5 viewers). One viewer acknowledging every fifth frame received 2,401 including final drain, superseded 9,599 and did not reduce its peer's delivery count (12,000). Zero viewers meant no delivery. Each run asserts cleanup and bounded input overflow. Three invocations, 15 runs per condition. Median process CPU milliseconds per run (off → on): one viewer 6.03 → 7.83, two 11.00 → 15.64, five 26.37 → 35.70, mixed-speed pair 7.51 → 9.44. That's a substantial percentage of this minimal adapter loop, but about 0.15–0.20 µs per fast-viewer delivery. This isolates adapter instrumentation, not capture, real socket backlog reads or client timing overhead.

## Local Chromium

`npm run --silent bench:browser:live` requires local Chrome and playwright-cli. Run from this workspace, not a user browser. It opens two uniquely named CLI browsers, a local scrolling target and a production-built viewer probe, and closes them afterward. `-- --mobile` targets 390×844 at mobile scale instead of 1280×720. This exercises BrowserService, real screencast and CDP clicks, viewer WebSocket, client transport and image.decode. A pixel changing from black to green or back verifies each response. The sibling textarea probe measures keydown timestamp to next animation callback, **not** paint or the Livecraft composer. No timed logging per frame.

Three desktop runs, one mobile check. Nearest-rank percentiles pooled over 12 clicks and 32 keys per phase per run. A final in-flight frame can be abandoned at disposal.

| Target | Animated decoded FPS | Click → decoded pixel p50 / p95 | Static typing p95 | Animated typing p95 | Captured / sent / ACKed |
|---|---:|---:|---:|---:|---:|
| Desktop | 12.14–12.20 | 100.0 / 118.3 ms | 15.1 ms | 15.8 ms | 116 / 116 / 113 |
| Mobile | 12.31 | 82.2 / 110.5 ms | 15.9 ms | 16.2 ms | 35 / 35 / 35 |

Desktop first decoded frame took 51–64 ms from socket attempt. The largest ACK took 30 ms. No extra frames during the static typing phase, superseded frames, decode failures or ACK timeouts. Desktop backend loop p95 was 10.61–10.68 ms with a 10 ms probe. On this fixture, delivery kept up with capture. This is not a recommendation to raise capture rate without measuring other pages and host impact.

## Browser 1B — viewer-owned connections

Repeated the same client probe after replacing target-keyed senders. Three desktop runs:
12.11–12.18 decoded FPS, click-to-decoded response 104.0 / 123.6 ms p50 / p95, static /
animated typing p95 15.3 / 13.5 ms. First decoded frame 70–102 ms (slower than 1A).
All 114 desktop frames were acknowledged. One mobile check: 12.26 FPS, 93.8 / 122.8 ms
click response, 36/36 acknowledged. No decode failures or timeouts. Throughput was similar;
these short, sequential runs do not establish a latency improvement or isolate startup noise.
The reason to keep 1B is correct same-page routing and teardown, not speed.

The separate Chromium pane test exposed a pre-existing mobile click error on both versions:
focus scrolled the tall image before press mapping (y=32 became 586). Preventing hidden
keyboard input focus from scrolling restored clicks at both zoom modes.

## Browser 1C — frame decoding

2026-12-15. Fresh runs on the same host, capture parameters and fixture. Compare within this
series, not against older runs at different load. Three desktop runs per variant, rotating
the starting variant, plus one mobile check each. Decode and ACK are pooled means from
the existing counters; click and animated key statistics are nearest-rank as above.

| Desktop renderer | Receipt → decode | Send → ACK | Click p50 / p95 | Typing p95 | Decoded FPS |
|---|---:|---:|---:|---:|---:|
| ArrayBuffer → Blob → img (f910f5f7) | 11.12 ms | 14.17 ms | 100.9 / 147.4 ms | 15.8 ms | 12.15 |
| Socket Blob → img | 9.30 ms | 12.56 ms | 101.9 / 131.7 ms | 16.1 ms | 12.13 |
| Socket Blob → ImageBitmap → canvas | 8.99 ms | 12.39 ms | 100.7 / 118.2 ms | 15.5 ms | 12.11 |
| Final Blob → img verification | 8.34 ms | 11.46 ms | 98.4 / 124.6 ms | 14.3 ms | 12.15 |

Reproduce the control at f910f5f7 and the final path with `npm run --silent bench:browser:live`.
The middle rows used temporary Vite build substitutions against the control, not runtime
switches. For direct receipt, set the viewer socket's `binaryType` to `blob`, count `data.size`
and pass the received Blob straight to `URL.createObjectURL`. For canvas, pass the Blob
instead of a URL to the probe, replace its image with a canvas, await `createImageBitmap(blob)`,
resize only on a dimension change and use `bitmaprenderer.transferFromImageBitmap` before
ACK. Read the same test pixel from the canvas. Neither decode nor transfer proves paint.
The benchmark has an already-mounted element; it **does not measure React mount latency**.

Mobile receipt → decode was 5.06, 3.86, 2.85 and 4.11 ms respectively. No decode failures,
ACK timeouts, superseded frames or reconnects. Desktop frames averaged about 202 KiB each.
Direct Blob avoids constructing an ArrayBuffer and copying it back into a Blob in app code.
The canvas difference on desktop (~0.3 ms) is small compared with run-to-run variability,
and would require changing zoom, cursor, accessibility and pointer handling. Keep the image.
The capture limit still determines throughput. These short Chromium runs do not establish
a typing or click latency improvement in Livecraft or performance in Firefox.

## Full-application comparison

Not measured by these isolated fixtures. In a disposable production workspace hold conversation, browser, viewport and build fixed. Compare closed, static and scrolling views while typing the same unsent draft, then repeat with a streaming turn, a second visible viewer and the [terminal fixture](terminal-1a-baseline.md#production-host-impact-comparison-not-measured-here). Compare overlapping `browser-activity`, `terminal-activity`, `performance-summary` and per-view `client-performance` windows. Separate capture CPU from other process work and decoded frames from paints. Never record typed values, page URLs or pixels in telemetry.
