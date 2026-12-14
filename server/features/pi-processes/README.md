# Pi process diagnostics

The backend owns reading OS counters; the manager owns knowing which Pi processes exist. This
area turns the manager's `pi_processes` inventory into the payload the
[Processes and sessions panel](/src/features/processes/README.md) renders.

## Contract

`process-snapshot.ts`

- `parsePiProcessInventory(value)` accepts the manager reply only when every field the panel needs
  is present. A manager running an older runtime revision answers `pi_processes` with an unknown
  action error, so the backend serves `unavailablePiProcessSnapshot()` — an empty panel that states
  why — instead of failing the request.
- `withProcessUsage(inventory)` reads `/proc/<pid>/stat` for cumulative CPU (user plus system
  ticks at 100 Hz) and `/proc/<pid>/status` for `VmRSS`. It is deliberately sequential: one poll
  touches a handful of pids, and a burst of `fs` reads for a diagnostics panel is worse than a
  serial one. It returns the inventory plus `sampleError`; the Livecraft rows and the manager
  runtime state are the backend's composition step.
- `readProcessUsage(pid, procDirectory)` and `parseProcStatIdentity(stat)` are the shared `/proc`
  readers the Livecraft scan reuses.
- A pid that exits between the manager's inventory and the file read is left without `rssBytes` and
  `cpuSeconds`; the row still renders because identity comes from the manager, not the OS.
- On a platform without `/proc` the snapshot carries `sampleError` and no usage fields, matching
  how the browser panel reports `processError`.

`livecraft-processes.ts`

- `scanLivecraftProcesses({ repoRoot, procDirectory, platform })` lists Livecraft's own processes.
  A process qualifies only when `/proc/<pid>/cwd` is this checkout **and** its command line names an
  entry file (`server/manager.ts`, `server/manager-supervisor.ts`, `server/backend.ts`) or a Vite
  binary, so another checkout or an unrelated Node process never appears. Arguments are also split
  on whitespace because npm hands scripts to a shell as one string, and the development
  watcher (`server/dev-watcher.ts`, or `node --watch server/backend.ts` before it) is reported as
  the watcher rather than as a second backend.
- Start times come from the kernel start time plus the `btime` boot time, so an uptime is a fact
  about the process rather than about the poll that read it.
- `repoRoot` defaults to the repository this module lives in, so the backend's own working
  directory cannot change what the panel claims.

## Ownership boundary

The manager reports pid, start time, the session a process currently serves, pool state, and
per-session Pi RPC totals; it never reads `/proc`. The backend never spawns or kills Pi processes,
and it never signals the Livecraft processes it discovers — the scan is observation only. Closing a
process goes through `POST /api/sessions/:id/close`, which asks the manager. Because a dev server
started from a Pi session in this checkout also matches the scan, the backend drops any discovered
pid the manager already claims, so a pid appears in exactly one section of the panel.

## Validation

```bash
npm test -- test/pi-process-snapshot.test.ts
```
