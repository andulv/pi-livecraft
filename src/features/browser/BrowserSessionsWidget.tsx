import { BrowserSessions } from './BrowserSessions.tsx'
import { useBrowserSessions } from './use-browser-sessions.ts'

export function BrowserSessionsWidget({ workspacePath, onOpenBrowser }: {
  workspacePath: string
  onOpenBrowser: (id: string) => void
}) {
  const { sessions, error, refresh } = useBrowserSessions(workspacePath)
  return (
    <section className='browser-view' aria-label='Workspace browsers'>
      <BrowserSessions
        sessions={sessions}
        error={error}
        onSelect={onOpenBrowser}
        onRefresh={refresh}
      />
    </section>
  )
}
