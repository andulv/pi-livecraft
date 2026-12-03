import { WidgetLayout } from '../right-sidebar/WidgetLayout.tsx'
import { projectPageUrl } from '../workspace/project-url.ts'
import { BrowserSessions, type BrowserSelection } from './BrowserSessions.tsx'
import { type BrowserInventoryProject, groupBrowserInventory } from './browser-inventory.ts'
import { useBrowserWorkspaceInventory } from './use-browser-sessions.ts'
import { useBrowserLifecycle } from './use-browser-lifecycle.ts'
import type { BrowserSessionInfo } from '../../../shared/types.ts'

export function BrowserSessionsWidget(
  {
    projects,
    projectId,
    workspacePath,
    sessionId,
    sessionNames,
    selection,
    interactivePage,
    provisionalBrowser,
    onOpenBrowser,
    onPageCreated,
  }: {
    projects: readonly BrowserInventoryProject[]
    projectId: string
    workspacePath: string
    /** The Pi session a new browser is named after; absent when none is selected. */
    sessionId?: string
    sessionNames: ReadonlyMap<string, string>
    selection?: BrowserSelection
    interactivePage?: BrowserSelection
    /** A browser this UI started, listed until discovery reports it. */
    provisionalBrowser?: BrowserSessionInfo
    onOpenBrowser: (selection: BrowserSelection) => void
    onPageCreated: (selection: BrowserSelection) => void
  },
) {
  const { data, error, refresh, revision } = useBrowserWorkspaceInventory()
  const lifecycle = useBrowserLifecycle({ workspacePath, sessionId, onPageCreated })
  const groups = groupBrowserInventory(data ?? [], projects, {
    projectId,
    workspacePath,
    provisional: provisionalBrowser,
  })
  const count = groups.reduce(
    (total, group) =>
      total + group.workspaces.reduce((sum, workspace) => sum + workspace.sessions.length, 0),
    0,
  )
  return (
    <WidgetLayout
      header={
        <>
          <div>
            <strong>Browser sessions</strong>
            <span>
              All workspaces{data ? ` · ${count} ${count === 1 ? 'browser' : 'browsers'}` : ''}
            </span>
          </div>
          <button
            aria-label='Refresh browser sessions in all workspaces'
            className='browser-control browser-icon-control'
            onClick={refresh}
            title='Refresh all workspaces'
            type='button'
          >
            ↻
          </button>
        </>
      }
    >
      <div className='browser-workspace-inventory'>
        {groups.map(({ project, workspaces }) => (
          <section
            aria-label={project?.name ?? 'Other workspaces'}
            key={project?.id ?? 'other'}
          >
            <h2 title={project?.name}>{project?.name ?? 'Other workspaces'}</h2>
            {workspaces.map((workspace) => {
              const name = workspace.branch
                ?? workspace.workspacePath.split(/[\\/]/).filter(Boolean).at(-1)
                ?? workspace.workspacePath
              return (
                <section
                  aria-label={`Workspace ${name}`}
                  className='browser-workspace-group'
                  key={workspace.workspacePath}
                >
                  <div className='browser-workspace-heading'>
                    <div>
                      <h3 title={name}>{name}</h3>
                      <small title={workspace.workspacePath}>{workspace.workspacePath}</small>
                    </div>
                    {!workspace.current && project && (
                      <a
                        aria-label={`Open workspace ${name} in ${project.name}`}
                        className='browser-control browser-workspace-open'
                        href={projectPageUrl(project.id, project.name, workspace.workspacePath)}
                      >
                        Open workspace
                      </a>
                    )}
                  </div>
                  {workspace.current
                    ? (
                      <BrowserSessions
                        compactEmpty
                        error={error}
                        heading='Current workspace'
                        interactivePage={interactivePage}
                        lifecycle={lifecycle}
                        onSelect={onOpenBrowser}
                        refreshRevision={revision}
                        selection={selection}
                        sessionNames={sessionNames}
                        sessions={data || provisionalBrowser ? workspace.sessions : undefined}
                        workspacePath={workspacePath}
                      />
                    )
                    : (
                      <ul aria-label={`Browsers in ${name}`} className='browser-workspace-sessions'>
                        {workspace.sessions.map(({ id, name }) => (
                          <li key={id} title={name}>{name}</li>
                        ))}
                      </ul>
                    )}
                </section>
              )
            })}
          </section>
        ))}
      </div>
    </WidgetLayout>
  )
}
