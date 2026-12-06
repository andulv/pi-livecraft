# Pi process panel

The right-sidebar **Pi processes** panel answers what the application is holding: how many Pi
`--mode rpc` processes the manager owns, what each costs in memory and CPU, and which Pi RPC calls
its sessions paid for.

## Data

`GET /api/pi-processes` returns the manager's `pi_processes` inventory with OS counters added by
[server/features/pi-processes](/server/features/pi-processes/README.md), plus a `livecraft` list of
Livecraft's own processes for this checkout — manager, supervisor, backend, backend watcher, and
Vite dev server — and the `managerRuntime` state the backend publishes. The panel reads nothing
else and holds no cross-feature state; it polls through the shared
[debug polling hook](/src/features/debug/README.md) every 5 s while open, visible, and unpaused.

A manager running a revision older than the `pi_processes` action answers with an error, and the
panel says so instead of showing an empty list. The stale revision is reported by the manager
update notice, and closing a process is only possible after the guarded restart.

## Files

- `PiProcessWidget.tsx` — summary strip, one group for Livecraft's own processes, one group per
  workspace, one expandable row per Pi process, and a group for Pi children that no session claims.
  Uses only the shared debug primitives.
- `pi-process-summary.ts` — totals, workspace grouping, state and pool labels, and the memory and
  RPC thresholds. `poolNote` restates the manager's reuse rule from
  [MANAGER-LIFECYCLE.md](/docs/MANAGER-LIFECYCLE.md#pi-process-allocation); if that rule changes,
  change this label with it. `livecraftRoleNotes` states each role's responsibility; keep it aligned
  with the ownership boundaries in [ARCHITECTURE.md](/docs/ARCHITECTURE.md).
- `pi-processes.css` — the one layout rule the shared shell does not cover.

## Invariants

- Uptimes and idle durations are measured against `sampledAt` from the snapshot, not against render
  time, so the numbers do not move between polls.
- A process whose pid vanished between the manager's inventory and the OS read keeps its identity
  and loses only its memory and CPU fields; the row still renders.
- `Close process` calls `POST /api/sessions/:id/close`, which asks the manager to terminate that Pi
  process. The frontend never signals a process directly, and closing a session that shares a
  process with others leaves the process owned by the remaining session.
- The manager inventory contains only live processes. An exited session record remains in the
  manager's session map for history and automatic resume, but it is removed from process inventory
  immediately after exit, so the panel never presents a stopped pid as a process it still owns.
- Livecraft rows are read only. The panel has no action for them: the backend that answers the
  request is one of the rows, and the manager owns its own guarded restart through the update
  notice. The manager row carries the published runtime state, so a stale revision shows as a
  `stale revision` tag rather than a new control.
- `unattached` children are reported, never closed: only the manager can tell whether a child is
  still reachable.

## Validation

```bash
npm test -- test/pi-process-summary.test.ts
npm run typecheck
npm run build
```
