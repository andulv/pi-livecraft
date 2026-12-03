import type {
  BrowserSessionInfo,
  BrowserWorkspaceSessions,
  GitWorkspace,
} from '../../../shared/types.ts'
import type { Project } from '../workspace/project-definition.ts'

export interface BrowserInventoryProject extends Pick<Project, 'id' | 'name' | 'root'> {
  workspaces: readonly GitWorkspace[]
}

export interface BrowserInventoryWorkspace extends BrowserWorkspaceSessions {
  branch?: string | null
  current: boolean
}

interface BrowserProjectGroup {
  project?: BrowserInventoryProject
  workspaces: BrowserInventoryWorkspace[]
}

/** Match canonical worktree paths from the loaded project registry, never infer from folder names. */
export function groupBrowserInventory(
  inventory: readonly BrowserWorkspaceSessions[],
  projects: readonly BrowserInventoryProject[],
  current: { projectId: string; workspacePath: string; provisional?: BrowserSessionInfo },
): BrowserProjectGroup[] {
  const byWorkspace = new Map(inventory.map((entry) => [entry.workspacePath, entry.sessions]))
  const local = byWorkspace.get(current.workspacePath) ?? []
  const provisional = current.provisional
  byWorkspace.set(
    current.workspacePath,
    provisional && !local.some(({ id }) => id === provisional.id) ? [...local, provisional] : local,
  )

  const groups = new Map<string | undefined, BrowserProjectGroup>()
  for (const [workspacePath, sessions] of byWorkspace) {
    const isCurrent = workspacePath === current.workspacePath
    const project = (isCurrent ? projects.find(({ id }) => id === current.projectId) : undefined)
      ?? projects.find(({ root }) => root === workspacePath)
      ?? projects.find(({ workspaces }) => workspaces.some(({ path }) => path === workspacePath))
    const group = groups.get(project?.id) ?? { project, workspaces: [] }
    group.workspaces.push({
      workspacePath,
      sessions,
      branch: project?.workspaces.find(({ path }) => path === workspacePath)?.branch,
      current: isCurrent,
    })
    groups.set(project?.id, group)
  }

  for (const group of groups.values()) {
    group.workspaces.sort((a, b) =>
      Number(b.current) - Number(a.current)
      || a.workspacePath.localeCompare(b.workspacePath)
    )
  }
  return [...groups.values()].sort((a, b) =>
    Number(b.project?.id === current.projectId) - Number(a.project?.id === current.projectId)
    || Number(!a.project) - Number(!b.project)
    || (a.project?.name ?? '').localeCompare(b.project?.name ?? '')
  )
}
