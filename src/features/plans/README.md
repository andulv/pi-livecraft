# Plans

Catherder-style projects keep work in plan folders (`…/.catherder/plans/planNNN-<slug>/`, or `plans/`, `.pi/plans`). This feature reads ONE plan folder and shows its status above that folder's file tree in a workspace-sidebar folder tab; it does not list the project's plans — browsing all plans is the Files explorer's job.

## What a plan folder is

A directory whose name matches `planNNN-<slug>` (case-insensitive, number extracted) living inside the workspace, containing `planNNN*.md` documents and an optional `tasks/` directory of `*.md` task files. `getPlan` (`server/features/plans/plans.ts`) returns `null` for anything else, and a folder tab then renders the plain listing only.

## Reading a plan

`GET /api/plans?cwd=&path=` resolves `path` inside the workspace, verifies the plan-folder name, and reads only a bounded head (32 KiB) of each document and task file — never a full body. `PlanBundle` (`shared/types.ts`) carries the resolved title (the implementation document's `description`, falling back to the spec's, then the folder name), `spec` and `implementation` as explicit status rows that are `null` when that document does not exist (a single `planNNN.md` counts as the implementation document), and `tasks`. Task status vocabulary is catherder's (`not-started`, `in-progress`, `blocked`, `implemented`, `reviewed`, `completed`) plus document-level `draft`/`ready`/`active`; unrecognised values render verbatim. Malformed frontmatter degrades to missing values; it never fails the read.

Tasks prefer the implementation document's `## Tasks` table (`| \`status\` | [Title](tasks/…) |` rows, so a row links its task file) and fall back to the `tasks/` directory's frontmatter descriptions. The goal subtext is the first paragraph under the spec's `## Goal` heading. All parse rules are pure in `server/features/plans/parse.ts` (`test/plans-parse.test.ts`).

## Folder tabs

`src/features/workspace/folder-tabs.ts` owns the pure model: up to `MAX_FOLDER_TABS` (6) per workspace, path-normalised and deduplicated, persisted per workspace under `pi-livecraft.workspace-folder-tabs` with version-checked defensive reading (`test/folder-tabs.test.ts`) and listed in the Livecraft reset registry. A plan folder labels its tab with the bare `planNNN` prefix; other folders use the directory name. `WorkspaceSidebar.tsx` renders the tabs between Files and Git and mounts `FolderTabPanel` (`src/features/plans/FolderTabPanel.tsx`) for the active one: the optional `PlanCard` above a `FileExplorer` rooted at the folder (`rootPath`), with a Close action in the panel footer. `PlanCard` shows the plan title as header, the goal as subtext, a status row per document ("does not exist" when absent), and the task list; task rows with a linked file open in the viewer pane through the existing `onOpenFile`. Panels unmount on tab switch, so activation re-reads the plan and listing, and the tree's Refresh re-reads the plan with the listing (the previous card stays visible while re-reading). There is no polling and no watcher. The "Add folder to sidebar" action lives on directory rows in the Files explorer.
