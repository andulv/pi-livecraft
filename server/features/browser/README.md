# Agent browser observers

Livecraft discovers Chromium browsers launched by `playwright-cli` (0.1.23+).
It does not launch Chrome, own profiles, or stop agent browsers on backend exit.

- `browser-service.ts` runs `playwright-cli list --all --json` without a shell.
  Discovery is installation-wide, in-flight shared, and cached for two seconds,
  including failures. Only scoped local Chromium server descriptors are accepted.
  Workspace paths are canonicalized before filtering; HTTP clients never provide
  a connection endpoint or a library path. Public lists expose only opaque IDs and
  names, not launch options, profile paths, or sockets.
- `playwright-browser.ts` follows upstream Playwright's `tools/utils/connect.ts`:
  load the descriptor's matching installed Playwright library and call
  `chromium.connect(endpoint)`. Native CLI socket endpoints are an upstream
  integration dependency; the matching library avoids client/server version skew.
  Only a small public API surface is used, with no copied dashboard RPC or private
  page GUIDs. A connected browser's `close()` disconnects this observer; never
  close its contexts or pages as observer cleanup.
- Connections open when a browser's tab inventory or viewer is requested, one per
  browser shared across surfaces and viewers. Tabs get
  backend-local opaque IDs; closure removes only that page. A browser disconnect
  drops the observer so refresh can reconnect. Tab reads share a one-second cache.
  Registry refresh drops disappeared-browser connections without killing browsers.
- `browser-session.ts` observes one page. A public Playwright CDP session captures
  JPEG frames at quality 60, with acknowledgements paced to roughly 12 fps. Capture
  starts for the first viewer and stops/detaches after the last viewer leaves.
  It never resizes or navigates the page on attachment. Page URLs and capture
  dimensions follow the actual page. Input is forwarded through CDP.
- `viewer-socket.ts` retains the existing binary-frame transport, one outstanding
  frame credit per viewer, bounded ordered input, heartbeat, and acknowledgement
  timeout. Only the selected page streams; inventories do not start screencasts.
  Capture counters feed the existing stability monitor without process inspection.

## HTTP boundary

Routes and request/origin validation remain in `server/backend.ts`:

- `GET /api/browser/sessions?workspacePath=...`
- `GET /api/browser/sessions/:browserId/tabs?workspacePath=...`
- `GET /api/browser/sessions/:browserId/tabs/:pageId/socket?workspacePath=...`
  (WebSocket frames and input)
- `POST .../:pageId/navigate` and `POST .../:pageId/reload`, with a
  `workspacePath` JSON field; navigation additionally accepts an HTTP(S) `url`.

Every browser/page lookup rechecks workspace membership. Closing the viewer only
disconnects capture. Browser/tab creation and shutdown remain CLI operations.
There is no fallback shared browser, process/debug endpoint, or old
`/api/browser/instances/*` lifecycle API.

## Agent identity and workspace scope

`pi-extensions/browser-session.ts` sets `PLAYWRIGHT_CLI_SESSION` to
`livecraft-<Pi session ID>` on every `session_start`, including pooled-process
reuse, resume, and forks. It creates the workspace's empty `.playwright` marker
without replacing configuration. This marker is essential: CLI scope is not
automatically based on cwd. Unmarked/global CLI sessions are deliberately excluded.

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

`test/browser-service.test.ts` covers scoped discovery, shared reads, tab identity,
closure, observer cleanup, capture lifecycle, and teardown during attachment.
`test/browser-viewer-socket.test.ts`, `test/browser-input.test.ts`,
`test/browser-coordinates.test.ts`, and `test/api-events.test.ts` cover the transport
and input, including input after reconnect. `test/pi-skills.test.ts` covers logical
session identity and marker/configuration preservation.

The opt-in `test/browser-smoke.test.ts` exercises installed CLI discovery,
connection, screencast, input, and non-destructive disconnect. Run with
`LIVECRAFT_BROWSER_TEST=1 npm test -- test/browser-smoke.test.ts`.
