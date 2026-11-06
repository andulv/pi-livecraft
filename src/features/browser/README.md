# Browser sessions

The Browser pane and right-sidebar **Browser sessions** widget show Chromium
sessions in the current workspace, discovered from Playwright CLI. There is no
automatically launched shared browser or browser-process diagnostics panel.

- `BrowserSessions.tsx` is the compact inventory shared by both surfaces.
- `use-browser-sessions.ts` reads on mount/manual refresh and every five seconds
  after the previous request settles, only while the document is visible. Backend
  discovery is shared across panes and tabs; stale reads cannot replace a switched
  workspace's inventory.
- `BrowserView.tsx` follows the upstream
  [Playwright dashboard](https://github.com/microsoft/playwright/tree/main/packages/dashboard)
  interaction model: choose a session, then choose a tab. It uses Livecraft's
  components and styling, not a fork of upstream's private dashboard protocol.
  Tabs refresh every three seconds while visible; only the selected page streams.
  Missing tabs fall back to another existing tab without marking the browser crashed.
- `BrowserPageView.tsx` reuses the bounded WebSocket frame/input transport in
  `src/api.ts`. Frames bypass React state and acknowledge after decoding. Hiding the
  document or the page surface (including the app's existing small-screen pane
  breakpoint) releases capture; returning reconnects. Lost streams disable interaction.
  **Interact** explicitly enables mouse, keyboard, paste, and IME input. It is not
  a lock against simultaneous agent input: coordinate with the agent.
- Selecting a page does not change the CLI's selected tab, resize its viewport,
  navigate to a remembered URL, or close anything. Reload/navigation are explicit
  actions; only HTTP(S) address-bar navigation is accepted.
- `BrowserSessionsWidget.tsx` opens the chosen session in the Browser pane through
  App's selected-browser state. It never opens a screencast of its own.

The initial feature deliberately has no browser launch/stop buttons, process
metrics, grid thumbnails, recording, annotations, debugger, or agent-follow mode.
Agents use ordinary `playwright-cli` commands for lifecycle operations.

The owning backend contract and focused tests are in
[server browser observers](/server/features/browser/README.md). The frontend-only
URL and coordinate helpers have focused tests in `test/browser-url.test.ts` and
`test/browser-coordinates.test.ts`.
