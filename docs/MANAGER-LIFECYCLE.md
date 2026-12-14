# Manager lifecycle

The manager owns every `pi --mode rpc` process and must survive frontend and backend restarts. Its own replacement is therefore explicit: editing manager code never interrupts current work or silently changes the running process.

## Responsibilities

- `server/manager.ts` owns Pi processes, exposes the local JSON Lines protocol, and authoritatively accepts or rejects a restart. It also answers `pi_processes` with every Pi child it spawned — pid, start time, the session each currently serves, pool state, and per-session Pi RPC totals — and names the children no session claims; that read touches no Pi process.
- `server/manager-supervisor.ts` starts one manager and replaces it only after the reserved restart exit code. It does not relaunch crashes.
- `server/manager-runtime.ts` computes the deterministic SHA-256 revision of the declared runtime.
- `server/manager-runtime-monitor.ts` runs with the backend, watches that runtime, publishes `manager_status`, and coordinates restart requests.
- `server/manager-client.ts` reconnects the backend to whichever manager instance is listening.

Process ownership must not move into the backend: doing so would make backend restarts terminate Pi sessions.

## Which Pi executable

`server/pi-launcher.ts` resolves the executable for every Pi process, and `server/pi-process.ts` is the only spawner. The default is the globally installed `pi` — on native Windows its package entry point behind `pi.cmd`, so RPC arguments never pass through `cmd.exe`. `PI_LIVECRAFT_PI_COMMAND` replaces that executable with another Pi build, for example `PI_LIVECRAFT_PI_COMMAND=pi-bolt` for an ahead-of-time compiled one. The value is used verbatim and spawned without a shell, so on Windows it must name the real binary rather than a `.cmd` shim. The alternate build must speak the same public RPC protocol and accept the launch flags Livecraft passes, and it shares Pi's settings and session directories, so sessions carry over unchanged.

## Session scopes

Where a systemd user session exists, every Pi process that serves a session starts inside its own transient scope, `livecraft-<sessionId>-<token>.scope`, resolved by `server/pi-session-scope.ts`: `systemd-run --user --quiet --scope --unit=<unit> -- pi …`. `systemd-run` creates the unit and then execs Pi, so the manager's direct child is still Pi and its pid, exit status, and signals are unchanged; only the cgroup is new around the process. Everything Pi starts inherits the scope, including daemons a reaper adopts or that clear their environment, which is what lets the [process panel](/server/features/agent-processes/README.md) list and end what a session launched.

The scope never changes the lifecycle above: close, reload, idle-reap, and the guarded restart end the Pi process only, what it started keeps running in the scope, and systemd removes the scope once its last member exits. Scopes are probed once per manager the first time a session starts (a scope is created and released immediately). Without one — another platform, no user manager, or `PI_LIVECRAFT_SESSION_SCOPES=0` — Pi starts exactly as before. Isolated prompts and the short-lived rename process get no scope.

## Pi process allocation

Successful threshold or overflow-recovery compaction keeps its session marked running through the short handoff to Pi's next turn or low-level run; only the subsequent `agent_settled` event makes it idle. This prevents `get_state` from briefly presenting the handoff gap as reusable idle work.

When a session is created or reopened, the manager first keeps three live Pi processes for the same canonical working directory: the first three sessions always start their own process. Once that minimum is reached, it reassigns only an idle process that has remained unused for more than three minutes through Pi's public `new_session` or `switch_session` RPC command. A process is not reusable while it has running work, an in-flight RPC request, pending blocking UI, or recent activity; if no process qualifies, the manager starts another one. The pool may therefore grow beyond three processes during bursts, while the replaced session remains persisted in Pi history and can be reopened later.

The manager also shrinks the pool. Every minute it releases every process whose session is idle past `PI_LIVECRAFT_IDLE_SHUTDOWN_AFTER_MS` (default 30 minutes), taking the longest-idle ones first so the most recently touched sessions are released last. The three-process floor only governs reuse and never keeps an idle process alive, so the pool never retains processes merely because their workspaces were opened. A process is released only while its session has no running work, in-flight RPC request, pending blocking UI, or in-progress switch, and the sweep re-reads Pi's live state right before releasing so that queued work or a compaction handoff the cached status missed keeps the process; a state that cannot be read is left for the next sweep, because unknown never counts as idle. Release reports `session_exited` with reason `idle_reaped`, keeps the session record for automatic resume/history, removes that record from the manager's live-process inventory, and leaves the persisted session reopenable exactly as an explicit close does. Set the horizon far into the future to disable the sweep.

A session the sweep closed reopens under its id: reopening it from the list, or sending it a prompt, replaces the process with a new one that resumes the persisted history (`sendCommand` resumes only on `prompt`; every other command still fails with `Pi session has exited`, so a read path can never respawn a released process). Concurrent resumes of one session share a single process start.

A reload replaces one live session's process with a new one that resumes the same persisted history. It never settles for a reused idle process, because the point is to load the code that changed on disk (Pi itself, extensions, skills). The session keeps its id, so the browser stays on the same conversation and only re-reads its snapshot; the manager announces the replacement with `session_created` and, if the fresh process fails to start, keeps the record as exited so the session stays reopenable. The manager refuses a reload while that session is starting, switching, streaming, compacting, queued, or waiting for a blocking UI answer.

## Runtime revision

`server/manager-runtime-files.json` declares the local value-import graph loaded by `server/manager.ts`. The supervisor calculates its revision immediately before spawning the manager and passes that immutable identity to the child. The backend independently recalculates the same revision when the manifest or a declared file changes.

Keep the manifest aligned when adding or removing a runtime import. Type-only imports do not belong in it. `test/manager-runtime.test.ts` traverses local value imports and fails when a reachable file is missing; the manifest reader also rejects duplicates and paths outside the repository.

A revision mismatch changes the public state to `stale`; it does not restart or mutate the running manager.

## Public states

| State | Meaning |
| --- | --- |
| `checking` | The backend is reading or verifying the runtime identity. |
| `current` | The running and declared revisions match. |
| `stale` | Declared runtime files changed after this manager started. |
| `restarting` | A guarded restart was accepted and a replacement is expected. |
| `disconnected` | No manager connection is available. |
| `unknown` | The revision or replacement identity could not be verified. |

The backend emits these states through the `manager_status` event on each tab's event stream. `canRestart` is true only for a stale manager that identifies itself as supervised.

## Guarded restart

1. The frontend calls `POST /api/manager/restart` through `src/api.ts`.
2. The backend requires a connected, stale, supervised manager and rejects duplicate requests.
3. The manager performs the authoritative check: no tracked request may remain, and each Pi process must report no streaming, compaction, queued message, or pending blocking UI. A process whose state cannot be read counts as active work and blocks the restart until it responds.
4. After acknowledging the request, the manager closes its TCP server and terminates each Pi RPC process within a bounded grace period. POSIX receives `SIGTERM`, then direct `SIGKILL` if needed. Windows receives stdin EOF, then shell-free `taskkill.exe /pid <pid> /t /f` to terminate its process tree, with direct `SIGKILL` as the fallback. The manager awaits this cleanup before exiting with code `75`.
5. Only that exit code lets the supervisor calculate a fresh revision and start the replacement.
6. The monitor returns to `current` only after a different manager instance reconnects with the expected revision.

Idle Pi processes are closed by this restart, and idle processes past the horizon are closed continuously by the sweep above. Their persisted sessions remain in history and can be reopened. Pi is launched directly rather than through an npm command shell, so the manager owns the actual RPC process on every supported platform. If the manager crashes or exits with another code, the supervisor stays alive without relaunching it; restart Pi Livecraft to recover.

## Changing this lifecycle

Changing manager behavior or its runtime imports is safe without restarting processes yourself: let the interface report the stale revision and let the user choose when to restart. Do not bypass the guarded endpoint or manually kill the manager or supervisor.

Changes to process ownership, supervision, exit-code handling, restart eligibility, or shutdown ordering alter the interruption boundary and require explicit approval. Run the focused lifecycle checks:

```bash
npm test -- test/manager-runtime.test.ts test/manager-runtime-monitor.test.ts test/manager.integration.test.ts
```
