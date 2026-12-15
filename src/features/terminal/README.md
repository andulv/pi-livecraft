# Terminal action

Terminal is a direct workspace action rather than a panel widget. Selecting it opens an external terminal in the current workspace and leaves the Livecraft conversation where it is.

## Where it is available

- from the right rail;
- from the command palette;
- from the editable `Open terminal` shortcut, which defaults to `Alt+T`.

Launch errors appear as regular Livecraft notifications.

## Launcher selection

With no custom command, the backend chooses the platform launcher:

- Linux uses `x-terminal-emulator` with the workspace as its working directory;
- WSL uses `wt.exe`, preserves the current distribution when available, and opens at the workspace path;
- native Windows tries Windows Terminal, Alacritty, WezTerm, PowerShell 7, Windows PowerShell, then Command Prompt, stopping at the first launcher that starts successfully. Console-shell targets use the required built-in Windows PowerShell broker, hidden only while it starts the visible terminal.

The terminal starts detached from the backend, so it remains an ordinary external application after launch.

A custom command can be entered in Settings. It must contain `{cwd}`, which the backend replaces with the validated workspace path. Double quotes group arguments; doubled quotes and the existing `\"` form produce a literal quote. Windows path backslashes remain literal, while outside quotes a backslash escapes only whitespace or a quote, so quoted drive and UNC executable paths are preserved. The template is parsed as a command and arguments, never passed through a shell. A configured command does not silently fall back when it fails.

## Ownership and data flow

`App.tsx` exposes the rail action, executes the palette command, and stores the custom template in `pi-livecraft.terminal-command`. Browser requests go through `src/api.ts`.

The [terminal backend capability](/server/features/terminal/README.md) validates the workspace and command template before spawning the external application.

Focused coverage: `test/terminal-launcher.test.ts`.

## Embedded terminal tabs

`TerminalView.tsx` renders one workspace-scoped embedded shell in a viewer-pane terminal tab — distinct from the external-launcher terminal action above, which opens the platform's own terminal app. A workspace can hold up to eight; each tab references a backend terminal ID (`terminal:<id>` in the viewer state). xterm.js (`@xterm/xterm` 6 + `@xterm/addon-fit`, 5000 scrollback lines) draws the surface; the backend PTY does the rest.

- `use-viewer-terminals.ts` owns the workspace's terminal list. The backend is its source of truth, because a terminal is shared by every Livecraft window and by agents: the list is read on mount, when the document becomes visible, and when the + menu opens, and open tabs fold their pushed status (name, sharing, state) into it. It creates a terminal (`POST /api/terminal/instances`, next free `Terminal N` name) and opens its tab; closes one by reading its status and, when `foreground` names a running program, confirming before `close` ends the shell and forgets it; restarts (stop, then start); and renames or shares through `settings`. The `new-terminal-tab` palette command creates one too.
- The status line under each terminal shows the working directory, the latest agent read or input (`Agent typed · 4s ago`, with the Pi session title when the workspace knows it), and the **Share with agents** switch. Sharing is off for every new terminal; a shared terminal's tab carries a small accent dot. The switch, the tab menu, and every window stay in step through the backend's status pushes.
- Each mounted viewer owns the connection returned by `subscribeTerminalOutput`. Its `sendInput`, `resize` and `dispose` methods apply only to that subscription, even if another viewer shows the same shell. Disposing drops queued messages, cancels retries and detaches the visibility listener without ending the shell. Both viewers still share the PTY and its dimensions. Output arrives as [binary messages](../../../server/features/terminal/README.md#binary-output) on that same WebSocket. The pane writes a byte view straight into xterm without a base64 conversion or React re-render. Every output message carries an eight-byte offset, and the subscriber tracks the last seen id so a reconnect resumes from the exclusive offset without doubling lines. The newest 64 input and resize messages wait in the viewer's reconnect queue and flush in order on reopen; unexpected socket closures are reported to the app log. Hiding the document releases the viewer socket, not the shell. Returning resumes at the same byte offset, falling back to the backend mirror if the ring has rolled over.
- Keyboard input and Ctrl+C use the viewer connection; agent input uses a separate HTTP route. Client performance windows count writes and decoded bytes at xterm submission, outstanding bytes and parser completion, not visible paint. The terminal takes focus when opened and owns its shortcuts while focused. Ctrl+C sends ETX only on keydown to interrupt the foreground process unless terminal text is selected; selected Ctrl+C, Ctrl+Shift+C, and Cmd+C retain browser copy semantics.
- Fit drives resize: a `ResizeObserver` fits the grid and reports `cols`/`rows` to the backend. Colors are read from theme variables on mount and re-read when `data-theme` flips, so both themes match without hard-coded colors. The status line starts with the workspace path and follows path-like working-directory metadata from standard OSC 7, shell-integration OSC 3008, or terminal-title updates; arbitrary application titles are ignored.
- Only the active terminal tab is mounted. Switching back, or reopening, restores the backend mirror's serialized screen, scrollback, and modes, then streams new output. A shell that exits shows a Restart affordance; a spawn failure degrades to a "Terminal unavailable" state. Sessions die with the backend restart — the restart table in docs/ARCHITECTURE.md records the asymmetry; a tab whose terminal the backend no longer knows starts a fresh shell under the next free name.

Focused coverage: `test/terminal-client.test.ts` (working-directory metadata, keyboard semantics and output parsing), `test/api-events.test.ts` (viewer isolation, reconnect, input ordering and disposal), `test/client-performance.test.ts` (xterm queue accounting), `test/workspace-viewer-state.test.ts` (tab order, closing, persistence, migration), and `test/terminal-session.test.ts` (backend contract).
