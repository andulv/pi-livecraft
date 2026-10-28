# Plans panel and pinned folders in the workspace sidebar

Status: **proposal** — no implementation is authorized by this document.

Interactive mockup: [`plans/mockups/plans-panel.html`](../mockups/plans-panel.html) — dynamic tab strip with one tab per added folder and a More dropdown, a single-plan status/progress card above that folder's tree, progress tab badge, "Add folder to sidebar" from the Files tree, and click-through into the existing file pane.

## Problem

Catherder-style projects keep work in `.catherder/plans/planNNN-<slug>/` folders (97 plan folders in the reference project). Reading a plan today means clicking through the Files tree: `.catherder` → `plans` → the one plan you are working on → `tasks/` → one task file, every time, and the tree gives no signal about which plan is active or which files changed since you last looked.

Two candidate answers were considered — generic folder pinning, and plan-aware status parsing. They are not alternatives. The panel is a folder list with an optional plan parser bolted on; the parser is what makes the list worth opening.

## Decisions taken

- **One sidebar tab per added folder.** The workspace sidebar tab strip (`sessions | files | git`) becomes dynamic: Sessions, Files, then one tab per folder the user added, then Git. A folder tab is a subview of the same tree the Files browser shows, rooted at that folder.
- **Plan support is an attachment, and it describes ONE plan.** The folder behind a tab is recognised as a **single plan folder** (`.catherder/plans/planNNN-<slug>/`). When it is, the tab renders a status/progress card for **that plan and its tasks** above the tree. No plan list, no plan picker, no search, no status filters — those belong to the Files browser, not to a tab about one plan. Non-plan folders get the listing only.
- **Multiple plan tabs are allowed.** Pinning two plan folders gives two independent cards; each tab badge shows that plan's task progress (`2/4`) and takes the alert treatment when the plan changed since the user last looked.
- **Naming:** the action is **"Add folder to sidebar"**, not "pin". "Pin" already means pinning a preview tab in the viewer pane (`FileExplorer.onPinFile` → `viewerState.handlePinTab('file:…')`); reusing the word would set the wrong expectation.
- **Overflow:** folder tabs share the strip with the fixed tabs and are partitioned by available width — the widest-fitting prefix stays visible, the rest collapse into a keyboard-accessible More dropdown, reusing the width-partition pattern already used for worktree cards (`src/features/workspace/workspace-navigation.ts`). Folder tabs are capped (trial: 6).
- **Auto-add:** when project discovery finds a plans root, the tab for its most recently updated non-archived plan folder is created on first run for that workspace, so the current plan is one click away without hunting through `.catherder/plans`.
- Parsing depth: **frontmatter plus `implementation.md` task table and acceptance-criteria checkboxes**. No body/step excerpts. Read-only: no status write-back, no editing, no new viewer.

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
.catherder/plans/planNNN-*/**  ──read──▶  server/features/plans/{plans,parse}.ts
                                      │  GET /api/plans?cwd=&path=
                                      ▼
                              server/backend.ts  (route only)
                                      ▼
                  shared/types.ts  (PlanBundle, PlanSummary, PlanDoc, FolderTab)
                                      ▼
                                 src/api.ts  getPlan(cwd, path), getFolderTabs / setFolderTabs
                                      ▼
      WorkspaceSidebar.tsx (dynamic tab strip) ──▶ folder tab panel
                                      │                    │
                          FileExplorer(rootPath)   PlanCard.tsx (plan folders only)
                                      │ single click on any file
                                      ▼
                        App.tsx viewerState.handleOpenFile ──▶ FileContentPane (existing tabs)
```

No Pi process involvement, no manager change, no database, no frontend router, no watcher.

### 1. Backend capability — `server/features/plans/`

- `plans.ts`
  - `getPlan(cwd, path)`: decide whether **one** folder is a plan folder — its name matches `planNNN-<slug>` and it contains `planNNN*.md` docs or a `tasks/` directory. If it is, read only the frontmatter block of its docs and task files (bounded head read, stop at the closing `---`), never the body, and return one `PlanBundle`. If it is not, return `null` and the tab renders the plain listing.
  - `findActivePlan(cwd)`: for auto-add only — the newest non-archived plan folder under a plans root (`.catherder/plans`, `plans/`, `.pi/plans`). One directory listing plus the newest `updated` of each candidate's own frontmatter; it never becomes a plan list in the UI.
  - Cost discipline: the read is O(docs + task files) frontmatter reads for **one** plan, not a scan of every plan in the project. Add the endpoint to the `docs/DATA-FLOW.md` catalog with its trigger list, and key any reuse on directory mtime so repeated refreshes during a tool burst do not re-read unchanged frontmatter.
- `parse.ts` — pure, no I/O, the tested core:
  - `parseFrontmatter(text)` → `{ type, description, status, created, updated }` using the existing `yaml` package; malformed or missing frontmatter degrades to `status: 'unknown'`, never throws.
  - `parseTaskTable(markdown)` → `[{ status, title, taskPath }]` from the `## Tasks` table; `parseAcceptanceCriteria(markdown)` → `{ done, total }` from `- [ ]` / `- [x]` under an "Acceptance Criteria" heading.
  - `rollupPlan(plan)` → task progress, plan-level status precedence (`blocked` > `in-progress` > `ready`/`active` > `implemented` > `reviewed`/`completed`), newest `updated` across the plan's files, and the plan number parsed from the directory name.
- Route in `server/backend.ts` (routes stay there; the module exposes no HTTP):

  ```
  GET /api/plans?cwd=&path=
  ```

  Resolve `cwd` through the existing `resolveWorkingDirectory` boundary and `path` through the same workspace-path guard `/api/files/list` uses, so a plan read can never escape the workspace. Types go in `shared/types.ts`.
- Folder tabs persist server-side (`server/features/plans/folder-tabs.ts`) keyed by canonical workspace path, because a tab must survive a different browser and must be resolvable before the tree loads. Store `{ workspacePath, tabs: [{ path, label }] }`, bounded (trial: 6 per workspace), validated on read, each path resolved through `resolveWorkspaceFilePath`. `GET`/`POST /api/folder-tabs?cwd=`.

### 2. Frontend — dynamic tab strip and folder tabs

- `src/features/workspace/folder-tabs.ts` (pure, no React) owns the tab model: ordering, the cap, label derivation from the folder name, and the width partition that decides which folder tabs render inline and which collapse into the More dropdown. It mirrors how `workspace-navigation.ts` partitions worktree cards, and its bounds are unit-tested the same way.
- `WorkspaceSidebar.tsx` widens `WorkspacePanel` from `'sessions' | 'files' | 'git'` to that union plus `folder:<id>`. Tab buttons render from the model, with `<small>` badges (folder tab badge = non-archived plan count, `.alert` when something changed since last seen) and a `✕` remove action. Inactive panels unmount, as they do today.
- `FileExplorer.tsx` gains one prop, `rootPath` (default `''`). `listWorkspaceFiles(cwd, path)` already takes a relative path, so a folder-rooted listing is path prefixing, not a second explorer. Each folder tab owns its own explorer instance, so listings, expansion, selection, filter, and scroll survive tab switches the way the Files explorer survives panel switches today. Only the active root refreshes; hidden roots get a dirty flag and refresh on activation.
- "Add folder to sidebar" is a folder-row action in the Files tree, writing through `src/api.ts`. The label avoids "pin", which already means pinning a viewer tab.

### 3. Plan card component (attached to single-plan tabs)

`src/features/plans/PlanCard.tsx` + `plans.css` render above the folder tree in a plan-folder tab, collapsed to a one-line status strip when the user collapses it. Everything on it is about **this** plan:

- Plan number, `description` as title, plan status pill, task progress bar with `done/total`, acceptance-criteria count from the implementation doc (`5/9`), and the newest `updated` across the plan's files.
- Blocked / in-progress task lines, and a **Next task** row naming the first unfinished task with its status pill; clicking it opens that task file.
- Shortcuts to the implementation and spec documents.
- No plan list, no filter chips, no sort, no search box. The tree below is the ordinary folder tree (`planNNN-spec.md`, `planNNN-implementation.md`, `tasks/` expanding into task files), and each task row carries its own status pill and `updated`. **Single click calls the existing `onOpenFile` prop** — the file opens in the existing `FileContentPane` tab strip, so Markdown rendering, raw/rendered toggle, pin-on-double-click, zoom, and refresh come for free. No new viewer component.
- **Tab badge** = that plan's `done/total` task count, with the `.alert` treatment while the plan has changed since the user last looked.
- **Changed-since-you-looked**: the last-seen newest `updated` for that plan folder persists in the per-workspace record; a newer value puts a dot on the card and alerts the tab badge. Opening one of its documents marks it seen. This is the whole answer to "what moved since I last looked at this plan".

### 4. State, persistence, refresh

- Panel-local state (folder expansion, card collapse) lives in the panel; tab order and last-seen stamps persist server-side with the folder tabs or in `pi-livecraft.` localStorage keys, version-checked and defensive, registered in the Livecraft reset registry the way `workspace-viewer-state.ts` is.
- Rollup and seen logic lives in `src/features/plans/plan-rollup.ts` (pure, no React) so it is unit-testable like `workspace-viewer-state.ts`.
- Refresh triggers: workspace switch, explicit Refresh, and the existing debounced tool-burst cascade that already refreshes `workspaceGit`. No polling, no watcher dependency (this stays independent of `workspace-watching-and-freshness.md`; when that lands, its events become one more trigger with no other change).
- `App.tsx` supplies only `workspacePath`, `onOpenFile`, and the folder-tab callbacks. Tab rendering and plan logic stay in `src/features/plans/` and `src/features/workspace/folder-tabs.ts`.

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
| `server/features/plans/plans.ts` | Create — plans-root recognition, bounded scan, mtime-keyed reuse |
| `server/features/plans/parse.ts` | Create — pure frontmatter / task-table / checklist parsing |
| `server/features/plans/folder-tabs.ts` | Create — per-workspace folder-tab store |
| `server/features/plans/README.md` | Create — local contract, invariants, focused tests |
| `server/backend.ts` | Add `GET /api/plans`, `GET`/`POST /api/folder-tabs` |
| `shared/types.ts` | Add `PlanBundle`, `PlanSummary`, `PlanDoc`, `FolderTab` |
| `src/api.ts` | Add `getPlans`, `getFolderTabs`, `setFolderTabs` |
| `src/features/plans/PlanCard.tsx` + `plans.css` | Create — single-plan status/progress card |
| `src/features/plans/plan-rollup.ts` | Create — pure rollup, status precedence, seen stamps |
| `src/features/workspace/folder-tabs.ts` | Create — pure tab order, cap, and width partition |
| `src/features/workspace/WorkspaceSidebar.tsx` | Dynamic tab strip, More dropdown, folder panels |
| `src/features/files/FileExplorer.tsx` | `rootPath` prop, "Add folder to sidebar" row action |
| `src/App.tsx` | Forward `workspacePath`, `onOpenFile`, folder-tab callbacks |
| `docs/DATA-FLOW.md` | Add the new reads and their triggers |

## Validation

- `test/plans-parse.test.ts` — frontmatter variants, old `planNNN.md` layout, missing `tasks/`, malformed YAML, status rollup precedence, task-table and checkbox extraction.
- `test/folder-tabs.test.ts` — order and cap, label derivation, inline-versus-dropdown partition at sidebar widths 220/360/480 px, persistence round-trip, auto-add on plans-root detection.
- `test/plan-rollup.test.ts` — rollup precedence, next-task selection, changed-since-seen detection, persistence round-trip.
- Visual verification in the workspace's shared browser (load the `livecraft-browser` skill): tab appears only in plan projects, accordion expansion, single click opening in the file pane, badge counts, light/dark themes, narrow widths.
- `npm run typecheck`, `npm run lint`, `npm run format:check -- <touched paths>`, `npm test -- test/plans-parse.test.ts test/plan-focus.test.ts`.

## Ship order

1. Folder-tab store, dynamic strip, More dropdown, and `FileExplorer({ rootPath })`. This is the whole new mechanism; nothing plan-specific depends on it afterwards.
2. `parse.ts`, plan-folder recognition, `GET /api/plans?cwd=&path=`, and the plan card above the folder tree. Clicking rows into the existing file pane lands the main value here.
3. Tab badge progress, changed-since-seen dot, auto-add of the active plan's tab.
4. Task-table and acceptance-criteria extraction, per-root dirty flags for hidden tabs.

The one real risk is step 1: several live folder explorers in one sidebar at 220 px, each holding its own listing state. Measure tab-switch latency and memory on a worktree with a large tree before building on it; if N live explorers are too expensive, keep only the active root mounted and restore the others' expansion state from the persisted record.

## Explicitly out of scope

Right-rail widget placement, plan status write-back or editing, task body/step excerpts, a frontend router, a database, a filesystem watcher dependency, and any change to manager lifecycle or Pi RPC.
