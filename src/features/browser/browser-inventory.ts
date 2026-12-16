import type { BrowserSessionInfo, BrowserTabInfo, GitWorkspace } from '../../../shared/types.ts'
import type { Project } from '../workspace/project-definition.ts'

type InventoryRow = BrowserSessionInfo | BrowserTabInfo

/** Polls deserialize new objects even when every displayed field is unchanged. Order
 * matters: the first tab is also the fallback when the selected page closes. */
export function sameBrowserInventory(
  previous: readonly InventoryRow[] | undefined,
  next: readonly InventoryRow[],
): boolean {
  return previous?.length === next.length && next.every((row, index) => {
    const before = previous[index]
    if (!before || before.id !== row.id) return false
    return 'name' in row
      ? 'name' in before && before.name === row.name
      : 'title' in before && before.title === row.title && before.url === row.url
  })
}

/** One visible discovery loop. A fresh loop, a changed result or a failed read
 * resets the delay. While reconciling a lost selection never back off. */
export function browserDiscoveryCadence(selectedId?: string) {
  let last: BrowserSessionInfo[] | undefined
  let delay = 5_000
  return (sessions?: BrowserSessionInfo[]): number => {
    delay = !selectedId && sessions && sameBrowserInventory(last, sessions)
      ? Math.min(15_000, delay + 5_000)
      : 5_000
    last = sessions
    return delay
  }
}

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
