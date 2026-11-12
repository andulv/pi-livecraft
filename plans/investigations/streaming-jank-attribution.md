# Streaming jank: attribution across Pi, IPC, and the frontend

Status: closed investigation, opened and measured 2026-11-12. Point-in-time measurements; live numbers are in the [app log](/server/features/app-log/README.md) (`client-performance`, `performance-summary`, `event-loop-lag`) and the [diagnostics widget](/server/features/diagnostics/README.md).

Question: periodic severe UI lag was reported. How much of it is Pi, how much is IPC/manager, how much is Livecraft's own processes — and inside the frontend, what exactly costs?

## Finding

The lag is **browser layout and paint over an unbounded conversation DOM**. It is not Pi, not IPC, not the manager, not the backend, and — the surprise — not React's JavaScript either.

Ranked by measured share of the main thread during the worst minutes:

1. **Native layout and paint over a DOM that grows linearly with session history** (50–52% of task time on long sessions; 98% reducible, measured below).
2. **React JavaScript**: 0.2–1.2% of task time, flat across history sizes. Not the cost.
3. **Backend**: 10.2 ms p50 event-loop delay per 10 s window (0.1%), 1.1% of a core.
4. **Manager and both IPC hops**: 0.3% of a core; included in a 4.5 ms mean round trip.
5. **Pi**: 4.5–20 ms mean per RPC, ~1% of a core. Its slow tail (≥1 s on 1.8% of `get_state` calls) produces *slow-loading* symptoms, not freezes.

The frontend and the whole server chain differ by roughly **two orders of magnitude**: up to 51.7% of a core continuously, against ~1.4% of a core for backend plus manager plus Pi.

## Layer attribution

From the fixed app-log window **2026-11-05T02:00Z → 2026-11-12T02:00Z** (it ends before this investigation's own profiling began, so none of these numbers are contaminated by it), plus a live `/proc` CPU sample. One fully used core = 100%.

| Layer | Measure | Value |
|---|---|---|
| Pi | mean RPC round trip, backend view, **including both IPC hops and manager handling** | `get_state` 4.5 ms (n=10,333), `get_session_stats` 5.4 ms, `get_entries` 16.3 ms, `get_available_models` 20.3 ms |
| Pi | slow tail | `get_state` ≥1 s in 191 of 10,333 calls (1.8%), mean 2.6 s when slow; `prompt` max 277 s (a real turn) |
| Pi | CPU, 6 live processes | 1.1% |
| Manager | CPU | 0.3% |
| Backend | CPU | 1.1% |
| Backend | event-loop delay | 56 lag windows; p50 median **10.2 ms** per 10 s window; worst single window 10,184 ms |
| Backend | snapshot cost | 8 `slow-snapshot`, worst 10,075 ms |
| **Frontend** | main thread blocked | 165 janky minutes: median **0.6%**, p75 2.4%, p90 9.1%, p99 **37.0%**, worst **51.7%** of the minute; **309 s** total; **76.3% of it while the agent streamed** |
| Frontend | target breaches | 7 minutes over the C8 15% blocked target, 43 over the 300 ms max-task target |

The backend's `manager-rpc` duration already encloses the TCP hop to the manager, the manager's handling, the stdio hop to Pi, Pi's work, and both returns. At a 4.5 ms mean, IPC and manager together cannot be more than a small slice of it — and the manager's 0.3% CPU agrees.

Separately worth noting: the window contains ~10 s outliers in all three layers at once (client long task 10,027 ms, backend event-loop max 10,184 ms, snapshot 10,075 ms). That pattern suggests one machine-wide stall rather than a per-layer fault, and it is not what this investigation is about — but it is a distinct symptom that the per-layer numbers above would otherwise hide.

## Frontend decomposition

CDP `Performance.getMetrics` deltas over an identical interaction script (6 viewport resizes + 8 wheel scrolls), production build at `127.0.0.1:43121`, 1920×1080, headless Chrome.

| Session | lines | DOM nodes | Script (JS) | RecalcStyle | **Layout** | Task total | task % of wall |
|---|---|---|---|---|---|---|---|
| small | 176 | 10,174 | 4 ms | 20 ms (176) | **110 ms** (16) | 357 ms | 4.2% |
| mid | 1,240 | 54,662 | 13 ms | 24 ms (20) | **583 ms** (16) | 1,056 ms | 11.7% |
| big | 2,570 | 119,346 | 4 ms | 42 ms (21) | **1,080 ms** (17) | 2,172 ms | 21.4% |

Layout scales essentially linearly with DOM size — **10.6×** for an **11.9×** node increase — while JavaScript stays flat at a few milliseconds. A V8 CPU profile of the same run agrees: 19 ms of JS against 2,451 ms in the `(program)` bucket (native rendering) on the big session, versus 26 ms JS and 365 ms `(program)` on the small one.

The per-entry wrapper is the `<div data-message-index={index}>` at `Conversation.tsx:408-414`, which encloses `MessageCard` and that message's tool calls. It carries no class of its own (`className` is `undefined` unless the entry is a navigation highlight target), and the same attribute is the navigation selector at line 249, so it must be kept; a CSS rule either targets the attribute or the wrapper gains a stable class.

Real streaming, measured on the small session over 100 s of live agent traffic: Script 547 ms, RecalcStyle 274 ms across **1,924 recalculations**, Layout 67 ms, paint/raster/composite 1,315 ms — Task 2,203 ms = **2.2% of wall, zero long tasks**. Merely *having* the big session open costs 1,053 ms per 60 s (1.8%), of which 1,027 ms is paint/composite, with no streaming at all.

Extrapolating the small-session streaming cost linearly by DOM size gives ~24% at 119k nodes, consistent with the observed p99 of 37% and worst of 52% once the heavier tool-event rates of real tool-heavy turns are included (the worst logged minute coincided with `git ← git:tool-end` bursting at the 40-per-10 s ceiling and 3 open tabs).
## Root cause: the history render cap does not hold

`src/features/conversation/Conversation.tsx` mounts older history progressively:

```js
/** Mounts older history in bounded batches after the recent conversation has painted. */
useEffect(() => {
  if (renderedHistoryStart === 0) return
  const nextHistoryStart = conversationHistoryStart(allMessages, renderedHistoryStart)
  const frame = window.requestAnimationFrame(() => {
    startTransition(() => {
      setHistoryStart((current) => Math.min(current, nextHistoryStart))
    })
  })
  return () => window.cancelAnimationFrame(frame)
}, [allMessages, renderedHistoryStart])
```

`renderedHistoryStart` is derived from the state this effect lowers, so each frame re-triggers the next batch. The only exit is reaching index 0. `HISTORY_RENDER_BATCH_SIZE = 50` therefore bounds **first paint only**, not the steady state: within about two seconds of opening any session, its entire history is in the DOM.

Measured on a fresh load of a 1,240-line session, sampling `data-message-index` of the first rendered entry:

| t | first rendered index | entries mounted |
|---|---|---|
| ~1.2 s | 628 | 280 |
| ~2.4 s | **0** | **559** |

On the 2,570-line session the mounted range is index 0 → 2549 (1,226 entries), and `document.querySelectorAll('*')` returns **119,346** nodes with a `scrollHeight` of **834,994 px**.

Introduced by `d391ad5` (2026-08-04), "Accélère l'ouverture des longues conversations". The intent is sound — paint the tail immediately, then mount the rest in low-priority transitions — but its cost was never accounted for: a one-time first-paint win is traded for a permanent rendering tax that grows with session length, which is exactly the reported "periodic" lag as sessions age.

What fills the DOM is tool-call bodies, not message chrome. Class census of the 2,570-line session:

| Count | Element |
|---|---|
| 23,113 | `span` (no class) — syntax-highlight tokens |
| 11,180 | `pre` |
| 10,645 | `i` — highlight punctuation |
| **10,642** | `div.tool-call-edit-line` |
| 7,456 | `path` — SVG icons |
| 5,349 | `span.tooltip-host` |
| 5,208 | `code` |

## Measured mitigation

Injecting `content-visibility: auto` with a placeholder size on the entry wrapper, same interaction script, same page:

```css
[data-message-index] { content-visibility: auto; contain-intrinsic-size: auto 240px }
```

| Session | Layout | Task total | task % of wall |
|---|---|---|---|
| mid 1,240 | 583 ms → **14 ms** (−97.6%) | 1,056 ms → **402 ms** (−62%) | 11.7% → 4.8% |
| big 2,570 | 1,080 ms → **17 ms** (−98.4%) | 2,172 ms → **177 ms** (−91.9%) | 21.4% → **2.1%** |

A 2,570-line session becomes cheaper than a 176-line one was before. The same-page baseline was re-measured immediately before each injection, so the comparison is not confounded by warm caches.

**Placeholder sizing must be tuned, but the scroll risk is smaller than expected.** With a 240 px placeholder the estimated `scrollHeight` was 294,348 px against a real 834,994 px — the average entry is ~681 px, so the estimate is 2.8× low and the scrollbar thumb would be visibly wrong. With `contain-intrinsic-size: auto 680px` the estimate is 829,841–831,768 px, within **0.4–0.6%** of the real height.

Both of the geometry-dependent behaviours were measured directly on the 2,570-line session, baseline versus both placeholder sizes:

| Check | baseline | cv 240 px | cv 680 px |
|---|---|---|---|
| `scrollHeight` drift while walking the document in 12 steps | 0.0% | −0.0% | 0.0% |
| max deviation of achieved from requested `scrollTop` | 0 px | **0 px** | **0 px** |
| `scrollIntoView({block:'center'})` from the top to entry 490 of 1,226 — target `top` | 407 px | 403 px | 403 px |
| …target fully visible, and `scrollHeight` drift | yes, 0.00% | yes, −0.01% | yes, 0.00% |

So absolute scroll positioning lands exactly, the height estimate does not drift as entries are rendered, and long-distance scroll-to-message navigation lands within 4 px of the baseline. The `auto` keyword in `contain-intrinsic-size` remembers each element's last rendered size, which is what keeps the estimate stable after the first pass.

Still unverified and needing visual review before shipping: auto-scroll during streaming (`scrollToLiveBottom` reads `scrollHeight` on every `ResizeObserver` fire and every live-message change, so a growing last entry interacts with the estimate), find-in-page, and print/PDF export.

## Negative result: the C7 gate does not open

`plans/archive/session-performance.md` § C7 contemplated moving `useConversationRuntime` ownership out of `src/App.tsx` so a streamed commit stops re-rendering the whole application, gated on streaming still exceeding target after C1–C6. Streaming does exceed target, but **the measured cost is not React's**: ScriptDuration is 0.2–1.2% of task time at every history size, and it does not scale with message count. Narrowing the render blast radius would not address this. Do not start that refactor on the strength of the jank reports.

## Test gap

`test/conversation-scroll.test.ts` covers the pure `conversationHistoryStart` (batching, bounding) and the scroll helpers. Nothing asserts that the **mounted** window stays bounded over time, which is why a self-retriggering effect passed review: every individual call is correct, and only the composition is unbounded. A regression test needs to render `Conversation` and assert the mounted entry count across successive frames.

## Suggestions, in order of cost

1. **Make the cap hold.** Gate the progressive mount on actual scroll intent (mount the next batch when the viewport approaches the top) or drop it and keep the 50-message window with an explicit "load earlier". Restores `d391ad5`'s first-paint win without the steady-state tax. Smallest change, addresses the cause. Add the render-level regression test above.
2. **Add `content-visibility: auto` to the entry wrapper** (`Conversation.tsx:408-414`) with `contain-intrinsic-size: auto 680px` — the measured average entry height, which reproduces the real `scrollHeight` within 0.4–0.6%. 90%+ reduction, independent of (1), and it also bounds sessions whose history is legitimately mounted. Scroll geometry and scroll-to-message navigation are measured safe above; what still needs eyes is auto-scroll during streaming, find-in-page, and print. This is visual UI work: load the `livecraft-ui` skill and verify in the running app.
3. **Cut per-entry node count.** Collapse tool-call edit/diff bodies by default; 10,642 `tool-call-edit-line` divs plus 11,180 `pre` blocks are the bulk of the DOM, and they are mostly offscreen history nobody is reading.
4. **Re-measure before any further render refactor.** The instrumentation in `f92b9d7` now reports `events` (Pi's output volume), `msgs`/`tools` (scale), `hiddenMs`, and `hiddenInteractions` per client window, and the backend reports `sse-pi-events`, `sse-events`, `sse-broadcast-chars`, and `sse-client-writes` per minute.

(1) and (2) are complementary, not alternatives: (1) bounds how much is mounted, (2) bounds what mounting costs. (2) alone already removes ~90% of the measured cost.

## How to reproduce

Production build (`npm run build`, served at `127.0.0.1:43121`), Chrome via `playwright-cli`, 1920×1080.

```bash
# DOM size and mounted history range for the selected session
playwright-cli eval "() => { const c = document.querySelector('.conversation-content');
  const f = c.firstElementChild, l = c.lastElementChild;
  return { entries: c.children.length, firstIdx: f.getAttribute('data-message-index'),
    lastIdx: l.getAttribute('data-message-index'), dom: document.querySelectorAll('*').length,
    scrollHeight: document.querySelector('.conversation').scrollHeight }; }"

# script/style/layout/task split over a fixed interaction script, via CDP
# (records Performance.getMetrics deltas around 6 viewport resizes + 8 wheel scrolls)
```

Compare a 176-line, a 1,240-line, and a 2,570-line session. Then inject the `content-visibility` rule on the same page and re-run without reloading, so caches stay warm. To watch the cap fail, sample `firstIdx` once per second after navigation: it reaches `0` within about two seconds.

Live confirmation without any of this: the `client-performance` app-log entries now carry `msgs` and `tools`, so `blockedMs` can be plotted against history size directly from real usage.
