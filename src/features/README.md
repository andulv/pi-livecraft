# Frontend features

Start with the area that owns the behavior. Read `App.tsx` only when state coordinates several areas; browser-to-backend calls always go through `src/api.ts`.

## Conversation loop

- `session-library/` provides the manager-independent `/sessions` page for folder browsing, literal history search and read-only saved conversations. See [session library](/src/features/session-library/README.md).
- `workspace/` selects directories and creates, reopens, or switches sessions. See [workspace and sessions](/src/features/workspace/README.md).
- `files/` browses the selected workspace's files and previews them beside the conversation, rendering Markdown through the shared conversation renderer; its tree also adds folders as sidebar tabs. See [workspace files](/src/features/files/README.md).
- `browser/` renders workspace Playwright CLI sessions, tabs, and the selected page's interactive live view. See [browser](/src/features/browser/README.md).
- `terminal/` renders workspace-scoped embedded shells in viewer-pane terminal tabs, with ordered input forwarding, resumable output, and the per-terminal switch that shares one with agents. See [terminal](/src/features/terminal/README.md).
- `atlas/` renders the workspace's Atlas map in a viewer-pane Atlas tab: a sandboxed frame with a bridge for storage, data files, and in-page questions. See [Atlas tab](/src/features/atlas/README.md).
- `composer/` prepares prompts, images, slash commands, and per-session drafts. See [composer](/src/features/composer/README.md).
- `conversation/` owns the selected session's snapshot, live-event replay, streaming state, activity, usage, tool calls, file previews, and contextual message/tool actions. See [conversation](/src/features/conversation/README.md), [conversation actions](/docs/HOW-TO-CONVERSATION-ACTION.md), and [tool presentations](/docs/HOW-TO-TOOL-PRESENTATION.md).
- `dialogs/` handles generic Pi UI requests and versioned specialized requests sent by Pi extensions. See [extension dialogs](/src/features/dialogs/README.md).

## Application controls

- `commands/` owns the command registry, palette, and keyboard normalization. See [commands](/src/features/commands/README.md).
- `settings/` edits local preferences exposed to the user. See [settings and preferences](/src/features/settings/README.md).
- `notifications/` displays transient notices and persistent errors. See [notifications](/src/features/notifications/README.md).
- `manager/` reports manager runtime changes and offers the [guarded manual restart](/src/features/manager/README.md).
- `right-sidebar/` composes workspace widgets and rail actions. See [right sidebar](/src/features/right-sidebar/README.md).

## Workspace widgets

- `git/` renders the workspace sidebar's Git tab; `quotas/`, [`providers/`](/src/features/providers/README.md), `session-environment/`, `session-analysis/`, and `terminal/` each keep their rendering and local state within their directory. `session-index/` owns the conversation's floating outline overlay.
- Their README files name the data owner, invariants, backend counterpart when one exists, and focused tests.

## Runtime diagnostics

- `debug/` holds the shell, primitives, polling, and formatting shared by every diagnostics panel. See [debug panels](/src/features/debug/README.md).
- `diagnostics/` shows the backend's and manager's operation ledgers, snapshot stages, and stability windows. See [backend diagnostics](/server/features/diagnostics/README.md).
- `processes/` is one panel for everything Livecraft started — its own runtime, the Pi processes the manager owns, the processes those sessions launched, unclaimed Pi children, and each workspace's browser sessions — grouped by workspace or flattened into a sortable grid. See [Processes and sessions](/src/features/processes/README.md).
- `browser/` also supplies the browser rows of that panel: the discovered workspace sessions, their tabs, and their create/close controls (no process metrics).

Read the [project architecture](/docs/ARCHITECTURE.md) only when a change crosses the frontend, HTTP API, manager, or Pi process boundaries.
