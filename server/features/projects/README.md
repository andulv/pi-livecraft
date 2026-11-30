# Projects backend capability

The browser retains project registrations. The backend validates folders and performs explicitly requested creation; it never owns a Pi process.

- `GET /api/directories?project=add&path=…` adds breadcrumbs and the current Git worktree root (if any) to the existing directory listing. `project=parent` provides breadcrumbs without a Git probe.
- `GET /api/projects/folder?cwd=…` validates the supplied directory and returns one plain workspace, even inside a repository. Git projects still use `GET /api/git/project`.
- `POST /api/projects` accepts a name, an existing parent directory and one mode: `init`, `clone` (with `repositoryUrl`), or `folder`. The server canonically resolves the parent, reserves a new child (refusing any existing destination), then optionally initializes Git or clones. Clone accepts standard Git transports or a local path relative to the parent, without custom transport helpers, interactive terminal prompts, or recursive submodules. Failure removes only an empty reservation and never overwrites an existing project.

Focused coverage: `test/project-creation.test.ts`.
