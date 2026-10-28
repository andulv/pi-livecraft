# Plans panel and pinned folders in the workspace sidebar

Status: **proposal** — no implementation is authorized by this document.

Interactive mockup: [`plans/mockups/plans-panel.html`](../mockups/plans-panel.html) — sidebar tab, plan/task status rollup, current-plan pin, changed-since-seen dots, pinned folders, and click-through into the existing file pane.

## Problem

Catherder-style projects keep work in `.catherder/plans/planNNN-<slug>/` folders (97 plan folders in the reference project). Reading a plan today means clicking through the Files tree: `.catherder` → `plans` → the one plan you are working on → `tasks/` → one task file, every time, and the tree gives no signal about which plan is active or which files changed since you last looked.

Two candidate answers were considered — generic folder pinning, and plan-aware status parsing. They are not alternatives. The panel is a folder list with an optional plan parser bolted on; the parser is what makes the list worth opening.

## Decisions taken

- Surface: **fourth workspace-sidebar tab** (`sessions | files | plans | git`), not a right-rail widget. The rail is documented as session/system tools; plans are workspace-scoped and belong beside Files and Git.
- Parsing depth: **frontmatter plus `implementation.md` task table and acceptance-criteria checkboxes**. No body/step excerpts.
- Generic pinned folders ship in the same change as the Plans tab.
- Read-only. No status write-back, no editing, no new viewer.

## Format contract observed in the wild

Verified against `/home/anders/source/agent/catherder-dev/.catherder`:

```
.catherder/
  backlog.md
  backlogs/*.md
  plans/
    archive/
    followup.md
    planNNN-<slug>/
      planNNN-spec.md            frontmatter type: plan-spec,          status: ready …
      planNNN-implementation.md  frontmatter type: plan-implementation, status: active …
      planNNN-prompt.md
      tasks/taskNNN-MM-<slug>.md frontmatter type: task, status: not-started | in-progress |
                                                            blocked | implemented | reviewed |
                                                            completed
      data/
```

Every tracked doc carries YAML frontmatter with `type`, `description`, `status`, `created`, `updated` (ISO-8601 with offset). `planNNN-implementation.md` additionally holds a `## 1. Tasks` markdown table of `` | `status` | [Task …](tasks/…) | `` rows, and `## 3. Acceptance Criteria` as `- [ ]` / `- [x]` items. Older plans use a single `planNNN.md` instead of spec/implementation, and some have no `tasks/` folder — the parser must tolerate both.

`yaml` is already a dependency and is already used for frontmatter in `src/features/conversation/markdown-frontmatter.ts`; add no new dependency.

## Architecture

```
.catherder/plans/**  ──scan──▶  server/features/plans/{plans,parse}.ts
                                      │  GET /api/plans?cwd=
                                      ▼
                              server/backend.ts  (route only)
                                      ▼
                                shared/types.ts  (PlanBundle, PlanSummary, PlanDoc, PinnedFolder)
                                      ▼
                                 src/api.ts  getPlans(cwd), getPinnedFolders / setPinnedFolders
                                      ▼
      WorkspaceSidebar.tsx ('plans' tab) ──▶ src/features/plans/PlansPanel.tsx
                                      │ single click on any doc/task path
                                      ▼
                        App.tsx viewerState.handleOpenFile ──▶ FileContentPane (existing tabs)
```

No Pi process involvement, no manager change, no database, no frontend router, no watcher.

### 1. Backend capability — `server/features/plans/`

- `plans.ts`
  - `discoverPlansRoot(cwd)`: probe, in order, `.catherder/plans`, `plans/`, `.pi/plans`; return the first existing directory or `null`. Non-catherder projects pay one `stat` per workspace switch and the tab never renders.
  - `getPlans(cwd)`: list the plans root once; for each `planNNN-*` directory read only the frontmatter block of its docs (bounded head read, stop at the closing `---`), never the body. Skip `archive/` into a separate `archived` count unless `?archived=1`. Return plan summaries, plus root-level `backlog.md` / `followup.md` / `backlogs/*.md` as ordinary entries.
  - Cost discipline: the scan is O(plan folders × doc count) frontmatter reads. Add the endpoint to the `docs/DATA-FLOW.md` catalog with its trigger list, and key any reuse on directory mtime so repeated refreshes during a tool burst do not re-read unchanged frontmatter.
- `parse.ts` — pure, no I/O, the tested core:
  - `parseFrontmatter(text)` → `{ type, description, status, created, updated }` using the existing `yaml` package; malformed or missing frontmatter degrades to `status: 'unknown'`, never throws.
  - `parseTaskTable(markdown)` → `[{ status, title, taskPath }]` from the `## Tasks` table; `parseAcceptanceCriteria(markdown)` → `{ done, total }` from `- [ ]` / `- [x]` under an "Acceptance Criteria" heading.
  - `rollupPlan(plan)` → task progress, plan-level status precedence (`blocked` > `in-progress` > `ready`/`active` > `implemented` > `reviewed`/`completed`), newest `updated` across the plan's files, and the plan number parsed from the directory name.
- Route in `server/backend.ts` (routes stay there; the module exposes no HTTP):

  ```
  GET /api/plans?cwd=&archived=0|1
  ```

  Resolve `cwd` through the existing `resolveWorkingDirectory` boundary; a path outside the workspace is rejected the same way `/api/files/list` rejects it. Types go in `shared/types.ts`.
- Pinned folders persist server-side (`server/features/plans/pinned-folders.ts`) keyed by canonical workspace path, because a pin must survive a different browser and must be resolvable before the Files tree loads. Store `{ workspacePath, entries: [{ path, label }] }`, bounded (trial: 12 entries per workspace), validated on read, path resolved through `resolveWorkspaceFilePath`. `GET`/`POST /api/pinned-folders?cwd=`.

### 2. Frontend — `src/features/plans/`

- `PlansPanel.tsx` + `plans.css`, mounted as a new `WorkspacePanel` value `'plans'` in `WorkspaceSidebar.tsx` (type at line 44; tab buttons at lines 417–455). The tab button renders only when discovery returned a root, and carries `<small>` counts exactly like Sessions and Git: badge = non-archived plan count, `.alert` treatment when a plan changed since last seen. Inactive panels unmount, as they do today.
- Panel header: plans-root path, Refresh, sort select (default *Recently updated*), status filter chips with counts (`in-progress 3 · blocked 1 · ready 5 · archived 60`).
- Plan row: plan number, `description` as title, status pill, task progress bar from the task table (`implemented 1/2`), relative `updated`.
- Row expands inline (accordion, no router) into its docs and tasks, each row showing that file's own status pill and `updated`. **Single click calls the existing `onOpenFile` prop** — the file opens in the existing `FileContentPane` tab strip, so Markdown rendering, preview/raw toggle, pin-on-double-click, zoom and refresh all come for free. No new viewer component.
- **Focused plan**: one per workspace, persisted. Auto-guess = newest `updated` among non-archived plans; the user can pin a plan explicitly from its row action. The focused plan renders expanded at the top under a "Current plan" heading, and its task progress becomes the tab badge while focused.
- **Changed-since-you-looked**: store last-seen newest `updated` per plan path in the per-workspace record; a plan whose newest value is newer gets a dot on the row and an alert count on the tab. Opening the plan's docs marks it seen. This is the answer to "what has changed" and is the reason *Recently updated* is the default sort.
- Pinned folders render in the same tab as a "Pinned" section above the plans list: each entry is a flat, one-level listing of that folder (name, size, `updated`, newest-first), rows open through the same `onOpenFile`. No tree, no recursion — the value is reachability, not another browser.
- Pin action lives in the Files panel: a folder-row action "Pin to Plans" writing through `src/api.ts`. The Plans tab is therefore *a folder panel bound to a root*; plan enrichment is the only catherder-specific layer.

### 3. State, persistence, refresh

- Panel-local state (expansion, filter, sort) lives in `PlansPanel`; state that must survive tab switches or reload lives in localStorage under `pi-livecraft.` keys, version-checked and defensive, registered in the Livecraft reset registry the way `workspace-viewer-state.ts` is.
- Focused plan and last-seen stamps are pure functions in `src/features/plans/plan-focus.ts` (no React), so the rollup/seen logic is unit-testable like `workspace-viewer-state.ts`.
- Refresh triggers: workspace switch, explicit Refresh, and the existing debounced tool-burst cascade that already refreshes `workspaceGit`. No polling, no watcher dependency (this stays independent of `workspace-watching-and-freshness.md`; when that lands, its events become one more trigger with no other change).
- `App.tsx` supplies only `workspacePath`, `onOpenFile`, and the pinned-folder callbacks. Panel rendering and logic stay in `src/features/plans/`.

## Edge cases the parser must not break on

- Plans with a single `planNNN.md` and no spec/implementation split.
- Plans with no `tasks/` folder, or with `tasks/` but no task table in the implementation doc — fall back to counting task files' own frontmatter status.
- Missing, malformed, or non-YAML frontmatter; unknown status strings (render verbatim, neutral pill, never drop the plan).
- Symlinked or partially written plan folders mid-write: a read failure marks the plan stale rather than removing it.
- `archive/` and `followup.md` are listed but never counted as active.
- Worktrees each carry their own `.catherder`; discovery is per selected workspace path, so switching worktree re-discovers rather than reusing the previous plan set.

## Files touched

| File | Action |
|---|---|
| `server/features/plans/plans.ts` | Create — discovery, bounded scan, mtime-keyed reuse |
| `server/features/plans/parse.ts` | Create — pure frontmatter / task-table / checklist parsing |
| `server/features/plans/pinned-folders.ts` | Create — per-workspace pinned folder store |
| `server/features/plans/README.md` | Create — local contract, invariants, focused tests |
| `server/backend.ts` | Add `GET /api/plans`, `GET`/`POST /api/pinned-folders` |
| `shared/types.ts` | Add `PlanBundle`, `PlanSummary`, `PlanDoc`, `PinnedFolder` |
| `src/api.ts` | Add `getPlans`, `getPinnedFolders`, `setPinnedFolders` |
| `src/features/plans/PlansPanel.tsx` + `plans.css` | Create |
| `src/features/plans/plan-focus.ts` | Create — pure focus / seen / rollup logic |
| `src/features/workspace/WorkspaceSidebar.tsx` | `'plans'` panel value, guarded tab button, panel `role='tabpanel'` wiring |
| `src/features/files/FileExplorer.tsx` | "Pin to Plans" folder action |
| `src/App.tsx` | Forward `workspacePath`, `onOpenFile`, pinned-folder callbacks |
| `docs/DATA-FLOW.md` | Add the new reads and their triggers |

## Validation

- `test/plans-parse.test.ts` — frontmatter variants, old `planNNN.md` layout, missing `tasks/`, malformed YAML, status rollup precedence, task-table and checkbox extraction.
- `test/plan-focus.test.ts` — auto-focus selection, explicit pin, changed-since-seen detection, persistence round-trip.
- Visual verification in the workspace's shared browser (load the `livecraft-browser` skill): tab appears only in plan projects, accordion expansion, single click opening in the file pane, badge counts, light/dark themes, narrow widths.
- `npm run typecheck`, `npm run lint`, `npm run format:check -- <touched paths>`, `npm test -- test/plans-parse.test.ts test/plan-focus.test.ts`.

## Explicitly out of scope

Right-rail widget placement, plan status write-back or editing, task body/step excerpts, a frontend router, a database, a filesystem watcher dependency, and any change to manager lifecycle or Pi RPC.
