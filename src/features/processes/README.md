# Processes and sessions

The right-sidebar **Processes and sessions** panel is one picture of everything this application
started: every Pi process the manager owns, the processes those sessions launched, the Pi children
no session claims, and the browser sessions each workspace holds. Livecraft's own runtime is listed
separately, in a collapsible section of its own above the filter, so the list below answers only
what the Pi sessions hold. It exists for debugging and for the person with a lot going on: it
answers what is alive, what it costs, and which of them is costing the most. It replaces the
separate Pi processes, Agent processes, and Browser sessions panels.

## Data

The panel reads three sources per cycle and merges them in the browser. No new endpoint exists and
no source is re-derived:

| Slice | Source | Cost |
|---|---|---|
| Pi processes, their memory, CPU, RPC totals, and Livecraft's own runtime | `GET /api/pi-processes` — see [server pi-processes](/server/features/pi-processes/README.md) | 1 manager RPC plus `/proc` reads per pid |
| The processes agents launched, with current CPU | `GET /api/agent-processes` — see [server agent-processes](/server/features/agent-processes/README.md) | one `/proc` walk, the session scopes' `cgroup.procs`, and a 1 s CPU window, measured at ~1.1 s |
| Browser sessions per workspace | `GET /api/browser/workspaces` — see [server browser](/server/features/browser/README.md) | one `playwright-cli list` process, shared and cached for 5 s |

`useProcessPanelData.ts` runs the cycle: once when the panel opens, then on the interval the
**Auto** checkbox and seconds field in the control row set (default 5 s, clamped 1–300 s, stored in
`pi-livecraft.processes-auto-refresh` and `pi-livecraft.processes-scan-seconds`), never while the
document is hidden. Ticks during a pending cycle are skipped. An explicit refresh can supersede
a cycle, dropping its older response. Unchecking **Auto** leaves
exactly one read — the one that opened the panel — and the ↻ button in the header is then the only
refresh. Each source publishes as it settles, retaining its own error slot and last good
value. The cycle stays pending until all three finish. Browser groups can appear before
the first Pi snapshot; process trees need that snapshot to exclude Pi's own PIDs.
A browser closed here disappears on confirmation, without starting another process scan
or letting an older read restore the row.

Current CPU for a Pi process is derived in the browser from two consecutive snapshots of the same
pid (`cpuPercentFromDelta`), which is the only way to get the scan's unit for a Pi process without a
second `/proc` sample. The first poll of a process reports nothing.

## Files

- `ProcessSessionWidget.tsx` — header with the title, how current the numbers are, and the manual
  refresh; the headline facts grid; the collapsible **Livecraft runtime** section; the control row
  with the search, the grouping selector, and the refresh cadence; the workspace tree; and the flat
  sortable grid. Browser rows for the current workspace reuse
  [BrowserSessions](/src/features/browser/README.md); other workspaces list browser names with an
  **Open workspace** link.
- `process-items.tsx` — the **Livecraft runtime** section and its rows, one row per Pi session (its
  own process plus the trees it launched) and per unclaimed Pi child, with the close action, the
  session-wide **End processes** action, and the per-tree kill. The expanded runtime section also carries the guarded **Restart manager** button
  (`POST /api/manager/restart`) whenever the backend reports `canRestart`.
- `process-tree.ts` — joins the three sources into workspaces → sessions → processes, sums memory and
  CPU at every level, flattens the same joined records to rows and sorts them, and derives Pi CPU
  between polls. `busyGroupCpuPercent` (100) and `spinningGroupCpuPercent` (200) judge a workspace's combined CPU.
- `pi-process-rows.ts` — state, meta, pool note, and thresholds for Pi and Livecraft rows. The pool
  note restates the manager's reuse rule from
  [MANAGER-LIFECYCLE.md](/docs/MANAGER-LIFECYCLE.md#pi-process-allocation); keep the two aligned.
- `agent-process-groups.ts` — session keys, process trees, orphan detection, and the display command.
- `panel-controls.ts` — the auto-refresh switch, its interval bounds, and their storage keys.
- `useProcessPanelData.ts` — the three-source cycle above.
- `processes.css` — the cadence control, the headline facts grid, the search/grouping row,
  per-group sums, subsection headings, and other workspaces' browser rows; everything else is the
  shared [debug shell](/src/features/debug/README.md).

## Views

**Livecraft runtime** sits above the search and the grouping selector, collapsed until opened. It
carries manager, supervisor, backend, backend watcher, and dev server with the same memory and CPU
readings the rows below use, so the two can be compared, and it keeps its own sums. Those processes
are never counted in the summary strip, never appear in a workspace group, and never become a row in
the flat grid.

**Workspaces** (default) groups by working directory: each workspace row carries its process count and
summed memory and CPU, and expands to its Pi sessions; a session row carries its own memory, its
derived CPU, and the count and summed memory of the processes it launched, and expands to those
process trees. Unclaimed Pi children and the workspace's browser sessions sit inside the workspace
group.

**All processes** flattens the Pi processes, the processes sessions launched, and the unclaimed Pi
children to one row each — the launched ones from the same joined records as the grouped view, so
a Pi process never appears twice and an unmarked scope member carries the session its Pi process
serves now — and lets a person sort by any column
(`DebugSortTable`, `aria-sort`). A column a source cannot measure stays at the bottom in either
direction, so an unknown never outranks a heavy process.

## Invariants

- Livecraft's own processes are reported once, in their own section. They are excluded from the
  headline facts, the workspace groups, and the flat grid: they are the observer, and mixing them in
  would hide what the Pi sessions actually hold.
- The headline is a grid of label/value pairs (`Fact` in the widget): `processes pi launched
  orphaned leaked`, `sessions leftover browsers transient`, `memory cpu now`. Every kind of process
  that is not a plain running Pi process gets its own count, because they need different actions — an
  orphaned tree needs a kill, a leaked child needs the manager to close it, a leftover session needs
  its processes killed. Cumulative CPU time is the hint of `cpu now`, and every label carries an
  overlay [`Tooltip`](/src/components/README.md) whose first line says what the count covers and whose
  hint line says what to do about it — that is what lets the labels stay short enough for three pairs
  across the default panel width. The header subtitle states the cadence in
  words (`auto-refresh every 5 s`, `auto-refresh off`) and `DebugHeader` adds `sampled Ns ago`, so no
  figure appears twice and the panel title stays whole at the 220 px minimum.
- A session is one node whether or not the manager still owns a process for it. A leftover dev server
  whose Pi session is gone is a `leftover` row, not a missing one.
- A process belongs to the session whose environment marker it carries, or without one to the
  session whose scope holds it, and to the workspace its Pi process reports; a command one session
  ran inside another session's tree stays attributed to the session that ran it
  (`agent-process-groups.ts`).
- The Pi process is a member of its own scope and therefore of the scan, but the join drops a
  record whose pid the manager's inventory reports: the inventory lists it once, and its commands
  stay the roots of what the session launched. Every scan record carries its `scope`, and a record
  without the marker follows the session the live Pi process of that scope serves now, with its
  session file, so its group meets the session row; the scope was named after the session the
  process was started for, which the pool may have changed. A scope whose Pi process is gone keeps
  the session it was named for and shows as leftover.
- Uptime and idle durations are measured against `sampledAt` from the snapshot, not render time, so
  numbers do not move between polls.
- A pid that vanished between the manager's inventory and the OS read keeps its identity and loses
  only its memory and CPU fields.
- The panel closes only Pi processes, through `POST /api/sessions/:id/close`; kills agent-launched
  trees, through `POST /api/agent-processes/kill` with a pid; and ends everything a session holds
  except its Pi process — its scopes' members and its marked processes — through the same route
  with `{ sessionId }` (**End processes**; Linux). It never signals Livecraft's own processes: the
  backend serving the request is one of them. The runtime section's only action is
  the guarded manager restart through `POST /api/manager/restart`, which the manager itself
  refuses while any Pi process holds work (see
  [MANAGER-LIFECYCLE.md](/docs/MANAGER-LIFECYCLE.md#guarded-restart)).
- A kill removes the ended pids from the scan as displayed; nothing rescans implicitly, and
  survivors are reported on the row.
- Browser rows are listed, not measured: the browser inventory reports names, not pids, so the flat
  grid holds processes only.

## Validation

```bash
npm test -- test/process-tree.test.ts test/pi-process-rows.test.ts test/agent-processes.test.ts
npm run typecheck
npm run build
```

Rendering is checked in the running app because these panels have no DOM test harness.
