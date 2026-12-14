# Agent process discovery

Finds the OS processes Pi sessions launched and terminates them on request, for the
[Processes and sessions panel](/src/features/processes/README.md). Linux only: everything is read
from `/proc` and, where a systemd user session exists, from the session scopes under
`/sys/fs/cgroup`.

## Why the environment and the scope

Pi's bash tool starts each command as a detached shell (its own process group) and returns when
that shell exits. Background jobs survive and are adopted by init or a subreaper such as
`systemd --user`, so walking the parent chain from a Pi process finds only commands still
running. Two things still name the session: the tool sets `PI_SESSION_FILE` and `PI_SESSION_ID`
in every command's environment, and environments are inherited across fork, exec, `nohup`,
`setsid`, and adoption; and, where the manager started Pi inside a systemd scope, every process
Pi starts inherits that cgroup, whatever it does to its environment. The marker wins when both
exist, because it names the session that ran the command and so stays correct when the pool
reuses a process for another session. Processes that clear their environment are found through
the scope alone; sessions without a scope (another platform, no user manager, started before
scopes existed, or started outside Livecraft) rely on the marker alone.

## Contract

`agent-processes.ts`

- `scanAgentProcesses({ procDirectory, scopeDirectory, platform, cpuWindowMs })` lists every
  Livecraft scope of the user's `app.slice` with the members of its `cgroup.procs`, then every
  pid, reads its `environ` (unreadable for other users' processes, which are skipped), and for
  each marked process reads `stat`, `status`, `cmdline`, and the `cwd` link; a scope member the
  walk did not list gets the same reads and the scope's session id — the scope's own Pi process
  among them, which the panel drops in favour of the manager's inventory. Every member also
  carries its `scope` unit, which is how the panel attributes an unmarked member after the pool
  moved that scope's Pi process to another session. After `cpuWindowMs` (1 s by default) it rereads
  each match's `stat` for its current CPU share, then reads the name of each unlisted parent. Reads
  are sequential across pids.
- Only `PI_SESSION_FILE` and `PI_SESSION_ID` are taken from an environment; no other variable
  leaves this module. Command lines are capped at 2,000 characters.
- `killAgentProcessTree(target, { selfPid, runtimePids })` reads the process table, requires the
  target's kernel start time to match the scan (no reused pid) and its environment to carry the
  marker or its cgroup to be a session scope, then signals the target and all its descendants:
  SIGTERM, then SIGKILL for whatever is alive after 3 s. A zombie counts as ended. It returns
  `ok: false` with 404 or 409 instead of signalling when the target changed, is neither marked
  nor scoped, or the tree contains a protected pid.
- `killSessionProcesses({ sessionId }, { selfPid, runtimePids, piPids })` signals every member
  of that session's scopes and every process that carries its session marker, together with their
  descendants (a daemon's helpers carry neither), except the protected pids and the live Pi pids
  the caller passes, with the same SIGTERM-then-SIGKILL sequence. It answers 404 when nothing of
  the session is left. The marker part is what ends a kept subagent session, whose processes run
  in no scope, and a session started before scopes existed.
- Protected pids are the serving backend and every ancestor (watcher, npm, a shell), the manager
  and supervisor passed as `runtimePids`, and their direct children — the Pi processes the
  manager owns. Those keep their own lifecycle; this module never signals them.

`server/backend.ts` serves `GET /api/agent-processes` (scan plus `resolvePiSessions` for the
distinct session files, using the session store's cache) and `POST /api/agent-processes/kill`
with either `{ pid, startTicks }` (one tree) or `{ sessionId }` (everything the session holds). Manager
and supervisor pids come from the Livecraft scan in
[pi-processes](/server/features/pi-processes/README.md); live Pi pids for the session form come
from one manager `pi_processes` request, and the request is refused when the manager cannot
answer. The scan is not in the operation ledger: adding a kind there changes a manager runtime
file; the response reports its own `durationMs`.

## Validation

```bash
npm test -- test/agent-processes.test.ts
```
