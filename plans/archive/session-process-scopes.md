# Session process scopes

Give every persistent Pi process its own systemd scope (a cgroup) so Livecraft can list and
end everything a session launched, including processes that today's `/proc` walk cannot see or
reach. Nothing is killed automatically: closing, reloading, and idle-reaping a session keep
their current behaviour, and what a session started keeps running until the person ends it.

## Status

Implemented in commits `21adec3c`, `56534930`, `b0891a0c` and the flat-grid follow-up, and
verified against the running app on 2026-12-14. The two corrections that verification forced
are recorded under [What the running app changed](#what-the-running-app-changed).

## Problem

`server/features/agent-processes/agent-processes.ts` attributes processes by reading the
`environ` of every pid for the `PI_SESSION_*` marker Pi's bash tool sets, and
`killAgentProcessTree` walks parent links. Three gaps, reproduced on 2026-12-12:

| Gap | Evidence |
| --- | --- |
| A process that clears its environment is invisible and cannot be killed from the panel | `env -i setsid sleep …` started from a session: no marker in `environ`; its `/proc/<pid>/cgroup` still names the scope it was started in |
| A daemon that the reaper adopted is no longer a descendant of the shell that started it, so ending that tree leaves it running | The Playwright CLI daemon's parent is `systemd --user`; `descendantsOf` does not reach it |
| Discovery cost grows with the whole machine | One `environ` read for each of about 550 processes per scan, before any per-process read |

A PID namespace (`unshare --pid`) would close all three for one-shot subagents, where
everything should die with the child. It is wrong for persistent sessions: the kernel kills
the whole namespace when its first process exits, sessions are pooled and idle-reaped every
30 minutes, and an unprivileged manager cannot re-enter an existing namespace. A cgroup has
the tracking property without the lifetime coupling: membership is inherited by every
descendant, survives adoption, and a scope stays alive while any member runs.

## Goals and non-goals

Goals:

- Every new persistent Pi process starts in a scope named after its session, so its whole
  process tree is enumerable from one file.
- The panel lists processes the marker misses and attributes them to the session that ran
  them.
- One action ends everything a session started, with the live Pi process and Livecraft's own
  processes never signalled.
- Existing lifecycle behaviour is unchanged: close, reload, idle-reap, and guarded restart
  still end only the Pi process; dev servers and browsers a session started keep running.

Non-goals:

- Automatic cleanup of a session's processes when its Pi process exits.
- Resource limits per session. The controllers (`cpu`, `io`, `memory`, `pids`) are delegated
  to the user, so limits can be added later without changing the spawn path.
- Windows and macOS, or Linux without a systemd user session; these keep today's spawn and
  the marker walk.
- Isolated prompts (`runPrompt`), which are short-lived and have no session to name a scope
  after.

## Design

### One scope per Pi process

`server/pi-session-scope.ts` (manager runtime) owns three things:

- `sessionScopeUnit(sessionId)` returns `livecraft-<sessionId>-<8 hex>.scope`. The scope is
  per process, not per session: every start creates one, so no create-or-join logic exists;
  a scope whose Pi process exited stays alive only while members remain and is then removed
  by systemd; several scopes per session can coexist after a reload or resume. The manager
  always knows the session id at spawn (`randomUUID()` for a new session, `summary.id` when
  resuming), so the name is available before the process exists.
- `scopedLauncher(launcher, unit)` wraps the resolved Pi invocation as
  `systemd-run --user --quiet --scope --unit=<unit> -- <pi …>`. The `--` keeps systemd-run from
  reading Pi's own flags as its options. `resolvePiLauncher` is unchanged because it answers
  which executable, not how it is started.
- `sessionScopesAvailable()` is resolved once per manager, before it serves requests: Linux,
  a systemd user manager (`$XDG_RUNTIME_DIR/systemd/private`), and one probe scope that is
  created and left immediately. `PI_LIVECRAFT_SESSION_SCOPES=0` forces the plain launcher,
  which the integration tests use so they never depend on the host's systemd.

### The spawned process is still Pi

`systemd-run --scope` creates the unit and then **execs** the command rather than forking it,
so the manager's direct child remains Pi itself: its pid, exit status, and signals are
unchanged, `pi_processes` keeps reporting the right pid, and only the cgroup is new around the
process. Nothing in the manager's termination paths changes.

### Discovery

`scanAgentProcesses` keeps the marker walk for processes outside any scope (sessions started
before this change, other platforms, Pi sessions Livecraft did not start) and adds, for each
`livecraft-*.scope` under the user's `app.slice`, every member the walk did not list. Every
record, marked or not, carries its `scope` unit; a record the walk did not list also carries the
session id parsed from the scope name and no `sessionFile`. A process with a marker keeps the
marker's attribution, which is what makes pool reuse correct: the scope is named after the
session the process was started for, the marker after the session that ran the command.

The scope's own Pi process is such an unmarked member. The panel's join
(`groupAgentProcesses`) drops the record whose pid the manager's inventory reports, so the Pi
process is listed once, through the inventory, and its commands stay the roots of what the
session launched. Every other unmarked member of that scope follows the session that process
serves now, with its session file, so its group key meets the session row; a scope whose Pi
process is gone keeps the session it was named for and shows as leftover. The flat grid is
built from the same joined records.

### Ending processes

- Ending one tree (`POST /api/agent-processes/kill` with `{ pid, startTicks }`) accepts a
  target that either carries the marker or is a member of a session scope. The tree is still
  the target's descendants; an adopted daemon is its own root and is ended as one.
- Ending everything a session started (same route with `{ sessionId }`) signals every member
  of that session's scopes except live Pi processes, the serving backend and its ancestors,
  the manager and supervisor, and their direct children. SIGTERM, then SIGKILL after 3 s for
  what is still alive; the result lists `signalled`, `ended`, and `survived` as today. Live
  Pi pids come from the manager's `pi_processes` inventory; when it cannot be read the request
  is refused rather than guessed.
- The session row in the panel gains **End processes** next to **Close**, with the same
  confirmation as the per-tree kill; ended pids leave the displayed scan without a rescan.

## Costs

- Linux with a systemd user session only; everything else is unchanged.
- Spawning gains one D-Bus round trip; the `pi-process` spawn metric reports it.
- The marker walk remains until the manager's inventory says every live Pi process is scoped
  (follow-up below), so a scan reads the scope files in addition to today's walk.
- The change touches the manager's spawn path: `server/manager-runtime-files.json` gains the
  new module, the manager reports `stale` until the guarded restart, and sessions started
  before it stay unscoped.

## Phases

All four landed.

1. **Scoped spawn.** `pi-session-scope.ts`, the launcher choice in `pi-process.ts`, manager
   runtime manifest, `MANAGER-LIFECYCLE.md`. One focused test runs a real scoped process when
   systemd is available and is skipped otherwise.
2. **Discovery and ending.** Scope members in the scan, scoped targets and `{ sessionId }` in
   the kill route, `agent-processes.test.ts` with fake scope directories, the READMEs.
3. **Panel action.** **End processes** on the session row through `killSessionProcesses` in
   `src/api.ts`; the processes README.
4. **Data-flow catalog.** Rows for Pi processes and agent processes describe the scope files
   and the new kill form.

## What the running app changed

- `systemd-run --scope` **execs** the command instead of forking, and it parses options after
  the command unless `--` precedes it. The first implementation resolved a wrapper pid that
  does not exist and emitted the command without `--`; both were removed once a real spawn
  showed the behaviour, and the unit test that had encoded the wrong argv was corrected.
- The scan lists the Pi process itself as a member of its scope, which would have counted every
  Pi process twice in the panel. The join drops it.
- Unmarked members carry the scope's name, which is the session the Pi process was *started*
  for: MCP servers Pi starts itself and Chrome helpers that clear their environment showed as
  leftover rows of a session whose process was serving someone else. Records now carry the
  `scope` unit and follow the live Pi process of that scope.

## Follow-ups, not in this change

- Skip the marker walk when the inventory reports every live Pi process as scoped.
- Resource limits per session through the delegated controllers, if the panel shows a need.
- For one-shot subagents: a PID namespace with `--kill-child` and `no-new-privs` as the
  default wrapper, with the per-agent `lifecycle` hand-off described in the subagent audit.

## Acceptance criteria

- With systemd available, every new session-serving Pi process is a member of a
  `livecraft-<sessionId>-<token>.scope`; its pid, signals, and exit status are unchanged.
- Close, reload, idle-reap, and guarded restart end the Pi process and leave the rest of the
  scope running.
- A process that cleared its environment appears in the scan under the session that ran it.
- Ending a session's processes never signals a live Pi process, the backend, the manager, the
  supervisor, or their children, and reports what survived.
- Without systemd, or with `PI_LIVECRAFT_SESSION_SCOPES=0`, behaviour and output are exactly
  today's.
