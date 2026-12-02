# Debug panels

Shared shell, primitives, polling, and formatting for the panels that explain what the running
application is doing: [Diagnostics](/src/features/diagnostics/DiagnosticsWidget.tsx) and the
[Pi process](/src/features/pi-processes/README.md) panel. The
[Agent process](/src/features/agent-processes/README.md) panel uses the primitives but not the
polling hook, because it reads only when the user presses Scan. Browser sessions use their own
workspace inventory, not a process diagnostics panel. Nothing here owns data; each panel reads
its own endpoint and decides which numbers matter.

## Files

- `debug.css` — the shared stylesheet for diagnostics panels, imported first among the feature styles in
  `src/App.css` so a panel stylesheet can override it. Contains no data-specific rules.
- `DebugPanel.tsx` — `DebugHeader` (title, staleness, pause, refresh), `DebugSummary`, `DebugGroup`,
  `DebugCounters`, `DebugMetrics`, `DebugTable`, `DebugEvents`, `DebugList`, `DebugItem`,
  `DebugValue`, `DebugActions`, `DebugChips`, `DebugSubheading`, `StateDot`.
- `useDebugSnapshot.ts` — the polling contract below.
- `useCopyFeedback.ts` — copy-to-clipboard state and its own error slot.
- `format.ts` — bytes, counts, CPU time, durations, uptime, staleness, and `budgetTone`.

## Polling contract

Every panel uses `useDebugSnapshot(load, { intervalMs, errorMessage })`:

- Polls immediately when the panel opens, then on its own interval. Intervals differ per panel
  because their cost differs; the header states the interval in its title tooltip.
- Polling stops while the document is hidden (`useDocumentVisible`) or while the user pauses the
  panel. Pausing keeps the last snapshot on screen so a state can be inspected.
- A response is discarded when a newer request has already started, so a slow read cannot overwrite
  a fresher one.
- The header subtitle always says how current the numbers are: `sampled Ns ago`, or `paused`.

## Visual contract

- One state vocabulary in `StateDot`: `idle`/`live` green, `running` teal, `starting`/`switching`
  /`stopped` amber, `crashed`/`failed` red, anything else neutral.
- `budgetTone(value, near, over)` colours a number against a documented budget from
  [DATA-FLOW.md](/docs/DATA-FLOW.md). A panel states its thresholds as named constants next to the
  values they judge; never invent a threshold that the documentation does not back.
- The summary strip comes first and holds only numbers that decide whether the rows below are worth
  reading. Detail belongs in `DebugGroup` sections; per-item detail belongs in an expanded
  `DebugItem`.
- Copyable identity (paths, ids, endpoints) uses `DebugValue` inside `div.debug-values`.

## Validation

```bash
npm run typecheck
npm run lint
npm run build
```

Rendering is checked in the running app because these panels have no DOM test harness.
