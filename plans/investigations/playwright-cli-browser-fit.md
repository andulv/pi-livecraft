# Playwright CLI discovery and dashboard fit

Point-in-time investigation: 2026-11-06. This is evidence for a design decision,
not an implementation contract. No application behavior was changed.

## Decision

Use upstream Playwright CLI session discovery rather than introducing a custom
agent-facing browser CLI. Its dashboard is a viable candidate for an expanded
Browser surface, but not yet a confirmed drop-in replacement for the narrow viewer.

The proposed direction is:

- Agents launch and drive browsers with ordinary `playwright-cli` commands.
- Livecraft supplies a unique default CLI session name per Pi session, not per
  workspace or CDP port. Additional browsers use explicitly named sessions.
- Livecraft discovers sessions with `playwright-cli list --all --json` and maps
  names to known Pi sessions. It need not duplicate the browser registry.
- Playwright owns browser daemons; Livecraft owns dashboard integration and its
  policy for retaining or closing its agents' sessions.
- Start with the unmodified upstream dashboard in an expanded view. Do not fork
  its UI or depend on private WebSocket messages to obtain a narrow custom viewer.

This changes the earlier recommendation to keep Livecraft as the default Chrome
launcher. Actual CLI and dashboard capabilities make delegation more attractive.

## Versions and evidence

Executed locally with:

- `@playwright/cli` **0.1.18**.
- Bundled `playwright` / `playwright-core` **1.63.0-alpha-2026-08-05**.
- Installed Chrome, with no dependency or browser installation.

Public research and the CLI update notice identified 0.1.23 as the newer CLI
release. It was **not installed or tested**. Current upstream source and docs can
be ahead of the installed code; they are not proof of released behavior.

Local experiments used two disposable marked workspaces, separate CLI-owned
Chrome instances, and a uniquely named CDP attachment to Livecraft's shared
browser. The shared browser was the only browser used to view the dashboard.
The CLI-owned browsers contained only disposable test pages.

## Results

| Question | Evidence | Result |
| --- | --- | --- |
| Discover sessions created independently in different workspaces? | Started `lc-probe-a` and `lc-probe-b` from separate directories, each containing `.playwright`; ran `list --all --json`. | Pass: both appeared, together with the shared-browser attachment. |
| List just the current workspace? | Ran plain `list --json` in each marked directory. | Pass: each returned its own session. |
| Is a session name globally addressable? | Ran `-s=lc-probe-a tab-list` from workspace B. | No: it reported that the browser was not open. Commands must resolve the same workspace scope. |
| Are arbitrary unmarked directories isolated? | Ran plain `list` from two unrelated unmarked directories. | No: both saw the same global/hash-scoped attachment. |
| Structured output suitable for integration? | Inspected actual JSON, not just help text. | Yes; browser records, server descriptors, and channel candidates are separate collections. |
| Multiple tabs? | Created a second tab in A; changed its title/content. | Pass: CLI and dashboard both listed the tabs and updated title. |
| Dashboard spans workspaces? | Started `show` from A. | Pass: A, B, and the attached Livecraft browser all appeared. |
| Embed in a different localhost origin? | Inserted a dashboard iframe into a real page loaded from Livecraft's origin. | Pass: HTTP, WebSocket, session list, screencast, and input worked. |
| View a CDP-attached browser? | Selected the shared browser's original new-tab page in the dashboard. | Pass: selection, URL, and decoded screencast were present. |
| Human input through the embedded stream? | Enabled interactive mode, clicked a streamed input, typed `dashboard-ok`, and clicked a counter button. | Pass: agent-side CLI read the input value and counter `1`. |
| Does human tab selection change the CLI-selected tab? | Selected A's first tab in the dashboard, then ran CLI `tab-list`. | No: CLI still selected A's second tab. Viewing and automation selection are independent. |
| Reveal an existing session? | Ran `-s=lc-probe-a show --json` while the HTTP dashboard was running. | Reused the existing dashboard process and selected A's first tab. Not a tested URL deep-link API. |
| Browsers survive dashboard shutdown? | Terminated the test dashboard processes, then ran a browser command. | Pass: the CLI-owned browser was still usable. No real Livecraft backend or manager restart was performed. |
| Stop only one browser? | Ran `close` by name from its owning workspace. | Pass: only that session disappeared. |
| Comfortable in a narrow pane? | Sized iframe to 520 px. | Weak fit: default sidebar used about 320 px, leaving a 174 px wide streamed page. Resizing sidebar to its observed minimum of about 220 px left a 274 px wide page. |

### Discovery output: important correction

The installed version returned approximately this shape:

```json
{
  "browsers": [
    {
      "name": "lc-probe-a",
      "workspace": "<workspace-directory>",
      "status": "open",
      "browserType": "chrome",
      "userDataDir": null,
      "headed": false,
      "persistent": false,
      "attached": false,
      "compatible": true,
      "version": "1.63.0-alpha-2026-08-05"
    }
  ],
  "servers": [
    {
      "title": "lc-probe-a",
      "workspaceDir": "<workspace-directory>",
      "endpoint": "<local-playwright-browser-socket>",
      "playwrightVersion": "1.63.0-alpha-2026-08-05",
      "playwrightLib": "<installed-core-path>",
      "browser": {
        "guid": "<browser-guid>",
        "browserName": "chromium",
        "launchOptions": {}
      }
    }
  ],
  "channelSessions": []
}
```

`browsers[]` does not contain a browser PID or CDP URL. However, contrary to the
initial research summary, `servers[]` **does expose connection endpoints** in this
installed version. These were local Playwright Unix sockets, not HTTP CDP URLs.
Do not feed them to Livecraft's current CDP viewer or assume their representation
is stable. Delegate viewing to the dashboard unless a separately verified public
connection contract is needed.

The real `servers[]` output also contained launch options. Avoid indiscriminate
logging of discovery output: future sessions could carry sensitive configuration.
`channelSessions[]` includes attachable local browser profiles, not necessarily
active agent sessions. Do not count all three collections as independent browsers.

This discovers CLI sessions accessible through the current user's registry, not
arbitrary Chrome processes, other OS users, or unrelated containers. Multiple
attachments can also refer to one underlying browser; a CLI session count is not
necessarily a process count.

## Session identity and workspace scope

Installed `tools/cli-client/registry.js` establishes:

1. Explicit `-s` overrides `PLAYWRIGHT_CLI_SESSION`; otherwise the name is `default`.
2. Workspace discovery walks up at most ten levels looking for `.playwright`.
3. Without that marker, the registry key falls back to a hash of the installed
   package root, not a hash of the current directory.
4. Names are scoped within that workspace/key.

The current Livecraft checkout was in the unmarked/global scope in this test.
A future implementation must not assume that every repository is automatically
an independent Playwright workspace.

Two reasonable integration requirements are therefore:

- Globally unique Livecraft-prefixed session names derived from Pi session identity.
- Deliberate, stable workspace-marker provisioning, or explicit handling of the
  fallback scope. Creating a marker after a browser is already running changes
  how ordinary CLI commands find it.

The CLI does not infer agent ownership from the launching process. A naming
convention or a small association with existing Pi session records remains
necessary. This is much smaller than a custom browser CLI or browser registry.
Instructions and names are coordination conventions, not access-control barriers
against agents with unrestricted shell access.

## Dashboard integration constraints

### Supported outer interface, private inner protocol

The tested public command was:

```bash
playwright-cli show --port=0 --host=127.0.0.1
```

It runs an HTTP dashboard and prints its local listening URL. Session-specific
`show` can reuse the dashboard singleton. Integration must account for an already
running dashboard rather than assuming every invocation creates a fresh server
with the requested options.

A real cross-origin iframe worked. The tested response had no CSP frame-ancestor
restriction or `X-Frame-Options` header. This proves current compatibility, not a
promised embedding API. There is no verified stable session-filter URL, UI theming
bridge, or public dashboard event/message API.

Prefer embedding the complete dashboard and keeping it separately versioned over
patching its DOM, importing its internals, or reproducing its WebSocket protocol.

### Global visibility and attached-browser ownership

Installed `RegistrySessionProvider.sessions()` flattens browser descriptors from
all workspaces. The workspace/session passed to `show` is a reveal target, not an
exclusive filter. The dashboard can therefore expose non-Livecraft sessions
belonging to the same OS user.

Its UI also offers **Close session** for CDP attachments. Source inspection found
`closeSession()` closing browser contexts without an ownership distinction in
that layer. Do not assume the dashboard's close action has the non-destructive
semantics of CLI `detach`. Destructive behavior was deliberately not tested on
Livecraft's shared browser.

A migration toward CLI-owned browsers fits this model better than retaining a
mixture of unprotected user-owned and Livecraft-owned attachments.

### Security and process ownership

The installed HTTP server checks allowed Host headers and uses an unpredictable
WebSocket path. Its inspected upgrade handler did not enforce an Origin allowlist.
The iframe's separate listener does not inherit Livecraft's request guard.
Keep it on `127.0.0.1`; do not treat successful embedding as a completed security
review or broaden network exposure.

Browser daemons outlive the commands that create them. Dashboard shutdown did not
stop a test browser. This is useful for backend-restart survival, but means a
Livecraft cleanup policy is still needed. Never use `kill-all` or unscoped bulk
shutdown for application cleanup; target known names in their original scope.

The browser listing is not a process-monitoring API. Retaining Livecraft's detailed
Chrome subprocess/CPU diagnostics would require additional supported information
or accepting reduced diagnostics.

### Layout and interaction

The installed dashboard has a resizable session sidebar, but is not naturally a
small embedded viewport. The measured 520 px case was cramped even after reducing
the sidebar. A full-width Browser mode, expandable pane, or separate app tab is a
better initial integration than an iframe forced into the existing narrow pane.

The dashboard has an explicit interactive-mode toggle. That controls human input,
not an exclusive agent/human lock. Human-selected and CLI-selected tabs were
independent in the experiment. Do not promise automatic agent-following or a
coordinated takeover protocol without further work.

## Failed probes and remaining uncertainty

- A synthetic parent page made with Playwright route fulfillment caused Chrome to
  block the iframe with a local-network-access message. Repeating from a genuinely
  loaded Livecraft localhost page passed. The synthetic failure is not evidence
  that real embedding fails.
- Browser-independent globals such as `URL` and `console.log` output were not usable
  as assumed in CLI `run-code`; later probes returned values explicitly and used
  browser evaluation where appropriate. These were probe-harness corrections.
- Ordinary locator clicks on the dashboard's **Close session** button timed out
  because its browser icon intercepted pointer events. The button's lifecycle
  behavior was not validated through the UI; targeted CLI `close` was validated.
  Do not label human closing definitively broken from this automation result.
- Only the installed 0.1.18 release was exercised. The newer release may change
  discovery fields, dashboard layout, embedding behavior, and shutdown details.
- Crash recovery, sustained resource use, many concurrent sessions, browser-version
  mixtures, persistence/login workflows, and explicit agent-following were not tested.
- There is no tested mechanism to restrict the upstream dashboard to Livecraft's
  sessions or safely intercept its close actions.

## Recommended next step

With approval, install a pinned current CLI release into a temporary isolated
prefix, without replacing the global installation. Repeat the discovery, iframe,
input, narrow-layout, close-button, and shutdown tests against that exact release.

If it passes, implement a small opt-in integration: unique per-Pi CLI session names,
clear workspace scoping, lightweight structured discovery, and an expanded
upstream dashboard surface. Retire predicted-CDP environment instructions for
that path. No custom agent-facing CLI or MCP is needed.

If narrow layout or strict session filtering is non-negotiable and unsupported,
the dashboard is a partial fit: use it as an expanded companion surface rather
than forking it or immediately replacing the existing viewer.

## Cleanup and artifacts

All test CLI sessions were closed or detached by exact name. Both test dashboard
processes were stopped. A final `list --all --json` contained no browser sessions
or registered browser servers. The shared Livecraft browser remained live on its
original new-tab page with its original 1920×1080 viewport and capture settings.
No manager/backend restart, dependency installation, or global kill command ran.

Disposable probe scripts and an embedded-dashboard screenshot remain under
`/tmp/livecraft-playwright-probe.VQvQAo/`; these are temporary evidence, not committed
artifacts. Existing unrelated repository changes were preserved.

## Sources

Executed behavior takes precedence over current documentation in this report.
Relevant upstream entry points:

- [CLI sessions and dashboard](https://playwright.dev/agent-cli/sessions)
- [CLI attach and detach](https://playwright.dev/agent-cli/commands/attach)
- [CLI command reference](https://playwright.dev/agent-cli/capabilities)
- [Session registry source](https://github.com/microsoft/playwright/blob/main/packages/playwright-core/src/tools/cli-client/registry.ts)
- [CLI command implementation](https://github.com/microsoft/playwright/blob/main/packages/playwright-core/src/tools/cli-client/program.ts)
- [Dashboard session provider](https://github.com/microsoft/playwright/blob/main/packages/playwright-core/src/tools/dashboard/registrySessionProvider.ts)
- [Dashboard application](https://github.com/microsoft/playwright/blob/main/packages/playwright-core/src/tools/dashboard/dashboardApp.ts)

The installed implementation was read from the global `@playwright/cli` package's
bundled `playwright-core/lib/tools/cli-client/` and the corresponding dashboard and
HTTP-server sections of `playwright-core/lib/coreBundle.js`.
