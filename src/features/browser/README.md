# Browser sessions

The Browser pane and right-sidebar **Browser sessions** widget show Chromium
sessions in the current workspace, discovered from Playwright CLI. There is no
automatically launched shared browser or browser-process diagnostics panel.

- `BrowserSessions.tsx` groups all open tabs under their session, with title, URL,
  selection highlight, and **Read-only** / **Interactive** mode. Both surfaces share
  this picker. Mode describes input in this Livecraft view, not a lock against agents
  or the state of another human's viewer. Group labels use the owning Pi session
  title from already-loaded workspace metadata (`browser-session-names.ts`), with
  the raw CLI name as a tooltip/fallback and extra-browser suffixes preserved.
  **Copy browser session ID** copies that CLI name; **Copy CLI command** copies a
  shell-quoted, workspace-scoped `playwright-cli -s=… tab-list` command, which does
  not launch or replace the browser. There is no CDP HTTP URL for these CLI servers.
- `use-browser-sessions.ts` reads on mount/manual refresh and every five seconds
  after the previous request settles, only while the document is visible. Backend
  discovery is shared across panes and tabs; stale reads cannot replace a switched
  workspace's inventory.
- `BrowserView.tsx` follows the upstream
  [Playwright dashboard](https://github.com/microsoft/playwright/tree/main/packages/dashboard)
  interaction model using Livecraft's components, not a fork of upstream's private
  dashboard protocol. Choose a tab directly in the sidebar or the viewer's session
  picker. The page has one compact toolbar, without a separate session header, tab
  strip, or status footer.
- `BrowserTabPicker.tsx` opens a non-modal dropdown over the still-live page. It
  lists every session/tab and offers a separate **Session list** action. Escape
  returns focus to the trigger; clicking or tabbing outside dismisses it. Inventory
  polling runs only while the dropdown is open.
  Missing tabs fall back to another existing tab without marking the browser crashed.
- `use-browser-tabs.ts` reads each listed browser's tabs and the selected browser's
  tabs every three seconds while the document is visible. Reads do not capture pages;
  concurrent reads share the frontend request and backend's one-second sample. Selection
  remounts the viewer's tab reader so a newly listed tab cannot be rejected by stale data.
- `BrowserPageView.tsx` reuses the bounded WebSocket frame/input transport in
  `src/api.ts`. Frames bypass React state and acknowledge after decoding. Hiding the
  document or the page surface (including the app's existing small-screen pane
  breakpoint) releases capture; returning reconnects. Lost streams disable interaction.
  **Interact** explicitly enables mouse, keyboard, paste, and IME input. It is not
  a lock against simultaneous agent input: coordinate with the agent.
- Selecting a page does not change the CLI's selected tab, resize its viewport,
  navigate to a remembered URL, or close anything. Reload/navigation are explicit
  actions; only HTTP(S) address-bar navigation is accepted.
- `BrowserSessionsWidget.tsx` opens the chosen page in the Browser pane through
  App's shared browser/page selection. The page reports its effective interaction
  state back to App, clearing it on disconnect, hiding, or unmount. Switching pages
  starts read-only. The widget never opens a screencast of its own.

The initial feature deliberately has no browser launch/stop buttons, process
metrics, grid thumbnails, recording, annotations, debugger, or agent-follow mode.
Agents use ordinary `playwright-cli` commands for lifecycle operations.

The owning backend contract and focused tests are in
[server browser observers](/server/features/browser/README.md). The frontend-only
URL and coordinate helpers have focused tests in `test/browser-url.test.ts` and
`test/browser-coordinates.test.ts`. `test/api-dedupe.test.ts` covers shared inventory/
viewer tab reads and their separate request causes. `test/browser-session-names.test.ts`
checks workspace-scoped title lookup, resumed sessions, suffixes, and safe command quoting.
