# Pi process diagnostics

The backend owns reading OS counters; the manager owns knowing which Pi processes exist. This
area turns the manager's `pi_processes` inventory into the payload the
[Pi process panel](/src/features/pi-processes/README.md) renders.

## Contract

`process-snapshot.ts`

- `parsePiProcessInventory(value)` accepts the manager reply only when every field the panel needs
  is present. A manager running an older runtime revision answers `pi_processes` with an unknown
  action error, so the backend serves `unavailablePiProcessSnapshot()` — an empty panel that states
  why — instead of failing the request.
- `withProcessUsage(inventory)` reads `/proc/<pid>/stat` for cumulative CPU (user plus system
  ticks at 100 Hz) and `/proc/<pid>/status` for `VmRSS`. It is deliberately sequential: one poll
  touches a handful of pids, and a burst of `fs` reads for a diagnostics panel is worse than a
  serial one.
- A pid that exits between the manager's inventory and the file read is left without `rssBytes` and
  `cpuSeconds`; the row still renders because identity comes from the manager, not the OS.
- On a platform without `/proc` the snapshot carries `sampleError` and no usage fields, matching
  how the browser panel reports `processError`.

## Ownership boundary

The manager reports pid, start time, the session a process currently serves, pool state, and
per-session Pi RPC totals; it never reads `/proc`. The backend never spawns or kills Pi processes.
Closing a process goes through `POST /api/sessions/:id/close`, which asks the manager.

## Validation

```bash
npm test -- test/pi-process-snapshot.test.ts
```
