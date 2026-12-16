import { useState } from 'react'
import type { BrowserInstanceTarget, BrowserSessionInfo } from '../../../shared/types.ts'
import { browserSessionCommand, browserSessionLabel } from './browser-session-names.ts'
import { useCopyFeedback } from '../debug/useCopyFeedback.ts'
import { useBrowserTabs } from './use-browser-tabs.ts'
import type { useBrowserLifecycle } from './use-browser-lifecycle.ts'

export type BrowserSelection = Pick<BrowserInstanceTarget, 'browserId' | 'pageId'>

/** Compact session/tab inventory and its create/close actions, shared by both surfaces. */
export function BrowserSessions(
  {
    workspacePath,
    sessions,
    sessionNames,
    error,
    selection,
    interactivePage,
    lifecycle,
    onSelect,
    onRefresh,
    heading = 'Browser sessions',
    refreshRevision = 0,
    compactEmpty = false,
    discovering = false,
  }: {
    workspacePath: string
    sessions: BrowserSessionInfo[] | undefined
    sessionNames: ReadonlyMap<string, string>
    error?: string
    selection?: BrowserSelection
    /** Input enabled in this Livecraft view, not a lock against agent interaction. */
    interactivePage?: BrowserSelection
    /** Create/close actions for these sessions; naming a browser needs a selected session. */
    lifecycle: ReturnType<typeof useBrowserLifecycle>
    onSelect: (selection: BrowserSelection) => void
    onRefresh?: (closedId?: string) => void
    discovering?: boolean
    heading?: string
    refreshRevision?: number
    compactEmpty?: boolean
  },
) {
  const [revision, setRevision] = useState(0)
  const opening = lifecycle.action === 'session'
  return (
    <div className='browser-sessions'>
      <header className='browser-session-heading'>
        <strong>{heading} {sessions && <span>· {sessions.length}</span>}</strong>
        {onRefresh && (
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
        )}
        <button
          className='browser-control browser-icon-control'
          disabled={!lifecycle.sessionId || opening}
          onClick={() => void lifecycle.openSession()}
          type='button'
          aria-label={opening ? 'Opening a browser…' : 'Open a browser for the selected session'}
          title={lifecycle.sessionId
            ? 'Open a browser named after the selected session, so that agent can take it over'
            : 'Select a session first: a browser is named after it so its agent can take it over'}
        >
          {opening ? '…' : '+'}
        </button>
      </header>
      {lifecycle.error && <p className='browser-session-error' role='alert'>{lifecycle.error}</p>}
      {error && <p className='browser-session-error' role='alert'>{error}</p>}
      {!sessions && !error && <p className='browser-hint' role='status'>Looking for browsers…</p>}
      {sessions?.length === 0 && (
        <div className='browser-hint'>
          <p>No browser sessions in this workspace.</p>
          {!compactEmpty && (
            <>
              <p>
                <button
                  className='browser-control browser-primary-control'
                  disabled={!lifecycle.sessionId || opening}
                  onClick={() => void lifecycle.openSession()}
                  type='button'
                >
                  {opening ? 'Opening…' : 'Open a browser'}
                </button>
              </p>
              <p>
                It is named after the selected session, so that agent can take it over with one
                command. An agent can also open one itself with{' '}
                <code>playwright-cli open --browser=chrome</code>.
              </p>
            </>
          )}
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
            lifecycle={lifecycle}
            onSessionClosed={() => onRefresh?.(session.id)}
            onSelect={onSelect}
            revision={revision + refreshRevision}
          />
        ))}
      </ul>
      {discovering && sessions && (
        <p className='browser-hint' role='status'>Looking for other browsers…</p>
      )}
    </div>
  )
}

function BrowserSessionTabs(
  {
    workspacePath,
    session,
    label,
    selection,
    interactivePage,
    lifecycle,
    onSessionClosed,
    onSelect,
    revision,
  }: {
    workspacePath: string
    session: BrowserSessionInfo
    label: string
    selection?: BrowserSelection
    interactivePage?: BrowserSelection
    lifecycle: ReturnType<typeof useBrowserLifecycle>
    onSessionClosed?: () => void
    onSelect: (selection: BrowserSelection) => void
    revision: number
  },
) {
  // The viewed browser stays fresh at the default cadence; unviewed ones only need
  // to track the agent's tab changes, so they poll more slowly.
  const { tabs, error, removeTab } = useBrowserTabs(
    workspacePath,
    session.id,
    'browser:inventory-tabs',
    revision,
    selection?.browserId === session.id ? 3_000 : 15_000,
  )
  const { copy, copiedKey, copyError } = useCopyFeedback()
  const addingTab = lifecycle.action === `tab:${session.id}`
  const closingSession = lifecycle.action === `close-session:${session.id}`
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
          <button
            className='browser-control browser-icon-control'
            type='button'
            disabled={addingTab}
            aria-label={addingTab ? 'Opening a tab…' : 'Open a new tab in this browser'}
            title='Open a new tab in this browser'
            onClick={() => void lifecycle.addTab(session.id)}
          >
            {addingTab ? '…' : '+'}
          </button>
          <button
            className='browser-control browser-icon-control browser-close-control'
            type='button'
            disabled={closingSession}
            aria-label={closingSession ? 'Closing this browser…' : 'Close this browser'}
            title='Close this browser and all its tabs'
            onClick={() => void lifecycle.closeSession(session.id, onSessionClosed)}
          >
            {closingSession ? '…' : '✕'}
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
          const closingTab = lifecycle.action === `close-tab:${tab.id}`
          return (
            <li key={tab.id} className='browser-session-tab-row'>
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
              <button
                className='browser-control browser-icon-control browser-close-control'
                type='button'
                disabled={closingTab}
                aria-label={closingTab ? 'Closing tab…' : `Close tab ${tab.title || tab.url}`}
                title='Close this tab'
                onClick={() =>
                  void lifecycle.closeTab({
                    workspacePath,
                    browserId: session.id,
                    pageId: tab.id,
                  }, () => removeTab(tab.id))}
              >
                {closingTab ? '…' : '✕'}
              </button>
            </li>
          )
        })}
      </ul>
    </li>
  )
}
