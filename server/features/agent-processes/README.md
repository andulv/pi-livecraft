# Agent process discovery

Finds the OS processes Pi sessions launched and terminates one process tree on request, for the
[Agent process panel](/src/features/agent-processes/README.md). Linux only: everything is read
from `/proc`.

## Why the environment

Pi's bash tool starts each command as a detached shell (its own process group) and returns when
that shell exits. Background jobs survive and are adopted by init or a subreaper such as
`systemd --user`, so walking the parent chain from a Pi process finds only commands still
running. The tool also sets `PI_SESSION_FILE` and `PI_SESSION_ID` in every command's environment,
and environments are inherited across fork, exec, `nohup`, `setsid`, and adoption. That marker is
the match. Processes that clear their environment (`env -i`, `sudo`, some daemons), containers,
and children an extension spawns outside the bash tool are not found.

## Contract

`agent-processes.ts`

- `scanAgentProcesses({ procDirectory, platform, cpuWindowMs })` lists every pid, reads its
  `environ` (unreadable for other users' processes, which are skipped), and for each marked
  process reads `stat`, `status`, `cmdline`, and the `cwd` link. After `cpuWindowMs` (1 s by
  default) it rereads each match's `stat` for its current CPU share, then reads the name of each
  unlisted parent. Reads are sequential across pids.
- Only `PI_SESSION_FILE` and `PI_SESSION_ID` are taken from an environment; no other variable
  leaves this module. Command lines are capped at 2,000 characters.
- `killAgentProcessTree(target, { selfPid, runtimePids })` reads the process table, requires the
  target's kernel start time to match the scan (no reused pid) and its environment to still carry
  the marker, then signals the target and all its descendants: SIGTERM, then SIGKILL for whatever
  is alive after 3 s. A zombie counts as ended. It returns `ok: false` with 404 or 409 instead of
  signalling when the target changed, is unmarked, or the tree contains a protected pid.
- Protected pids are the serving backend and every ancestor (watcher, npm, a shell), the manager
  and supervisor passed as `runtimePids`, and their direct children — the Pi processes the
  manager owns. Those keep their own lifecycle; this module never signals them.

`server/backend.ts` serves `GET /api/agent-processes` (scan plus `resolvePiSessions` for the
distinct session files, using the session store's cache) and `POST /api/agent-processes/kill`,
whose manager and supervisor pids come from the Livecraft scan in
[pi-processes](/server/features/pi-processes/README.md). The scan is not in the operation ledger:
adding a kind there changes a manager runtime file; the response reports its own `durationMs`.

## Validation

```bash
npm test -- test/agent-processes.test.ts
```
