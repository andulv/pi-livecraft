# Backend capabilities

This directory contains local product capabilities used by `server/backend.ts`. The backend remains the sole HTTP routing and validation boundary; feature modules implement behavior and persistence without defining routes.

- [`agent-processes/`](/server/features/agent-processes/README.md) finds the processes Pi sessions launched by their inherited session marker or by the session scope that holds them, and terminates them on request — one tree, or everything a session's scopes hold — never Livecraft's own runtime.
- [`app-log/`](/server/features/app-log/README.md) owns the persistent JSONL app log for post-hoc stability analysis and the client error reporting endpoint contract.
- [`atlas/`](/server/features/atlas/atlas.ts) reads a workspace's generated Atlas files (`.atlas/atlas.html`, `diffs.json`, `source.json`, by allow-listed name) and their status for the viewer's Atlas tab; the Atlas Pi extension builds them.
- [`basalt/`](/server/features/basalt/README.md) reads Basalt server details on demand through a Pi session's Basalt extension for the quota card's live line and details dialog.
- [`browser/`](/server/features/browser/README.md) discovers workspace-scoped Playwright CLI browsers and observes selected pages without owning the browser processes.
- [`diagram/`](/server/features/diagram/README.md) renders workspace `.reladraw` diagrams to SVG for the file viewer.
- [`extension-settings/`](/server/features/extension-settings/README.md) reads and writes the settings document that Pi extensions publish to Pi's agent directory.
- [`git/`](/server/features/git/README.md) reads and mutates the selected repository.
- [`projects/`](/server/features/projects/README.md) resolves plain projects and creates new folders, initialized repositories, or clones.
- [`pi-settings/`](/server/features/pi-settings/README.md) reads and writes Pi's own global and project `settings.json` files, shared with the `pi` command line.
- [`quotas/`](/server/features/quotas/README.md) caches provider reports and coordinates refreshes through the manager.
- [`providers/`](/server/features/providers/README.md) keeps the newest provider and login report and runs Pi's `pi auth` login and logout commands.
- [`session-library/`](/server/features/session-library/README.md) owns the manager-independent saved-session catalog, read-only branch reads and lazy literal search worker.
- [`session-environment/`](/server/features/session-environment/README.md) caches loaded tools and context files and coordinates refreshes through the manager.
- [`terminal/`](/server/features/terminal/README.md) launches an external terminal application in the workspace directory and owns workspace-scoped embedded shell sessions (PTY + replay buffer) for the viewer-pane Terminal tab, plus their names, the per-terminal share-with-agents setting, and the rendered-screen and input routes behind the `user_terminal` Pi tool.
- [`vscode/`](/server/features/vscode/README.md) launches a branded VS Code window for a worktree.
- [`diagnostics/`](/server/features/diagnostics/README.md) keeps bounded, content-free backend counters, recent snapshot stages, and the operation ledger that attributes Git processes, manager RPCs, and session-store scans — plus, in the manager process, Pi processes and Pi RPCs — to their triggering route and cause for `GET /api/diagnostics`; `operations.ts` is also a manager runtime file; its README records the retention, correlation, and overhead policy.

These modules do not own Pi processes. All Pi commands continue through `server/manager-client.ts` to `server/manager.ts`.

## Add a backend capability

Place behavior and persistence in the narrowest `server/features/<feature>/` module. Keep HTTP paths, working-directory resolution, request parsing, and trust-boundary validation in `server/backend.ts`; capability modules do not define routes. If the browser consumes the capability, add its request wrapper to `src/api.ts` and put shared response shapes in `shared/` only when they cross layers.

Follow the [data-flow rules](/docs/DATA-FLOW.md) and add the capability's catalog and trigger rows. Measure each new process spawn, file scan, or other expensive operation once at its chokepoint with `measureOperation`, as described in the [operation ledger](/server/features/diagnostics/README.md#operation-ledger), and give each new frontend trigger its own `RequestCause`. Reuse `ManagerClient` when the capability needs Pi. Do not start or own a Pi process from a feature module. Add a focused test beside the existing backend tests for parsing, persistence, or external-command behavior, then link the capability README from this index.
