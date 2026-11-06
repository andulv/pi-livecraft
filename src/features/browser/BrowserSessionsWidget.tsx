import { BrowserSessions, type BrowserSelection } from './BrowserSessions.tsx'
import { useBrowserSessions } from './use-browser-sessions.ts'

export function BrowserSessionsWidget(
  { workspacePath, sessionNames, selection, interactivePage, onOpenBrowser }: {
    workspacePath: string
    sessionNames: ReadonlyMap<string, string>
    selection?: BrowserSelection
    interactivePage?: BrowserSelection
    onOpenBrowser: (selection: BrowserSelection) => void
  },
) {
  const { sessions, error, refresh } = useBrowserSessions(workspacePath)
  return (
    <section className='browser-view' aria-label='Workspace browsers'>
      <BrowserSessions
        workspacePath={workspacePath}
        selection={selection}
        interactivePage={interactivePage}
        sessions={sessions}
        sessionNames={sessionNames}
        error={error}
        onSelect={onOpenBrowser}
        onRefresh={refresh}
      />
    </section>
  )
}
