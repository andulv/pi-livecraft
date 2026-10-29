# Recent-sessions scan: redundant whole-file reads

Status: open investigation, opened 2026-10-29. Point-in-time measurements; live numbers are
in the [performance summary](/server/features/diagnostics/README.md#stability-monitor)
(`performance-summary.work` counters in `pi-livecraft-app.log`).

This supersedes older session-scan numbers: it was measured **after** the metadata cache
(`8607b45`) and the scan-read cap (`13e1a19`) landed, so pre-optimization logs are not
relevant here. The cache and cap work — the problem below is the cost that remains in the
cache-**miss** path.

## Finding

During agent work the recent-sessions scan (`listRecentPiSessions`,
`server/pi-session-store.ts`) stays cheap for unchanged files but becomes expensive whenever
files change. Measured from `performance-summary` work counters:

- **Cache hit rate 84%** — unchanged files cost one `stat`, as intended.
- **Per cache miss: 36.8 content reads and 689 KB.** A miss is one changed or new file.
- **Miss bursts: ~400 misses → 270–300 MB read in a single minute**, repeatedly, during
  active work (for example windows at 300 MB with ~180 scans sharing ~400 changed files).

The misses dominate because roughly 112 of ~174 files in the workspace folder are
sub-agent child sessions that Pi appends to on every assistant message, so their size/mtime
advances continuously and each advance is a miss.

## Root cause

For each changed file `readPiSession` (`server/pi-session-store.ts`) re-reads most or all of
the file, even though Pi only ever **appends** (the metadata cache already relies on this
invariant: unchanged size+mtime ⇒ unchanged content). Two paths, neither of which reuses the
unchanged prefix:

1. **Backward tail scan** (`scanSessionTail`, ~line 330): walks back from EOF in 16 KB
   chunks until it finds **both** the last message **and** a `session_info` name. Child
   sessions are typically never renamed, so there is no `session_info` near the end and the
   scan walks all the way back to `HEAD_CHUNK_BYTES` — effectively re-reading the whole file
   (~35 chunks). This is the ~37 reads per miss.
2. **`childSessionUsage`** (~line 396): for every changed shub-agent child it does
   `readFile` of the **entire file** to re-sum token usage. This is the bulk of the 689 KB.

So an actively-growing child is **fully re-read ~twice** on every scan where its mtime
advanced, and scans fire often (`projects:activity`, `session_created` bursts — see
[DATA-FLOW triggers](/docs/DATA-FLOW.md#triggers)).

## Proposed fix: incremental delta re-read

Exploit the append-only invariant the cache already assumes. Cache per-file **scan state**
next to the result and the last size; on a grown file read only `[oldSize, newSize)` once,
scan it forward, and update:

- **name** — only if the delta contains a new `session_info` (latest wins; empty clears to
  the first-prompt fallback);
- **last-message timestamp** and `hasMessage` — from new `message` entries in the delta;
- **token sums** (`shubTotalTokens` sum, `shubContextTokens` last-input, `shubOutputChars`
  last-non-empty) — accumulated from the delta's assistant messages.

Head-derived fields never change and are reused from cache: header (`id`, `cwd`, `createdAt`),
the shub ownership marker, the first-prompt title fallback, and `firstMessageAt`. Because Pi
appends complete JSONL lines, `oldSize` always falls on a line boundary, so the delta parses
cleanly with no boundary stitching.

Effect: a warm miss drops from ~689 KB and ~37 reads to **the size of the newly appended
messages** (single-digit KB) and a single read. Cold reads (first sight of a file, e.g. after
a backend restart) stay one full pass — unavoidable for the initial usage sum, and cached
afterward — so cold behavior and its cost are unchanged.

### Scope and risk

- Contained to `server/pi-session-store.ts`. The cache entry gains a `state` field; the
  RecentSession assembly (end of `readPiSession`) is extracted so both the cold read and the
  delta extend build from the same state.
- Hot path and correctness-sensitive (titles, timestamps, token sums). Keep the cold path
  unchanged and add the delta path only for a grown file (size increased, mtime advanced);
  a shrunk or rewritten file falls back to a cold read.
- The backward tail scan can stay for cold reads (lowest risk) or be replaced by a single
  forward pass (simpler, removes ~60 lines) — decide when implementing.

### Lower-cost alternative

Make only `childSessionUsage` incremental (cache the sums + offset, read the delta). Removes
the whole-file usage re-read (~half the bytes) but leaves the backward tail scan, so the read
**count** barely improves. Smaller and lower-risk; a reasonable first step if the full change
is deferred.

## How to verify

Reproduce with sub-agents active, then compare `performance-summary.work` counters before and
after: `session-metadata-miss` (unchanged), `session-content-reads` and
`session-content-bytes` (should fall by ~1–2 orders of magnitude on warm misses), and
`session-store`/`list-recent` durations in `slow-operation`/`operation-burst` under
`projects:activity`. Keep the existing `test/pi-session-store.test.ts` cases green (cache
reuse, rename buried deep, `session_info` across the head boundary, child usage) and add
cases for: an appended message updates `updatedAt` from the delta only; an appended
`session_info` renames without a full read; appended assistant messages extend the token
sums; a file that shrank falls back to a full read.
