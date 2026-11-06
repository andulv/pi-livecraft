import { useState } from 'react'
import type { BrowserInstanceTarget, BrowserSessionInfo } from '../../../shared/types.ts'
import { browserSessionCommand, browserSessionLabel } from './browser-session-names.ts'
import { useCopyFeedback } from '../debug/useCopyFeedback.ts'
import { useBrowserTabs } from './use-browser-tabs.ts'

export type BrowserSelection = Pick<BrowserInstanceTarget, 'browserId' | 'pageId'>

/** Compact session/tab inventory, shared by the viewer picker and right sidebar. */
export function BrowserSessions(
  { workspacePath, sessions, sessionNames, error, selection, interactivePage, onSelect, onRefresh }:
    {
      workspacePath: string
      sessions: BrowserSessionInfo[] | undefined
      sessionNames: ReadonlyMap<string, string>
      error?: string
      selection?: BrowserSelection
      /** Input enabled in this Livecraft view, not a lock against agent interaction. */
      interactivePage?: BrowserSelection
      onSelect: (selection: BrowserSelection) => void
      onRefresh: () => void
    },
) {
  const [revision, setRevision] = useState(0)
  return (
    <div className='browser-sessions'>
      <header className='browser-session-heading'>
        <strong>Browser sessions {sessions && <span>· {sessions.length}</span>}</strong>
        <button
          className='browser-control'
          onClick={() => {
            setRevision((value) => value + 1)
            onRefresh()
          }}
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
      <ul className='browser-session-list' aria-label='Workspace browser sessions'>
        {sessions?.map((session) => (
          <BrowserSessionTabs
            key={`${workspacePath}:${session.id}`}
            workspacePath={workspacePath}
            session={session}
            label={browserSessionLabel(session.name, sessionNames)}
            selection={selection}
            interactivePage={interactivePage}
            onSelect={onSelect}
            revision={revision}
          />
        ))}
      </ul>
    </div>
  )
}

function BrowserSessionTabs(
  { workspacePath, session, label, selection, interactivePage, onSelect, revision }: {
    workspacePath: string
    session: BrowserSessionInfo
    label: string
    selection?: BrowserSelection
    interactivePage?: BrowserSelection
    onSelect: (selection: BrowserSelection) => void
    revision: number
  },
) {
  const { tabs, error } = useBrowserTabs(
    workspacePath,
    session.id,
    'browser:inventory-tabs',
    revision,
  )
  const { copy, copiedKey, copyError } = useCopyFeedback()
  return (
    <li className='browser-session-group'>
      <div className='browser-session-group-heading'>
        <div className='browser-session-name' title={session.name}>{label}</div>
        <div className='browser-session-actions'>
          <button
            className='browser-control browser-icon-control'
            type='button'
            aria-label={copiedKey === 'id'
              ? 'Browser session ID copied'
              : 'Copy browser session ID'}
            title={`Copy browser session ID: ${session.name}`}
            onClick={() => copy('id', session.name)}
          >
            {copiedKey === 'id' ? '✓' : '⧉'}
          </button>
          <button
            className='browser-control browser-icon-control'
            type='button'
            aria-label={copiedKey === 'command' ? 'CLI command copied' : 'Copy CLI command'}
            title='Copy a workspace-scoped CLI command to list tabs in this existing browser'
            onClick={() => copy('command', browserSessionCommand(workspacePath, session.name))}
          >
            {copiedKey === 'command' ? '✓' : '>_'}
          </button>
        </div>
      </div>
      {copyError && <p className='browser-session-error' role='alert'>{copyError}</p>}
      {error && <p className='browser-session-error' role='alert'>{error}</p>}
      {!tabs && !error && <p className='browser-hint' role='status'>Loading tabs…</p>}
      {tabs?.length === 0 && <p className='browser-hint'>No open tabs.</p>}
      <ul className='browser-session-tabs' aria-label={`Tabs in ${label}`}>
        {tabs?.map((tab) => {
          const selected = selection?.browserId === session.id && selection.pageId === tab.id
          const interactive = interactivePage?.browserId === session.id
            && interactivePage.pageId === tab.id
          return (
            <li key={tab.id}>
              <button
                className='browser-session-item'
                aria-pressed={selected}
                onClick={() => onSelect({ browserId: session.id, pageId: tab.id })}
                title={`${tab.title || 'Untitled tab'}\n${tab.url}`}
                type='button'
              >
                <span className='browser-tab-title'>{tab.title || 'Untitled tab'}</span>
                <span
                  className={`browser-tab-mode${interactive ? ' interactive' : ''}`}
                  title='Input mode in this Livecraft view; agents can still interact independently'
                >
                  {interactive ? 'Interactive' : 'Read-only'}
                </span>
                <span className='browser-tab-url'>{tab.url || 'about:blank'}</span>
              </button>
            </li>
          )
        })}
      </ul>
    </li>
  )
}
