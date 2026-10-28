# Plans

Catherder-style projects keep work in plan folders (`…/.catherder/plans/planNNN-<slug>/`, or `plans/`, `.pi/plans`). This feature reads ONE plan folder and shows its status above that folder's file tree in a workspace-sidebar folder tab; it does not list the project's plans — browsing all plans is the Files explorer's job.

## What a plan folder is

A directory whose name matches `planNNN-<slug>` (case-insensitive, number extracted) living inside the workspace, containing `planNNN*.md` documents and an optional `tasks/` directory of `*.md` task files. `getPlan` (`server/features/plans/plans.ts`) returns `null` for anything else, and a folder tab then renders the plain listing only.

## Reading a plan

`GET /api/plans?cwd=&path=` resolves `path` inside the workspace, verifies the plan-folder name, and reads only the frontmatter head (8 KiB) of each document and task file — never a body. Flat `key: value` frontmatter fields supply `description`, `status`, and `updated`; the parse rules are pure in `server/features/plans/parse.ts` (`test/plans-parse.test.ts`). `PlanBundle` (`shared/types.ts`) carries the resolved title (the status document's description, falling back to the folder name), status (implementation, then single-file plan, then spec, then any document), newest `updated` across files, and task progress counted over the done-status vocabulary (`implemented`, `reviewed`, `completed`). Malformed frontmatter degrades to missing values; it never fails the read.

## Folder tabs

`src/features/workspace/folder-tabs.ts` owns the pure model: up to `MAX_FOLDER_TABS` (6) per workspace, path-normalised and deduplicated, persisted per workspace under `pi-livecraft.workspace-folder-tabs` with version-checked defensive reading (`test/folder-tabs.test.ts`) and listed in the Livecraft reset registry. Plan folders label their tab with the bare `planNNN` prefix; other folders use the directory name. `WorkspaceSidebar.tsx` renders the tabs between Files and Git and mounts `FolderTabPanel` (`src/features/plans/FolderTabPanel.tsx`) for the active one: the optional `PlanCard` above a `FileExplorer` rooted at the folder (`rootPath`), with a Close action in the panel footer. Panels unmount on tab switch, so activation re-reads the plan and listing; there is no polling and no watcher. The "Add folder to sidebar" action lives on directory rows in the Files explorer.
