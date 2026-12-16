# Browser sessions

The right-sidebar **Processes and sessions** panel lists every discovered, workspace-scoped
Chromium session, each under its own workspace row. It shows browser names for other workspaces
without connecting to them; use **Open workspace** for a registered workspace to reach its tab
list and controls. The Browser pane and viewer picker remain scoped to the
current workspace. There is no automatically launched shared browser or browser-process
diagnostics panel.

- `BrowserSessions.tsx` groups all open tabs under their session, with title, URL,
  selection highlight, and **Read-only** / **Interactive** mode. Both surfaces share
  this picker. Mode describes input in this Livecraft view, not a lock against agents
  or the state of another human's viewer. Group labels use the owning Pi session
  title from already-loaded workspace metadata (`browser-session-names.ts`), with
  the raw CLI name as a tooltip/fallback and extra-browser suffixes preserved.
  **Copy browser session ID** copies that CLI name; **Copy CLI command** copies a
  shell-quoted, workspace-scoped `playwright-cli -s=… tab-list` command, which does
  not launch or replace the browser. There is no CDP HTTP URL for these CLI servers.
- `use-browser-sessions.ts` reads on inventory mount, unconfirmed selection and manual refresh.
  Visible lists and the open picker wait five seconds after completion, then ten and
  fifteen seconds for repeated identical results. Changes, errors or a fresh mount
  reset the delay. A confirmed close removes the row immediately. The requesting pane
  or picker also refreshes its browser list. Reads after lifecycle mutations do not
  join stale pre-mutation GETs. Shared browser
  inventory GETs have one 20-second deadline, not a timeout per subscriber. Session and tab
  polls retain the previous React state for identical ordered inventories or repeated errors;
  workspace changes and recovery from an error always publish. The global
  widget makes one inventory request, not one per project. It groups results with already-loaded
  project metadata. Backend discovery is shared across panes and tabs; stale reads cannot replace a switched
  workspace's inventory. A browser the UI started itself is listed until discovery
  reports it, so a just-opened page is not dropped by an older inventory sample.
- `use-browser-lifecycle.ts` runs the create/close calls for both surfaces and reports
  which single action is in flight, so each control disables only itself. **Open a browser**
  is disabled without a selected session: the browser is named after that session, and that
  is what lets the agent take it over. Closing a browser asks first because it stops every
  tab, including an agent's work in them. The shared name formula lives in
  `shared/browser-session-name.ts`.
- `BrowserView.tsx` follows the upstream
  [Playwright dashboard](https://github.com/microsoft/playwright/tree/main/packages/dashboard)
  interaction model using Livecraft's components, not a fork of upstream's private
  dashboard protocol. Choose a tab directly in the sidebar or the viewer's session
  picker. The page has one compact toolbar, without a separate session header, tab
  strip, or status footer.
- `BrowserTabPicker.tsx` opens a non-modal dropdown over the still-live page. It
  lists every session/tab and offers a separate **Session list** action. Escape
  returns focus to the trigger; clicking or tabbing outside dismisses it. Inventory
  polling runs only while the dropdown is open. The active browser's tabs load first
  without waiting for installation-wide discovery. Its group stays first as others arrive.
  Missing tabs fall back to another existing tab without marking the browser crashed.
- `use-browser-tabs.ts` reads listed tabs while visible: the selected browser every
  three seconds and unviewed ones every fifteen. Reads do not capture pages.
  Concurrent reads share the frontend request and the backend's one-second title sample
  while page membership is unchanged. Each selection remounts the viewer's recovery reader.
- A selection opens its socket directly by browser and page ID without waiting for
  session discovery or titles. The backend still checks workspace scope. An unknown
  or provisional session is confirmed in parallel. A stale socket or stopped/crashed
  page starts reconciliation while visible (immediate, then 5 s sessions / 3 s tabs).
  Hiding the surface intentionally does not trigger discovery. The open
  picker and Processes panel remain independent. An old session list cannot reject
  a browser newly selected there before checking it. See [measurements](/plans/investigations/browser-1e-inventory.md).
- `BrowserPageView.tsx` reuses the bounded WebSocket frame/input transport in
  `src/api.ts`. Each visible page view owns the `BrowserViewerConnection` returned by
  `subscribeBrowserEvents`, even when another view targets the same page. Input, dialog
  answers and hover use only that connection; disconnected actions are dropped, never
  replayed. Each socket attempt owns its decode acknowledgements. Closing or disposing
  releases blob URLs even if a decode never settles. Disposal also cancels retries and the
  heartbeat watchdog. JPEGs arrive as WebSocket Blobs and become object URLs directly;
  the terminal's binary path still uses ArrayBuffers. The image mounts hidden with the
  surface so the first JPEG can decode without waiting for another React render. Only
  successful decode of the current outstanding frame returns credit and reveals the
  image; subsequent frames bypass React state. Firefox can reject a loaded JPEG with
  `EncodingError`. [The decoder](browser-frame.ts) retries the same image once before
  reporting a failure. A failed retry closes the socket without granting credit.
  See the [renderer comparison](/plans/investigations/browser-1a-baseline.md#browser-1c--frame-decoding).
  Hiding the document or the page surface (including the app's existing small-screen pane
  breakpoint) releases capture; returning reconnects. The last image stays undimmed
  while reconnecting after a visibility change or restarting capture for a resize.
  Input still requires a live capture. A stale socket or failed/stopped capture shows
  the disconnect overlay over the last image.
  **Interact** explicitly enables mouse, keyboard, paste, and IME input. It is not
  a lock against simultaneous agent input: coordinate with the agent. The tab picker menu also
  opens a tab (**New tab**) and closes the viewed one (**Close tab**).
  A **viewport size** selector mirrors the page's actual viewport, so an agent's resize
  is visible: a size matching a named device preset (desktop, tablet, mobile) selects it, any other
  size shows a read-only **Custom W×H** entry. Picking a preset is an explicit action
  that emulates that device size on the page via CDP for everyone viewing it; the emulation
  survives viewer reconnects without overriding later agent resizes. Selection requires a live
  stream. Where storage is available, the last pick is stored in `localStorage` only as the
  placeholder shown before the first frame, and is never re-applied over the page's current
  size.
  A **frame zoom** selector switches the capture between fitting the pane width (**Auto**,
  with a live percentage readout) and its natural pixels (**100%**, scrolled). Zoom is
  display-only and never changes the page.
  A page the user opened from the UI starts interactive and focuses its address field
  with the current value selected, so typing a URL and pressing Enter is the whole action.
  Returning to that page repeats this; switching pages starts read-only.
  While the pointer is over the frame, its page position is reported at most every
  100 ms in both modes, and the page's CSS cursor there is applied to the frame image,
  so links and controls feel like a real browser. Leaving the frame or losing the
  stream resets the cursor.
- `BrowserPageNotices.tsx` shows browser UI the frames cannot show, from the socket's
  `ui` snapshot: a hint while a native picker is open (its popup is invisible here; the
  keyboard still drives it) and the page's JavaScript dialog with its answer controls.
  Answering is offered in read-only mode too, because a dialog blocks the page and holds
  back capture, which **Interact** needs. A dialog takes focus only when the person was
  working in this page view; answering returns the keyboard to the page. The toolbar's
  bottom edge shows main-frame loading.
- Selecting a page does not change the CLI's selected tab, resize its viewport,
  navigate to a remembered URL, or close anything. Reload, navigation, and the viewport
  size preset are explicit actions; only HTTP(S) address-bar navigation is accepted.
- The **Processes and sessions** panel renders `BrowserSessions.tsx` for the current workspace and
  opens the chosen page in the Browser pane through App's shared browser/page selection. The page
  reports its effective interaction state back to App, clearing it on disconnect, hiding, or
  unmount. Switching pages starts read-only. That panel never opens a screencast of its own.

Beyond viewing, the pane can start and stop CLI-owned browsers: **Open a browser** (session
header and empty state), **Open a new tab** (session row and viewer menu), **Close tab**
(tab row and viewer menu), and **Close this browser** (session row). There are no process
metrics, grid thumbnails, recording, annotations, debugger, or agent-follow mode. Agents use
ordinary `playwright-cli` commands for the same lifecycle, and a browser started in the UI is
addressable by them under the same name.

The owning backend contract and focused tests are in
[server browser observers](/server/features/browser/README.md). URL and coordinate helpers have focused tests in `test/browser-url.test.ts` and
`test/browser-coordinates.test.ts`. `test/api-dedupe.test.ts` covers shared inventory/
viewer tab reads and their separate request causes. `test/browser-session-names.test.ts`
checks workspace-scoped title lookup, resumed sessions, suffixes, and safe command quoting.
`test/browser-inventory.test.ts` covers global project/worktree grouping and the provisional current browser.
Run `LIVECRAFT_BROWSER_TEST=1 npm test -- test/browser-pane.browser.test.mjs` with the installed
CLI and Chrome to exercise the actual pane against an isolated backend. It clicks a right-edge
button through desktop → phone → desktop changes at Auto and 100% zoom, checking both the
remote page's tally and the label pixels painted in the viewer. It also checks that
a live page does not poll inventory, that the picker discovers a new tab, and that
closing it externally restores the first available tab.
