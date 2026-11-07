import { BrowserSessions, type BrowserSelection } from './BrowserSessions.tsx'
import { useBrowserSessions } from './use-browser-sessions.ts'
import { useBrowserLifecycle } from './use-browser-lifecycle.ts'
import type { BrowserSessionInfo } from '../../../shared/types.ts'

export function BrowserSessionsWidget(
  {
    workspacePath,
    sessionId,
    sessionNames,
    selection,
    interactivePage,
    provisionalBrowser,
    onOpenBrowser,
    onPageCreated,
  }: {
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
  const { sessions, error, refresh } = useBrowserSessions(workspacePath, provisionalBrowser)
  const lifecycle = useBrowserLifecycle({ workspacePath, sessionId, onPageCreated })
  return (
    <section className='browser-view' aria-label='Workspace browsers'>
      <BrowserSessions
        workspacePath={workspacePath}
        selection={selection}
        interactivePage={interactivePage}
        sessions={sessions}
        sessionNames={sessionNames}
        error={error}
        lifecycle={lifecycle}
        onSelect={onOpenBrowser}
        onRefresh={refresh}
      />
    </section>
  )
}
