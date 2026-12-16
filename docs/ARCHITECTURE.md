# Project architecture

Pi Livecraft separates the interface, local HTTP API, and Pi processes so that restarting the frontend or backend does not close active sessions.

```text
React browser
        │ HTTP + WebSockets
    ▼
server/backend.ts ─── JSON Lines over local TCP ──▶ server/manager.ts ─── Pi public RPC ──▶ pi --mode rpc
                                                        ▲
                                                        │ starts; replaces only after an accepted restart
                                             server/manager-supervisor.ts
```

## Frontend

`src/App.tsx` remains the cross-cutting orchestrator: it receives the manager event stream, applies effects that span features (dialogs, Git, quotas, notifications, and manager state), and connects the panels. Workspace/session lifecycle belongs to `useWorkspaceSessions`; selected-conversation snapshots, replay, streaming, and tool execution state belong to `useConversationRuntime`. Area-specific logic and rendering live in `src/features/`:

- `browser/` — global Playwright CLI browser inventory, with workspace-scoped tabs, viewing, and input;
- `terminal/` — the viewer pane's workspace-scoped embedded shell: PTY output stream plus input forwarding, distinct from the external-launcher terminal action;
- `composer/` — input, commands, and image preparation;
- `session-library/` — independent `/sessions` page for read-only saved transcripts and on-demand search; its backend worker reads the configured session store without manager RPC.
- `conversation/` — history, activity, usage, tool calls, and inline `ask_user_question` forms;
- `dialogs/` — extension dialogs;
- `files/` — workspace file browsing and the preview pane hosting files and the browser;
- `git/` — Git widget state and diffs;
- `manager/` — persistent runtime update and restart notice;
- `right-sidebar/` — integrated widgets, rail actions, collapse state, and resizing;
- `workspace/` — directory selection and recent sessions.

Use the [`src/features/` map](/src/features/README.md) to locate frontend ownership. Features with non-obvious contracts add a short README beside their code rather than expanding this system overview.

`src/api.ts` is the frontend's only HTTP and WebSocket boundary. It owns request encoding, error conversion, manager-event parsing and validation, and the long-lived sockets: manager events arrive on one WebSocket per tab at `/api/events`, browser and terminal viewers have their own, and each is reopened with bounded backoff when it closes. On its event socket a tab names the session it shows, and the backend withholds other sessions' stream deltas from it while delivering every other event to every tab (`server/event-scope.ts`). Established WebSockets do not occupy the HTTP/1.1 request pool. The streams still share the frontend main thread and backend event loop; see [long-lived connections](/docs/DATA-FLOW.md#long-lived-connections) and [performance](/docs/PERFORMANCE.md). A hidden tab sends empty focus. On return it requests a `stream_resume` baseline of in-progress output on the same socket, ordered before new deltas. This does not replay missed lifecycle events. After a detected reconnect or a return from a hidden tab, the selected conversation reconciles durable history against a Pi snapshot. A component does not communicate directly with the manager or a Pi process.

`src/App.css` orders the stylesheets. Global and responsive rules live in `src/styles/`; feature-specific rules are colocated with their feature.

## Backend and manager

`server/backend.ts` exposes the web API, validates HTTP requests, serves the build, and pushes manager events to each tab's event socket. Every API request passes the request guard (`server/request-guard.ts`): an allowed `Host` always, an allowed `Origin` on state-changing requests (a missing `Origin` only without `Sec-Fetch-Site`, admitting local non-browser clients), and `application/json` bodies for JSON routes — so a web page cannot drive the loopback API cross-site. Domain behavior for Git, quotas, terminal launching, livecast browsers, and embedded terminals lives in `server/features/`; route definitions remain in the backend. `BrowserService` discovers CLI-owned Chromium sessions by canonical workspace and connects lazily using the browser's matching installed Playwright client. It also starts, adds tabs to, and stops those sessions through `playwright-cli` when a person acts in the Browser pane, always naming a new browser after the selected Pi session so that agent can take it over; the backend still owns no browser process or profile. Each `BrowserSession` observes one page; no browser process or profile belongs to the backend. `TerminalService` groups embedded terminal sessions by canonical workspace path and terminal ID; each `TerminalSession` owns one shell PTY, a bounded replay buffer, and socket fan-out with resumable event ids. The terminal registry kills its children when the backend exits; CLI browser processes survive observer disconnection. Other neighboring modules provide workspace files, recent sessions, and system integrations.

`server/manager.ts` is the sole owner of `pi --mode rpc` processes. `server/pi-process.ts` starts them with the extensions from `pi-extensions/` and the agent-browser skill from `pi-skills/`, inside a per-process systemd scope where a systemd user session exists (`server/pi-session-scope.ts`), which is what lets the process panel list and end everything a session launched; `server/manager-client.ts` carries backend requests over local JSON Lines. Keeping this ownership outside the backend preserves Pi sessions across backend restarts. The browser identity extension refreshes `PLAYWRIGHT_CLI_SESSION` from the logical Pi session ID on every session start/switch and ensures a `.playwright` workspace marker exists.

`server/manager-supervisor.ts` starts the manager with the SHA-256 revision of the files declared in `server/manager-runtime-files.json`. It never replaces the manager because files changed or because it crashed: replacement happens only when the manager accepts a restart request and exits with the reserved code. After a crash, the supervisor stays alive and the backend reports the outage.

`server/manager-runtime-monitor.ts` runs in the backend. It compares the running revision with the current declared files, emits `manager_status` on the event stream, and coordinates the guarded restart. The manager reconciles live Pi state and rejects the restart while work is active; the monitor rejects concurrent restart requests. Once accepted, the manager closes its Pi children before the supervisor starts the replacement; closed idle sessions remain available in history. The focused [manager lifecycle guide](/docs/MANAGER-LIFECYCLE.md) documents this contract and its validation.

Client diagnostics use `POST /api/client-log` via `src/api.ts`; structured fields are validated by `shared/client-log.ts`. JSON API calls carry an optional random `x-livecraft-request-id` (16 hex digits), forwarded in the existing manager origin for diagnostic correlation only. Diagnostic counters are page-local and do not subscribe the application root to rendering updates.

## Shared contracts

`shared/session-image.ts` defines how Pi image parts are carried as a `data` attachment or a content-addressed `imageRef`; the latter is an HTTP contract between the snapshot/event reader and the image route.

`shared/` contains types and protocols exchanged between layers. HTTP, WebSocket, manager, and RPC formats are observable contracts: an internal move must not change them implicitly. Both viewers use binary WebSocket messages for output and JSON for controls, but not the same delivery rules:

- [Browser](../server/features/browser/README.md) sends a JPEG per message. Each viewer returns one credit after decoding; the backend keeps only the newest pending image for that viewer. Capture pacing belongs to the page, not the socket.
- [Terminal](../server/features/terminal/README.md#binary-output) sends ordered bytes with an eight-byte cumulative offset. Reconnection uses replay or a mirror restore, not a frame ACK. The frontend and backend must agree on this binary-only format.

## Main flows

1. The frontend calls a function from `src/api.ts`.
2. `server/backend.ts` validates the request and handles local capabilities directly, or forwards it to the manager.
3. The manager creates, reopens, or commands the relevant Pi process.
4. Pi events travel back to the backend and then to the browser over each tab's event socket.
5. `App` updates cross-cutting state and delegates rendering to the relevant feature.

## Restart semantics

The layers restart independently. What users lose depends on which layer restarts:

| Event | Pi sessions | Browser instances | Embedded terminals | Manager event stream |
|---|---|---|---|---|
| Frontend reload | survive | survive; the pane reattaches | survive; a fresh viewer restores the mirror and catches up on output | the event socket reconnects |
| Backend restart | survive — the manager owns the processes | survive — Playwright CLI owns the browsers; viewers rediscover pages | end; reopening starts a new shell without the previous state | auto-reconnects |
| Accepted manager restart | active Pi sessions close (idle ones stay in history) | unaffected | unaffected | reconnects when the replacement starts |

A terminal replay offset only applies to its shell. Replay protects against viewer disconnects, not a backend restart.

## Where to make a change

- New contextual message or tool call action: compose it in `DefaultMessageCard` or `ToolCallCard` and reuse the conversation action styles; follow [`HOW-TO-CONVERSATION-ACTION.md`](/docs/HOW-TO-CONVERSATION-ACTION.md).
- New tool presentation: `src/features/conversation/tool-call-presentations/<tool>.ts`, register in `index.ts`, then its focused test.
- New conversation or composer behavior: the relevant feature, without growing `App` when the state is not cross-cutting.
- New palette command, widget command, or shortcut: read [`../src/features/commands/README.md`](/src/features/commands/README.md).
- New preference or persisted UI state: read [`../src/features/settings/README.md`](/src/features/settings/README.md).
- New right widget: read [`../src/features/right-sidebar/README.md`](/src/features/right-sidebar/README.md).
- Existing local capability: its module under `server/features/`, after reading [`../server/features/README.md`](/server/features/README.md).
- New local route: `server/backend.ts`, then `src/api.ts` if the frontend uses it.
- Manager or Pi process behavior: `server/manager.ts` or `server/pi-process.ts`; keep `server/manager-runtime-files.json` aligned with runtime imports.
- Manager supervision or restart protocol: `server/manager-supervisor.ts` and `server/manager-runtime-monitor.ts`, after explicit approval because this changes the interruption boundary.
