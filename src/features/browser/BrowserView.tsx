import { useEffect, useMemo } from 'react'
import { browserSessionLabel } from './browser-session-names.ts'
import { BrowserPageView } from './BrowserPageView.tsx'
import { BrowserSessions, type BrowserSelection } from './BrowserSessions.tsx'
import { useBrowserSessions } from './use-browser-sessions.ts'
import { useBrowserTabs } from './use-browser-tabs.ts'

/** Selection lives in App so the sidebar and viewer picker address the same page. */
export function BrowserView(
  { workspacePath, sessionNames, selection, onSelectBrowser, onInteractionChange }: {
    workspacePath: string
    sessionNames: ReadonlyMap<string, string>
    selection?: BrowserSelection
    onSelectBrowser: (selection: BrowserSelection | undefined) => void
    onInteractionChange: (selection: BrowserSelection | undefined) => void
  },
) {
  const { sessions, error, refresh } = useBrowserSessions(workspacePath)
  const selected = sessions?.find((session) => session.id === selection?.browserId)
  useEffect(() => {
    if (sessions && selection && !selected) onSelectBrowser(undefined)
  }, [sessions, selection, selected, onSelectBrowser])

  return (
    <div className='browser-view' aria-label='Browser'>
      {selected && selection
        ? (
          <>
            {error && <p className='browser-session-error' role='alert'>{error}</p>}
            <SelectedBrowserPage
              key={`${workspacePath}:${selected.id}:${selection.pageId}`}
              workspacePath={workspacePath}
              sessionName={browserSessionLabel(selected.name, sessionNames)}
              sessionNames={sessionNames}
              selection={selection}
              onSelectBrowser={onSelectBrowser}
              onInteractionChange={onInteractionChange}
            />
          </>
        )
        : (
          <BrowserSessions
            workspacePath={workspacePath}
            sessions={sessions}
            sessionNames={sessionNames}
            error={error}
            onSelect={onSelectBrowser}
            onRefresh={refresh}
          />
        )}
    </div>
  )
}

// Remount for each selection: a newly listed sidebar tab must not be rejected by an older viewer sample.
function SelectedBrowserPage(
  { workspacePath, sessionName, sessionNames, selection, onSelectBrowser, onInteractionChange }: {
    workspacePath: string
    sessionName: string
    sessionNames: ReadonlyMap<string, string>
    selection: BrowserSelection
    onSelectBrowser: (selection: BrowserSelection | undefined) => void
    onInteractionChange: (selection: BrowserSelection | undefined) => void
  },
) {
  const { browserId, pageId } = selection
  const { tabs, error } = useBrowserTabs(workspacePath, browserId, 'browser:tabs')
  const page = tabs?.find((tab) => tab.id === pageId) ?? tabs?.[0]
  useEffect(() => {
    if (page && page.id !== pageId) onSelectBrowser({ browserId, pageId: page.id })
  }, [page, pageId, browserId, onSelectBrowser])
  const selectedPageId = page?.id
  const target = useMemo(
    () => selectedPageId ? { workspacePath, browserId, pageId: selectedPageId } : undefined,
    [
      workspacePath,
      browserId,
      selectedPageId,
    ],
  )
  const onChooseTab = () => onSelectBrowser(undefined)
  return (
    <>
      {error && <p className='browser-session-error' role='alert'>{error}</p>}
      {target
        ? (
          <BrowserPageView
            key={target.pageId}
            target={target}
            sessionName={sessionName}
            sessionNames={sessionNames}
            onChooseTab={onChooseTab}
            onSelectBrowser={onSelectBrowser}
            onInteractionChange={onInteractionChange}
          />
        )
        : (
          <>
            <div className='browser-session-heading'>
              <button className='browser-control' type='button' onClick={onChooseTab}>
                ← Sessions
              </button>
              <strong className='browser-session-name' title={sessionName}>{sessionName}</strong>
            </div>
            <p className='browser-hint' role='status'>
              {tabs
                ? 'No open tabs. The agent can open one with playwright-cli tab-new.'
                : error
                ? 'Waiting to reconnect…'
                : 'Loading tabs…'}
            </p>
          </>
        )}
    </>
  )
}
