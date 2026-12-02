# Agent process panel

The right-sidebar **Agent processes** panel answers what Pi sessions left running and where its
memory and CPU go: dev servers, watchers, browsers, and other commands an agent started — both
the ones still attached to a running tool call and the leftovers that kept running after their
shell exited. It is a power-user view, separate from the [Pi process panel](/src/features/pi-processes/README.md),
which lists only the Pi processes the manager owns.

## Data

Nothing is read until the user presses **Scan**. `scanAgentProcesses('agent-processes:scan')`
requests `GET /api/agent-processes` once; the backend scan is described in
[server/features/agent-processes](/server/features/agent-processes/README.md). The panel does not
poll, does not rescan after a kill, and keeps no state outside the component, so switching to
another widget discards the result and the next Scan reads fresh.

A process is listed when its environment carries `PI_SESSION_FILE` or `PI_SESSION_ID`, which
Pi's bash tool sets on every command. Everything such a command starts inherits the marker,
including processes from a `pi` run in a terminal or another Livecraft instance an agent
launched; those are listed too, on purpose.

## Files

- `AgentProcessWidget.tsx` — Scan action, summary strip, one group per session, one expandable
  row per process tree with its members, copyable command, directory, and session, and a
  two-step kill.
- `agent-process-groups.ts` — grouping, totals, display command, state, and the CPU thresholds.
- `agent-processes.css` — the Scan button and the kill row; everything else is the shared
  [debug shell](/src/features/debug/README.md).

## Grouping

- Groups are sessions, keyed by session file (or id when Pi had no file). The title is the
  session name when the file is still in Pi's session directory, otherwise the file name.
- Within a session, a process starts a tree when its parent is not listed or belongs to another
  session; the rest nest under their parent. A command one session ran inside a process tree
  another session started is therefore attributed to the session that ran it.
- A tree is **orphaned** when its root's parent is pid 1 or a process named `systemd`/`init`: the
  command that started it has exited and a reaper adopted it.
- Rows show the `bash -c` script instead of the shell, drop the `cd <dir> &&` prefix agents add,
  and cut long absolute paths to their last segment. The full command line is under Command.
- CPU now is the share of one core over the backend's sampling window, summed per tree.
  `busyCpuPercent` (50) and `spinningCpuPercent` (100) colour it: a leftover that keeps half a
  core busy is worth a look, one that keeps a whole core busy is spinning.

## Killing

`Kill` asks for confirmation, then `POST /api/agent-processes/kill` with the root's pid and
kernel start time. The backend signals the root and every descendant (SIGTERM, SIGKILL after
3 s) and refuses a reused pid, an unmarked process, or a tree that holds Livecraft's own backend,
manager, supervisor, or managed Pi processes. The ended pids are removed from the displayed scan;
survivors are reported on the row.

## Validation

```bash
npm test -- test/agent-processes.test.ts
npm run typecheck
```

Rendering is checked in the running app because these panels have no DOM test harness.
