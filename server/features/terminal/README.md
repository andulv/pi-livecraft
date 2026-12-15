# Terminal backend capability

`launcher.ts` opens an external terminal application in a validated workspace directory. An empty command selects the platform default: Linux uses `x-terminal-emulator`, WSL preserves its distribution through Windows Terminal, and native Windows tries Windows Terminal in a new window, Alacritty, WezTerm, PowerShell 7, Windows PowerShell, then Command Prompt.

Console-shell targets use the required built-in Windows PowerShell broker, hidden only while it starts the visible terminal. A custom command is a validated `{cwd}` template and is never passed through a shell. Linux and WSL retain the legacy parser: double quotes group arguments, every backslash escapes the following character, and only literal spaces split tokens. Native Windows preserves path backslashes, supports doubled quotes and the existing `\"` quoted-literal form, and treats a backslash outside quotes as an escape only before whitespace or a quote. A custom-command failure is reported directly instead of falling back to a different terminal.

HTTP routing and working-directory resolution remain in `server/backend.ts`. Main coverage: `test/terminal-launcher.test.ts`.

## Embedded terminal sessions

`session.ts` owns workspace-scoped shells inside the viewer pane — a different answer than the external launcher above, which opens the platform's own terminal app. A `TerminalSession` spawns one real PTY (`@lydell/node-pty`, prebuilt-only; the spawn seam also accepts a tmux-backed variant later) with `cwd` = the route-validated workspace, `TERM=xterm-256color`, and `COLORTERM=truecolor`. The pane drives it over one WebSocket (`GET .../socket?workspacePath=…&lastEventId=…`, owned by `socket.ts`):

- output: `pty.onData` chunks coalesce on an 8 ms flush window, land in a 256 KB ring buffer of whole chunks, and fan out to socket subscribers as output messages tagged with `id` = cumulative byte offset. A reconnect resumes from a `lastEventId` query param on the upgrade and replays only whole chunks after that offset, so a resume never duplicates output and never begins mid-escape-sequence. Subscribers without an offset get the mirror's state instead (below).
- encoding: `session.ts` emits typed status or raw bytes and their cumulative PTY offset. `socket.ts` builds the [binary frame](#binary-output) once per live output event and shares it among viewers using that format. The replay ring holds raw chunks only. Unwatched shells still update the mirror and ring but do no live encoding. Replay and mirror restoration encode only for the attaching viewer, synchronously before live subscription.
- mirror: `mirror.ts` keeps one `@xterm/headless` emulator per shell, fed every flushed chunk from spawn and every resize, with 2000 scrollback lines. It is the authoritative screen: a fresh viewer receives its serialized state (`@xterm/addon-serialize`: both buffers, cursor, and modes) as one `output` message whose `id` is the mirror's parsed offset, then the chunks it has not parsed yet, so a full-screen program restores correctly even after its first paint has left the replay buffer. A resume whose offset predates the buffer, or predates a query the mirror answered, gets RIS (`ESC c`) plus that state instead of raw chunks. While no viewer is attached the mirror answers terminal queries (cursor position, device attributes), so a shell such as `brush` that waits for one survives without the tab; with a viewer attached it stays silent, since the viewer's xterm answers. The cost is parsing all output once more in the backend, on the order of 10 MB/s per CPU-second; a chunk stays pending for the watermark gate until the mirror has parsed it, so a flood the mirror cannot keep up with pauses the shell rather than growing its queue. OSC 7 and title metadata are not part of the serialized state, so a restored pane's status line shows the workspace path until the shell's next prompt.
- backpressure: a watermark gate pauses (`pty.pause()`) past 512 KB of unflushed output or while a viewer's socket buffers more than 512 KB (polled until it drains below half), and resumes once every socket drains.
- input/resize: arrive on the same socket; `pty.write` / `pty.resize` with validated payloads (`data` ≤ 10 000 chars; `cols`/`rows` integers 1–1000; invalid messages close the socket). Resize before start is remembered and applied at spawn.
- lifecycle: `off | starting | live | exited | crashed`. Linux PTYs report signal 0 on normal exit, so only a non-zero signal counts as `crashed`. A restart clears the buffer, replaces the mirror, and resets offsets; an exited shell keeps its mirror until then, and a stop discards it. Concurrency caps at 8 sessions per workspace (routes answer 429 beyond that), and the registry kills every child when the backend exits.
- identity: `TerminalService` keeps each workspace's terminals in creation order. `GET /api/terminal/instances?workspacePath=…` lists them (`TerminalInstanceInfo`: id, name, state, shared); `POST /api/terminal/instances` registers one under a fresh ID and the lowest free `Terminal N` name without starting it; the status, start, and socket routes still create a terminal on first use of an ID (a tab restored after a backend restart). `POST .../close` ends the shell and forgets the terminal, freeing its name and slot. `GET .../status` adds `foreground` — node-pty's foreground process name when it is not the shell — so the UI can ask before closing a busy terminal.
- settings: `POST .../settings` (`{ workspacePath, name?, shared? }`) renames a terminal (1–40 characters, no control characters) or shares it with agents. Every status carries `name`, `shared`, and the latest `agentActivity`, so viewers in every window follow. Sharing is the user's consent, so this route also refuses requests without an `Origin` header — the local, non-browser clients agents can run; the request guard already refuses foreign origins. Origin is not authentication: a determined local process can forge it.

A shell keeps producing while nobody watches — unlike the browser screencast, releasing the last viewer pauses nothing. Sessions die with the backend; tmux backing is the named durability path. HTTP routing, workspace resolution, and the upgrade (origin/host guard, replay offset) stay in `server/backend.ts`.

## Binary output

One binary WebSocket message is an unsigned 64-bit big-endian cumulative PTY byte offset
(restricted to JavaScript safe integers), followed by nonempty raw bytes. This also frames
replay and mirror snapshots: **never** derive the offset from snapshot length. The viewer
requests ArrayBuffers and passes a byte view to xterm. Invalid frames trigger a reconnect
without advancing the cursor. The [shared codec](../../../shared/terminal-output.ts) defines
the format. Status, input and resize remain JSON text.

This replaces the old base64 JSON output protocol, without negotiation. Upgrade or roll back
both ends together, and reload open tabs. Plan for running PTYs to end on a backend restart.

## Observability

[`metrics.ts`](metrics.ts) accumulates numbers across all shells, including work by shells that
close between samples. The existing stability timer is the only reader. Each drain resets totals,
not live gauges or in-progress pauses. No content, names, paths, terminal IDs or agent IDs enter
the metrics. No additional polling, process reads, timers or log writes per chunk.

- `live` and `unwatched` are running shells and the subset without subscribers at sample time.
  Viewer count is already in `streams.terminal`. Minute summaries take sampled maxima of these gauges.
- `ptyBytes` and `ptyChunks` count incoming UTF-8 data. `flushes` counts batches, `unwatchedBytes`
  raw bytes flushed without subscribers, `liveEncodes` non-replay binary frames built (one per
  flush delivered to any number of sockets, zero without viewers).
- `outputMessages` and `outputBytes` count live output sent across **all** viewers. `replayBytes`
  counts socket catch-up separately. Both include the eight-byte offset but exclude status and
  WebSocket framing. They measure bytes submitted, not receipt. `restores` counts mirror serializations; `resumes`
  counts offset requests served without a mirror restore.
- `mirrorPendingBytes` is the end-of-window sum waiting for parsing; `mirrorPeakBytes` is its
  high point. `socketPeakBytes` is the largest individual post-send socket backlog observed.
- `backlogPauses` and `socketPauses` classify the **initiating** cause. `congestions` counts
  viewer congestion episodes even while already paused. `pausedMs` is elapsed shell-ms clipped
  to the window: overlapping causes on one PTY count once; two paused PTYs count twice.

Use `npm run --silent bench:terminal` for the [synthetic baseline](../../../plans/investigations/terminal-1a-baseline.md).

## Agent access

`screen.ts` lets Pi sessions read and type into terminals the user shared, through the `user_terminal` tool ([`pi-extensions/user-terminal.ts`](/pi-extensions/README.md)). The tool lists the workspace's terminals, picks the shared one (or the one it names when several are shared), and calls the routes below with its Pi session ID. These routes never create a terminal: an unknown ID answers 404 and an unshared terminal 403. Each call records `agentActivity` (`read` or `typed`, session ID, time) for the viewers. Both routes first flush pending output and wait for the mirror to parse it.

- `GET .../screen?workspacePath=…&scrollback=N` returns a `TerminalScreen` (`shared/types.ts`) read from the mirror: plain right-trimmed text of the screen and up to 1000 scrollback lines, the cursor, and whether a full-screen program owns the alternate screen. A session that never started or was stopped reads as an empty `off` screen.
- `POST .../input` (`{ workspacePath, text?, keys?, waitMs?, scrollback? }`) types `text`, then presses named `keys` (`Enter`, `Tab`, `Escape`, `Backspace`, `Delete`, `PageUp`, `PageDown`, `Up`, `Down`, `Right`, `Left`, `Home`, `End`, `C-<letter>`), encoded for the modes the running program set: cursor keys follow application cursor-key mode, and multi-line text is sent as a paste (line breaks as CR, wrapped in bracketed-paste markers when enabled). It then waits until output has been quiet for 300 ms or `waitMs` (default 2 s, max 30 s) passes and returns the screen. Exchanges run one at a time per session. Input to a shell that is not live answers 409; agents never start a shell.

These routes are reached by loopback, non-browser clients under the shared request guard, which refuses cross-origin browser writes.

Focused coverage: `test/terminal-session.test.ts`, `test/terminal-agent.test.ts`.
