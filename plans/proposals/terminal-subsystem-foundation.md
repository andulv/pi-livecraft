# Terminal subsystem 1 — simplify the output path and isolate viewer state

**Status:** Proposed. First implementation plan under the [subsystem master plan](../../docs/architecture-subsystems.md), covering measurement and the first terminal boundaries. This is not a new runtime contract.

**Goal:** Make high-volume terminal output cheaper for Livecraft and give each viewer ownership of its connection. Prove both changes without changing what a shell, user, agent or existing client observes. Keep the current deployment: one backend, one origin, one WebSocket per visible viewer.

**First deliverable:** a reproducible before/after comparison for the path from PTY output to the viewer, including the effect on the rest of Livecraft. The first code change after that comparison's baseline is the server output path, not a package move.

## Why start here?

- [session.ts](../../server/features/terminal/session.ts) prepares an intermediate JSON string for a chunk or status. [socket.ts](../../server/features/terminal/socket.ts) parses it **for each viewer**, adds the envelope and stringifies it again. Replay also uses the intermediate representation. The extra conversion is visible in the code; its contribution to user-visible latency is not yet measured.
- [src/api.ts](../../src/api.ts) associates input and resize with a module-level `terminalSocketSenders` map keyed by workspace and terminal ID. A second subscription to the same target can replace the first sender, and disposing either can remove the other's sender. Today's UI mounts only the active tab; a reusable viewer should not depend on that restriction.
- The headless mirror parses output even without viewers. That work supports screen restoration, agent access and terminal query responses. Measure it separately from delivery rather than removing it or treating all backend CPU as transport overhead.

## Ownership after this plan

| Owner | Responsibilities |
|---|---|
| Terminal session and mirror | PTY, lifecycle, bytes and offsets, replay selection, screen state, query handling and congestion gate. No JSON parsing or WebSocket framing in session logic. |
| Terminal socket adapter | Current wire encoding, input validation, heartbeat and per-viewer congestion. Share the encoded live message across viewers. |
| Terminal viewer connection | One target, one ordered input/resize queue, one resume cursor, visibility, reconnect and disposal. No module-global sender lookup. |
| Livecraft host | `server/backend.ts` keeps routes, request and upgrade guards, canonical workspace resolution, sharing authorization and service lifetime. `src/api.ts` remains the only frontend network boundary and owns URL construction, socket creation and application diagnostics. |
| Livecraft integration | `use-viewer-terminals.ts` keeps tab lifecycle and close confirmation. Livecraft supplies workspace, theme, agent identity and sharing UI. Provider login and the `user_terminal` tool use the same terminals as today. |

The [external terminal launcher](../../server/features/terminal/launcher.ts) is a separate feature. Do not move it with the embedded shell.

## Work in independently reviewable steps

### 1. Pin behavior and record a baseline

Use the existing `PtySpawner` seam and socket test doubles for repeatability. Add an opt-in local benchmark next to the terminal tests, not a startup task, polling loop or timing assertion in CI. Use deterministic synthetic text with ANSI, split UTF-8 and fixed chunk boundaries. Record the fixture, exact command, revision, build, machine and runtime versions so results can be repeated. Never capture user shell content.

| Case | Compare or verify |
|---|---|
| No terminal, then one idle terminal | Baseline host latency and idle cost. |
| Same fixed output, zero, one and two draining viewers | Separate mirror cost from delivery and incremental fan-out. Keep the mirror enabled. Measure through final mirror drain, not just enqueue time. |
| One draining viewer plus one stalled viewer | Force congestion, then drain or disconnect. Assert the PTY pauses and resumes, with no duplicate or missing output for the draining viewer. Measure this separately from throughput. |
| Hide and return, then repeat beyond the replay window | Verify exact resume for retained offsets and correct screen, cursor and modes after mirror restoration. |
| Production Livecraft with and without sustained output | Repeat the same composer typing workload in a fixed conversation. Include a second visible window watching the same terminal. Compare host responsiveness, not just bytes per second. |

Record input bytes, delivered bytes per viewer, elapsed time, backend CPU per MiB, event-loop delay and peak buffered bytes. For the production comparison use existing [client performance and backend diagnostics](../../docs/PERFORMANCE.md) for composer latency and event-loop delay. Report sample counts and p50/p95, plus p99 only with enough samples. Keep synthetic throughput and end-to-end results separate. Warm up, repeat each case at least five times and report run-to-run spread. Keep browser viewer and unrelated workload fixed.

**Gate:** before refactoring, pin the actual WebSocket messages and replay behavior in focused tests, not the intermediate `wireOutputChunk` representation. Save a short baseline and reproduction instructions under `plans/investigations/`. Set the comparison tolerance from baseline variation before measuring the candidate. No flaky wall-clock unit tests.

### 2. Remove redundant server serialization

- In `server/features/terminal/session.ts`, deliver typed output (bytes plus cumulative end offset) or status to subscribers rather than partially encoded JSON. Use the same event shapes for live data, replay and serialized mirror snapshots. Preserve the existing synchronous replay-to-subscribe handoff.
- In `server/features/terminal/socket.ts`, encode the full WebSocket message once per live event, lazily on first delivery, and reuse it for other viewers. Do not re-encode base64 per subscriber, keep an unbounded cache or encode for an unwatched shell. Keep per-viewer congestion accounting independent of encoding. Replay only needs encoding for the requesting viewer.
- Preserve the public JSON messages: `{ type: 'output', id, data }` with base64 `data`, and `{ type: 'status', status }`. Keep `id` in PTY bytes, not base64 characters or snapshot size. Do not change input, resize, HTTP routes, status fields or error behavior.
- Keep the 8 ms flush window, 256 KiB replay target, existing watermarks and mirror-drain accounting unchanged so the comparison isolates serialization. A slow viewer still pauses its shell; do not drop terminal bytes like browser frames.

**Gate:** verify zero live encodes without viewers and one per live event with two viewers. Compare both viewers' wire output against the pinned contract. Rerun step 1. Report CPU and latency changes, including neutral results. Investigate regressions outside the predeclared tolerance before proceeding; do not label a smaller conversion count a measured UX improvement.

### 3. Make the viewer connection instance-owned

- Replace the target-keyed sender lookup in `src/api.ts` with a connection returned when the viewer subscribes. The handle exposes input, resize and disposal for that subscription only. Retain the existing HTTP lifecycle calls. Keep browser and manager socket code untouched.
- Keep terminal-specific queue, retry and resume state together. If extracted into `src/features/terminal/`, pass in the socket factory and diagnostic callbacks from `src/api.ts`; do not open network connections in a React component or introduce a general transport framework.
- Update [TerminalView.tsx](../../src/features/terminal/TerminalView.tsx) to bind xterm input, Ctrl+C and fit notifications to that handle. Subscribe before starting the shell, preserve the initial fit, and tear down listeners, timers and the connection together. Continue writing output directly to xterm without React state per chunk.
- Test two subscriptions to the same target in one JS context. Send distinct input and sizes, dispose one and verify the other still works. Also cover hidden/visible transitions, a late close from an old socket, bounded ordered input on reconnect and a workspace switch with queued input. No input may leak into another target.

**Gate:** repeat the production comparison and check that disposal leaves no socket, retry timer or visibility listener behind. Correct the stale one-POST-per-input description in the [frontend README](../../src/features/terminal/README.md); align the [backend README](../../server/features/terminal/README.md) with the new encoding boundary. Update the data-flow catalog if measured costs or triggers change.

## Validation and rollout

Run the relevant subset after each step, then the combined checks before accepting the plan's implementation:

```sh
npm test -- test/terminal-session.test.ts test/terminal-agent.test.ts test/terminal-client.test.ts test/api-events.test.ts test/workspace-viewer-state.test.ts
npm run typecheck
npm run lint
```

Smoke-test a disposable workspace in the production build: type, paste, interrupt, resize, switch tabs, restore a full-screen program, exit and restart. Verify a second window follows output and sharing changes. Confirm an unshared terminal still rejects agent access and a shared one returns the rendered screen. Do not use a real login or a user's running shell for load tests.

Keep the server and client changes in separate commits. Either must work with the previous version of the other side; revert the affected step independently on regression. No stored-data migration, manager restart or coordinated client cutover is needed.

## Stop here and choose the next plan from evidence

- If delivery cost still scales materially with bytes after step 2, compare binary frames against this JSON baseline. Specify negotiation, old-client behavior and rollback **before** changing the wire format.
- If the zero-viewer run already delays the host, investigate isolating the PTY and mirror in a terminal service. Moving only the WebSocket port would leave that CPU work on the same event loop.
- If backend latency stays flat but visible viewers hurt composer latency, profile xterm parsing, rendering and queue depth before choosing workers or a different renderer.

Package publication, optional installation, standalone listeners, terminal persistence across backend restarts, new security boundaries and Browser changes are separate decisions. This plan should leave smaller boundaries to extract, not a second deployment to operate.
