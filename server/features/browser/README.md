# Agent browser observers

Livecraft discovers Chromium browsers launched by `playwright-cli` (0.1.23+).
It does not launch Chrome, own profiles, or stop agent browsers on backend exit.
A browser a person opens from the Browser pane is still a CLI-owned browser: the
backend starts and stops it through `playwright-cli`, and survives its own restarts.

- `browser-service.ts` runs `playwright-cli list --all --json` without a shell.
  Discovery is installation-wide, in-flight shared, and cached for five seconds,
  including failures. Only scoped local Chromium server descriptors are accepted.
  Workspace paths are canonicalized before filtering; HTTP clients never provide
  a connection endpoint or a library path. Public lists expose only opaque IDs and
  names, plus canonical workspace paths for the global inventory, not launch options,
  profile paths, or sockets. Both lists reuse the same discovery sample.
  The same module also runs the `open`, `tab-new`, and `close` commands for UI actions:
  a create forces fresh discovery and refuses a name that is already open, because
  `playwright-cli open` replaces that session and loses its tabs and temporary state.
  Creates are deduplicated per workspace and name, the workspace `.playwright` marker is
  ensured before `open` (CLI scope is not cwd-based), and `PLAYWRIGHT_MCP_CONFIG` defaults
  to the same automation-marker configuration the agent identity extension sets. Closing a
  page uses the observer's own Playwright `page.close()`. Only actual closure signals
  `stopped`, so a viewer's first reconciliation excludes that tab. Browser creation
  reads page IDs without title RPCs. New tabs check local membership before launch
  and immediately after, then up to four more times 250 ms apart if necessary.
  Closing a browser asks the CLI,
  which owns the session. A create forces fresh discovery. Successful close removes
  just that browser from the shared discovery result without extending its expiry.
  If another discovery raced the close, invalidate it instead.
- `playwright-browser.ts` follows upstream Playwright's `tools/utils/connect.ts`:
  load the descriptor's matching installed Playwright library and call
  `chromium.connect(endpoint)`. Native CLI socket endpoints are an upstream
  integration dependency; the matching library avoids client/server version skew.
  Only a small public API surface is used, with no copied dashboard RPC or private
  page GUIDs. A connected browser's `close()` disconnects this observer; never
  close its contexts or pages as observer cleanup.
- Connections open when a browser's tab inventory or viewer is requested, one per
  browser shared across surfaces and viewers. A live or pending observer is bound
  to its canonical workspace: tab reads, page actions and viewer upgrades there
  do not rediscover it after the inventory TTL. A new connection still requires
  discovery, as do CLI commands by name. Refresh releases observers whose descriptor
  disappeared or changed workspace. Tabs get
  backend-local opaque IDs; closure removes only that page. A browser disconnect
  drops the observer so refresh can reconnect. Tab reads share a one-second cache.
  Check membership via Playwright's local page list before reusing it: additions and
  closures invalidate the sample immediately, including when the viewer's existing
  stopped notification triggers reconciliation. This adds no page RPC.
  Each tab's title is read through a bounded RPC (two seconds by default, injectable for
  tests): a busy or dialog-blocked renderer never answers `title()`, and an unbounded wait
  would leave the shared sample — and every read that reuses it — pending forever, so the
  inventory would show "Loading tabs…" indefinitely. A timed-out tab reports an empty title.
  Failed connections are retried after a ten-second cooldown. Registry refresh drops disappeared-browser connections without killing browsers.
- `browser-session.ts` observes one page. A public Playwright CDP session captures
  JPEG frames at quality 60. Capture starts for the first viewer and stops/detaches
  after the last viewer leaves. One page-wide timer returns one Chrome credit per
  outstanding frame, even for repeated session IDs. It runs only with credits pending.
  Passive pacing is 85 ms (~12 fps). Clicks, dragging, scrolling and keyboard/text
  input can shorten it to 42 ms (~24 fps) for 300 ms from the last qualifying dispatch.
  Hover and unpressed movement do not qualify. Changing pace never restarts capture.
  The input sender must have decoded the current viewport, have no replacement frame
  queued, and have both a last ACK and any outstanding frame age within 42 ms.
  A slow viewer cannot renew that boost or veto another viewer's input. All viewers
  share the resulting rate, with independent frame credit and latest-only buffering.
  Detaching resets pacing and discards old credits. See the [rate comparison](../../../plans/investigations/browser-1d-capture.md).
  It never resizes or navigates the page on attachment; only the explicit viewport
  route emulates a device size. It stops the old capture and applies metrics on a separate,
  page-lifetime CDP session, so a reconnect cannot overwrite a later agent resize. Capture
  dimensions follow subsequent frames. Each viewer ignores pointer presses until it decodes
  a frame of the new size. Input is forwarded through CDP.
- The same module reports browser UI the screencast cannot show as a `BrowserPageUi`
  snapshot, without changing the page:
  - **Dialogs** (`alert`, `confirm`, `prompt`, `beforeunload`) come from Playwright's public
    `dialog`/`dialogclosed` page events, followed from the session's creation (first view)
    rather than only during capture: a dialog blocks `Page.enable` and `Page.startScreencast`
    until answered, and neither Chrome nor Playwright replays an already-open one, so a
    dialog opened before Livecraft first viewed the tab is not reported. Subscribing makes the
    observer one of the dialog's handlers; playwright-cli always is one (it holds dialogs as
    agent modal state), so this never changes when dialogs close. A viewer answers through
    the public `Dialog` API; each dialog has a sequence id the answer must name, so an answer
    racing the agent's cannot close the next dialog, and the CLI's modal state clears on
    `dialogclosed`.
  - **Loading** is main-frame `Page.frameStartedLoading`/`frameStoppedLoading` on the capture
    session, after a non-blocking `Page.enable` there (Playwright already enables it on its own
    session, so no browser behavior changes).
  - **Native pickers** (`<select>` popups, color and date/time pickers) render outside the
    page's paint surface. 150 ms after viewer input other than pointer movement, one
    `Runtime.evaluate` in an isolated world (`Page.createIsolatedWorld`, invisible to page
    script, recreated after navigation) asks whether the focused control is `:open`. While a
    picker is open it rechecks every second; nothing is installed in the page, and no probe
    runs while a dialog is open, since evaluation would wait for it. Pickers opened without
    viewer input are noticed only after the next viewer input; cross-origin iframes are not
    probed.
- `viewer-socket.ts` sends binary JPEGs and JSON controls. Each viewer may have
  one unacknowledged frame. New frames replace only its pending image until the
  viewer acknowledges a successful decode. After five seconds without an ACK the
  socket closes instead of granting credit. A slow viewer cannot block another.
  Input is ordered and bounded to 256 events including the in-flight dispatch.
  Hover and dialog answers do not wait in that queue. The socket sends a heartbeat
  every ten seconds and a `ui` snapshot on attach and on each change, and accepts
  validated `dialog` answers outside the input queue. Throttled `hover` positions answer
  with the page's computed CSS cursor there (`BrowserSession.cursorAt`, one `Runtime.evaluate`
  per query, one query in flight per viewer, latest position wins); malformed hovers are
  ignored and never close the socket. Only the selected page streams; inventories do not start screencasts.
  Capture and delivery counters feed the existing stability monitor without process inspection.

## Observability

[`metrics.ts`](metrics.ts) holds one fixed-size [activity window](../../../shared/browser-activity.ts)
per service. The existing stability timer drains it every 10 s. Closed pages contribute work
until the next drain. Only state and viewer gauges still need a page sample. No new timers,
processes, RPCs, payload logging or per-frame log writes.

- `frames` and `bytes` count JPEGs from CDP once per page. `live` counts active screencast
  attempts; `captureActiveMs` sums their durations across pages, clipped at window boundaries.
  Starts count start commands, restarts are the subset after the first on a page, stops count
  detachments and errors count capture setup failures. `firstFrameMaxMs` starts at that command.
- `sentFrames` and `sentBytes` count submissions across viewers, including cached frames.
  `acknowledgedFrames`, `ackMs` (total), `ackMaxMs` and `ackTimeouts` refer to the viewer
  decode acknowledgement, not the separate CDP credit or display paint. ACKs can land in a
  later window. `supersededFrames` counts pending replacements, not disconnects or viewport
  invalidations. `pendingFramesPeak` is simultaneous pending viewers and `socketPeakBytes`
  the largest individual post-send WebSocket backlog.
- Key (including text), pointer and wheel counts are accepted inputs. `inputQueuePeak`
  includes in-flight dispatch. `discardedInputs` includes validation, geometry and queue
  rejections, abandoned queued events and failed dispatches. Input and hover durations
  are completion totals, not CPU time. `coalescedHovers` counts replacements while busy.

See [performance](../../../docs/PERFORMANCE.md#reproduce-and-interpret-the-measurements)
for transport, local Chromium and inventory measurements.

## HTTP boundary

Routes and request/origin validation remain in `server/backend.ts`:

- `GET /api/browser/workspaces` lists browser IDs and names grouped by canonical workspace path.
  It does not connect to any browser.
- `GET /api/browser/sessions?workspacePath=...`
- `GET /api/browser/sessions/:browserId/tabs?workspacePath=...`
- `GET /api/browser/sessions/:browserId/tabs/:pageId/socket?workspacePath=...`
  (WebSocket frames and input)
- `POST .../:pageId/navigate` and `POST .../:pageId/reload`, with a
  `workspacePath` JSON field; navigation additionally accepts an HTTP(S) `url`.
- `POST .../:pageId/viewport` with a `workspacePath` JSON field and a validated
  `{ width, height, mobile? }` emulates a device viewport on the page. An explicit
  viewer action: the page's real size changes for everyone, unlike attachment.
- `POST /api/browser/sessions` with `{ workspacePath, sessionId }` opens a browser for one
  Pi session and answers with its opaque `browserId` and first `pageId` when discovery has
  reported them. The backend derives the CLI name from the validated session UUID; the
  client never supplies a browser name, so a UI action cannot address an unrelated browser.
- `POST /api/browser/sessions/:browserId/tabs` with `{ workspacePath, url? }` adds a tab and
  answers with its `pageId`. `POST /api/browser/sessions/:browserId/close` stops the browser.
- `POST .../:pageId/close` closes one page.

Every browser/page lookup rechecks workspace membership, and the CLI name is resolved from
the opaque ID rather than trusted from the request. A browser a person opened carries the
selected session's `livecraft-<id>` name, so that agent's next plain `playwright-cli`
command addresses it; see [browser identity](#agent-identity-and-workspace-scope).
There is no fallback shared browser, process/debug endpoint, or old
`/api/browser/instances/*` lifecycle API.

## Agent identity and workspace scope

`pi-extensions/browser-session.ts` sets `PLAYWRIGHT_CLI_SESSION` to
`livecraft-<Pi session ID>` on every `session_start`, including pooled-process
reuse, resume, and forks. It creates the workspace's empty `.playwright` marker
without replacing configuration. This marker is essential: CLI scope is not
automatically based on cwd. Unmarked/global CLI sessions are deliberately excluded.
The name formula lives in `shared/browser-session-name.ts`, used by the extension, the
create route, and the frontend labels, so a UI-opened browser is the one the agent's
default `PLAYWRIGHT_CLI_SESSION` already addresses.

The extension also defaults `PLAYWRIGHT_MCP_CONFIG` to
`pi-extensions/playwright-cli.config.json` unless the user already set it. That
config drops `--enable-automation`, disables `AutomationControlled`, and replaces
the `HeadlessChrome` user agent, because Google sign-in rejects automated browsers.
The user agent is static; bump its Chrome version if Google starts rejecting it.
A workspace `.playwright/cli.config.json` or `--config` takes precedence.

The browser skill teaches reuse, tabs, explicitly suffixed extra browser names,
and targeted cleanup. The environment is a default, not an access-control boundary:
an agent can override it with `-s`. Shub children load the identity extension too.

## Validation

`test/browser-service.test.ts` covers scoped discovery, shared reads, tab identity, unresponsive-tab
bounding, global grouping from the same discovery sample, closure, observer cleanup, capture lifecycle, and teardown during attachment, dialog
following and answer matching, main-frame loading, and picker probing (debounce, recheck,
world recreation, no probe during a dialog), plus the
UI lifecycle path: CLI-named create with the workspace marker, refusal to replace an
open name, deduplicated concurrent creates, tab creation reported by its own ID, closing
one tab without stopping the browser, and closing a browser by its resolved CLI name.
`test/browser-session-names.test.ts` also pins the shared name formula against Pi session
IDs.
`test/browser-viewer-socket.test.ts`, `test/browser-input.test.ts`,
`test/browser-coordinates.test.ts`, and `test/api-events.test.ts` cover the transport
and input, including input after reconnect. `test/pi-skills.test.ts` covers logical
session identity and marker/configuration preservation.

The opt-in `test/browser-smoke.test.ts` exercises installed CLI discovery,
connection, screencast, input, and non-destructive disconnect. Run with
`LIVECRAFT_BROWSER_TEST=1 npm test -- test/browser-smoke.test.ts`.
