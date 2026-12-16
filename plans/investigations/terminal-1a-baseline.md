# Terminal output and host-loop measurements

2026-12-15, Linux, Intel Core i7-1355U, Node v22.23.4. These are local backend
measurements, **not** production browser or composer results. The initial control
(`c03bd622`) predates shared encoding (`63464206`), viewer-owned connections
(`0ff0d00c`) and [binary output](../../server/features/terminal/README.md#binary-output)
(`05a71af2`). Only the binary variant describes the current wire format.

## Repeat

Run `npm run --silent bench:terminal` three times on an otherwise quiet machine. Each invocation emits one JSON document with machine details and the individual runs. Keep the same Node version, power profile, fixture and dependencies on both revisions. Compare like-for-like viewer counts with `instrumented: true`. The `false` controls omit the terminal accumulator but keep the benchmark's CPU and loop probes.

[Fixture](../../evals/terminal.ts): two warmups, then five repetitions per condition, alternating instrumentation order. The controls wait 300 ms without a shell and with an idle synthetic shell. Each output run injects 5 MiB in 128 paced bursts, 256 string callbacks, with ANSI escapes split across callbacks and multibyte characters. The PTY API already supplies decoded strings. Timing includes real batching, mirror parsing through final drain, serialization and delivery to zero, one or two instantly draining socket doubles. No shell process, disk logging, network, frontend, agent or user data. The monitor samples the shared Node loop at 2 ms resolution, not the 10 ms resolution used by Livecraft. It includes the probe interval; do not compare absolute values across the two monitors.

## Historical control before shared encoding

Medians across 15 runs per row. Brackets are min–max. CPU is process CPU per input MiB. Loop columns are medians of each run's percentiles, not pooled percentiles. Each output run had 93–110 loop samples; the JSON only reports p99 for runs with at least 100. The pre-1B reference is **counters on**.

| Viewers | Counters | MiB/s | CPU ms/MiB | Loop p50 / p95 ms |
|---:|:---:|---:|---:|---:|
| 0 | off | 21.77 [17.03–22.32] | 20.74 [18.34–34.53] | 2.32 / 3.67 |
| 0 | on | 21.59 [19.68–22.22] | 21.33 [18.62–26.12] | 2.33 / 3.84 |
| 1 | off | 19.88 [14.98–20.76] | 25.06 [22.32–43.88] | 2.44 / 3.60 |
| 1 | on | 19.52 [14.98–20.58] | 26.83 [22.73–49.28] | 2.47 / 3.77 |
| 2 | off | 18.68 [15.31–19.52] | 28.49 [25.98–41.13] | 2.54 / 4.05 |
| 2 | on | 18.54 [13.08–19.22] | 28.54 [26.22–54.63] | 2.53 / 4.03 |

- Loop p95 without a shell: 2.33 ms; idle shell: 2.34 ms. Load raises it even without a viewer. The zero-viewer case includes encoding, batching and buffering, **not** just the mirror.
- The 15 unwatched instrumented runs encoded 378 batches (75 MiB raw) with no recipients. With one or two viewers, median payload per viewer was 6,991,532 bytes for 5,242,880 raw bytes. Peak outstanding mirror work reached 320 KiB. No socket backlogs are expected from draining doubles; stalled viewer and stop-during-pause behavior are tested separately in `test/terminal-session.test.ts`.
- Instrumented throughput medians were 0.7–1.8% lower than controls; median CPU/MiB was 0.2–7.1% higher. Ranges overlap. These runs do not establish zero overhead or isolate the cost of real socket getters, log I/O, or frontend callbacks.
- For same-machine comparisons, investigate a repeatable median throughput loss above 5%, CPU/MiB increase above 10% or loop p95 increase above 1 ms against fresh controls. These are review thresholds above the observed median instrumentation differences, not CI timing assertions. Require exact output and replay correctness regardless of speed.

## 1B comparison — 2026-12-15

Repeated the protocol above before and after moving encoding to the socket adapter, using fresh
`c03bd622` controls rather than the earlier table. Same fixture, machine and runtime, 15 runs
per condition per revision, counters on. Numbers are medians; brackets show the 1B range.

| Viewers | MiB/s, 1A → 1B | CPU ms/MiB, 1A → 1B | Loop p95 ms, 1A → 1B |
|---:|---:|---:|---:|
| 0 | 20.02 → 20.92 [16.48–23.92] | 23.58 → 22.87 [15.69–39.48] | 4.21 → 4.59 |
| 1 | 19.07 → 18.88 [13.45–21.61] | 27.13 → 29.58 [19.04–61.23] | 4.07 → 4.57 |
| 2 | 17.90 → 19.74 [16.00–22.04] | 30.75 → 27.20 [20.81–37.46] | 4.36 → 4.41 |

Unwatched output: 75 MiB each, 402 live encodes before and **zero** after (427 flushes).
Two viewers: 417 flushes, 417 full output encodes and 834 deliveries after the change.
Batch counts vary with timer scheduling. There were no pauses with draining socket doubles.
The two-viewer result improved with counters off too (+9.3% throughput, −9.8% CPU/MiB).
One viewer was mixed: CPU/MiB rose 9.1% with counters on but fell 8.3% with them off.
No median crossed the review thresholds. The single-viewer spread and higher loop p95
do not support a general responsiveness claim.

## Binary output comparison — 2026-12-15

Fresh JSON controls used the socket adapter and fixture from `0ff0d00c`, loaded in memory.
The binary fixture counts frame bytes instead of JSON characters and checks the eight-byte
overhead per flush per viewer. All other workload parameters match. Same host and Node version
as above, three invocations per variant (JSON, binary, binary, JSON, JSON, binary). Medians
of 15 instrumented runs per case, with binary throughput ranges.

| Viewers | MiB/s, JSON → binary | CPU ms/MiB, JSON → binary | Loop p95 ms, JSON → binary |
|---:|---:|---:|---:|
| 0 | 22.84 → 22.19 [18.29–24.23] | 18.56 → 20.41 | 3.97 → 4.47 |
| 1 | 20.97 → 21.48 [18.84–23.89] | 24.80 → 23.36 | 3.84 → 4.65 |
| 2 | 20.44 → 21.46 [18.70–23.87] | 23.21 → 20.86 | 4.23 → 4.36 |

For 5 MiB of PTY output with one viewer the median submitted payload fell from 6,991,572 to
5,243,096 bytes (−25.0%). The two-viewer binary runs built 406 live frames for 812 deliveries.
No-viewer runs did no encoding in either variant, so variation there (including 13.6% higher
CPU/MiB in the uninstrumented control) cannot be attributed to framing work. Median CPU/MiB
fell with viewers, but event-loop p95 did not improve. These are backend measurements; the
Chromium two-viewer check verified functionality, not end-to-end responsiveness.

## Production host-impact comparison (not measured here)

Use a disposable workspace and the same production build, browser, viewport, conversation and visible windows on both revisions. Keep agent streams and Browser activity fixed. Record `page-start` and compare overlapping `client-performance`, `terminal-activity`, `performance-summary` and lag windows. The client and server clocks are not synchronized to interval boundaries. Do not sum viewer bytes as if they were PTY bytes.

1. Warm up. Compare no terminal, one idle terminal and one producing output. In a fresh disposable terminal the following finite fixture requests about 1 MiB/s for two minutes and respects output backpressure:

   ```sh
   node -e 'const s="0123456789abcdef".repeat(4)+"\n"; let n=1920; function emit(){if(!n--)return;const next=()=>setTimeout(emit,62);if(process.stdout.write(s.repeat(1024)))next();else process.stdout.once("drain",next)}emit()'
   ```

2. In each condition, type the same unsent draft at the same cadence in the composer. Repeat with a second **visible** window watching the same terminal. Separately hide and resume a viewer both before and after the 256 KiB replay window rolls over; verify restoration rather than timing hidden-tab paints.
3. Repeat at least five times. Compare raw PTY volume, fan-out, pauses, pending/peak bytes, backend CPU and loop delay, and composer key buckets, worst-key queue/handler/paint and timer drift. Event Timing omits fast keys; do not infer exact key percentiles from these buckets or equate xterm write completion with paint. Record the production results separately before claiming any UX improvement.
