import type { GitWorkspace } from '../../../shared/types.ts'
import type { Project } from '../workspace/project-definition.ts'

export interface BrowserInventoryProject extends Pick<Project, 'id' | 'name' | 'root'> {
  workspaces: readonly GitWorkspace[]
}

export interface WorkspaceProjectMatch {
  /** The registered project owning the workspace, undefined for an unregistered path. */
  project: BrowserInventoryProject | undefined
  /** The worktree's branch, undefined when the registry does not know this workspace. */
  branch: string | null | undefined
}

/**
 * Finds which registered project a workspace belongs to, matching canonical worktree paths rather
 * than folder names. The current workspace falls back to the current project, because its registry
 * entry is what the Open-workspace link needs even when the worktree list has not loaded.
 */
export function matchWorkspaceProject(
  projects: readonly BrowserInventoryProject[],
  current: { projectId: string; workspacePath: string },
  workspacePath: string,
): WorkspaceProjectMatch {
  const project = (workspacePath === current.workspacePath
    ? projects.find(({ id }) => id === current.projectId)
    : undefined)
    ?? projects.find(({ root }) => root === workspacePath)
    ?? projects.find(({ workspaces }) => workspaces.some(({ path }) => path === workspacePath))
  return {
    project,
    branch: project?.workspaces.find(({ path }) => path === workspacePath)?.branch,
  }
}
