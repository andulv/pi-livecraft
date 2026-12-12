# Debug panels

Shared shell, primitives, polling, and formatting for the panels that explain what the running
application is doing: [Diagnostics](/src/features/diagnostics/DiagnosticsWidget.tsx) and the
[Processes and sessions](/src/features/processes/README.md) panel. Processes and sessions uses the
primitives and its own cycle hook instead of `useDebugSnapshot`, because it reads three sources in
one cycle on a cadence the person in front of the panel sets. Nothing here owns data; each panel
reads its own endpoint and decides which numbers matter.

## Files

- `debug.css` — the shared stylesheet for diagnostics panels, imported first among the feature styles in
  `src/App.css` so a panel stylesheet can override it. Contains no data-specific rules.
- `DebugPanel.tsx` — `DebugHeader` (title, staleness, optional pause toggle, a `tools` slot for a
  panel-specific refresh control, refresh), `DebugSummary`, `DebugGroup`, `DebugCounters`,
  `DebugMetrics`, `DebugTable`, `DebugSortTable`, `DebugEvents`, `DebugList` (rows may carry
  `actions`), `DebugItem`, `DebugValue`, `DebugActions`, `DebugChips`, `DebugSubheading`, `StateDot`.
- `useDebugSnapshot.ts` — the polling contract below.
- `useCopyFeedback.ts` — copy-to-clipboard state and its own error slot.
- `format.ts` — bytes, counts, CPU time, durations, uptime, staleness, and `budgetTone`.

## Polling contract

Every panel uses `useDebugSnapshot(load, { intervalMs, errorMessage })`:

- Polls immediately when the panel opens, then on its own interval. Intervals differ per panel
  because their cost differs; the header states the interval in its title tooltip.
- Polling stops while the document is hidden (`useDocumentVisible`) or while the user pauses the
  panel. Pausing keeps the last snapshot on screen so a state can be inspected.
- Automatic ticks are skipped while a cycle is in flight, even when the interval is shorter than a read.
- A response is discarded when a newer request has already started, so a slow read cannot overwrite
  a fresher one.
- The header subtitle always says how current the numbers are: `sampled Ns ago`, or `paused`.
- A panel that owns its cycle keeps the same three guarantees — read on open, stop while hidden,
  drop superseded responses — and says what it does in its own README. It hides the shared pause
  button by omitting `onPauseChange` when it drives the cadence itself: Processes and sessions puts
  an **Auto** checkbox and a seconds field in its control row, beside the grouping selector, which
  also keeps the header short enough for its title at the narrowest sidebar width.

## Visual contract

- One state vocabulary in `StateDot`: `idle`/`live` green, `running` teal, `starting`/`switching`
  /`stopped` amber, `crashed`/`failed` red, anything else neutral.
- `budgetTone(value, near, over)` colours a number against a documented budget from
  [DATA-FLOW.md](/docs/DATA-FLOW.md). A panel states its thresholds as named constants next to the
  values they judge; never invent a threshold that the documentation does not back.
- The summary strip (`DebugSummary`) comes first and holds only numbers that decide whether the rows
  below are worth reading. A panel whose whole width is 220–720 px can instead use aligned
  label/value columns with the definition in a `Tooltip` overlay on each label, which is what
  Processes and sessions does to keep the space above its rows to four short rows. Detail belongs in `DebugGroup` sections; per-item detail belongs in an expanded
  `DebugItem`, which also nests a collapsible section of its own.
- A flat list a person can order uses `DebugSortTable` with `aria-sort` on the active column; an
  action that belongs to one row of a `DebugList` goes in that row's `actions` slot.
- Copyable identity (paths, ids, endpoints) uses `DebugValue` inside `div.debug-values`.

## Validation

```bash
npm run typecheck
npm run lint
npm run build
```

Rendering is checked in the running app because these panels have no DOM test harness.
