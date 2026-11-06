import type { BrowserSessionInfo } from '../../../shared/types.ts'

/** Compact workspace inventory, shared by the viewer and right sidebar. */
export function BrowserSessions({ sessions, error, onSelect, onRefresh }: {
  sessions: BrowserSessionInfo[] | undefined
  error?: string
  onSelect: (id: string) => void
  onRefresh: () => void
}) {
  return (
    <div className='browser-sessions'>
      <header className='browser-session-heading'>
        <strong>Browser sessions {sessions && <span>· {sessions.length}</span>}</strong>
        <button
          className='browser-control'
          onClick={onRefresh}
          type='button'
          aria-label='Refresh browser sessions'
        >
          ↻
        </button>
      </header>
      {error && <p className='browser-session-error' role='alert'>{error}</p>}
      {!sessions && !error && <p className='browser-hint' role='status'>Looking for browsers…</p>}
      {sessions?.length === 0 && (
        <div className='browser-hint'>
          <p>No browser sessions in this workspace.</p>
          <p>
            Ask an agent to open a browser with{' '}
            <code>playwright-cli open --browser=chrome</code>. Its tabs will appear here.
          </p>
        </div>
      )}
      <div className='browser-session-list' aria-label='Workspace browser sessions'>
        {sessions?.map((session) => (
          <button
            className='browser-session-item'
            key={session.id}
            onClick={() => onSelect(session.id)}
            title={session.name}
            type='button'
          >
            <span className='browser-session-name'>{session.name}</span>
            <span aria-hidden='true' className='browser-session-open'>View →</span>
          </button>
        ))}
      </div>
    </div>
  )
}
