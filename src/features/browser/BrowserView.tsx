import { useEffect, useMemo, useState } from 'react'
import { browserSessionLabel } from './browser-session-names.ts'
import { BrowserPageView } from './BrowserPageView.tsx'
import { BrowserSessions, type BrowserSelection } from './BrowserSessions.tsx'
import { useBrowserSessions } from './use-browser-sessions.ts'
import { useBrowserLifecycle } from './use-browser-lifecycle.ts'
import { useBrowserTabs } from './use-browser-tabs.ts'
import type { BrowserInstanceTarget, BrowserSessionInfo } from '../../../shared/types.ts'

/** Selection lives in App so the sidebar and viewer picker address the same page. */
export function BrowserView(
  {
    workspacePath,
    sessionId,
    sessionNames,
    selection,
    provisionalBrowser,
    pageAttention,
    onSelectBrowser,
    onInteractionChange,
    onPageCreated,
  }: {
    workspacePath: string
    /** The Pi session a new browser is named after; absent when none is selected. */
    sessionId?: string
    sessionNames: ReadonlyMap<string, string>
    selection?: BrowserSelection
    /** A browser this UI started, listed until discovery reports it. */
    provisionalBrowser?: BrowserSessionInfo
    /** A page the user just opened: it starts interactive with its address selected. */
    pageAttention?: BrowserSelection
    onSelectBrowser: (selection: BrowserSelection | undefined) => void
    onInteractionChange: (selection: BrowserSelection | undefined) => void
    onPageCreated: (selection: BrowserSelection) => void
  },
) {
  const [observed, setObserved] = useState<BrowserInstanceTarget>()
  const watching = observed?.workspacePath === workspacePath
    && observed.browserId === selection?.browserId && observed.pageId === selection.pageId
  const { sessions, error, refresh } = useBrowserSessions(workspacePath, {
    provisional: provisionalBrowser,
    selectedId: selection?.browserId,
    paused: watching,
  })
  const lifecycle = useBrowserLifecycle({
    workspacePath,
    sessionId,
    onPageCreated: (page) => {
      // Discovery already knows a create succeeded; refresh so this surface lists it too.
      refresh()
      onPageCreated(page)
    },
  })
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
              watching={watching}
              onObservedChange={setObserved}
              attention={pageAttention}
              lifecycle={lifecycle}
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
            lifecycle={lifecycle}
            onSelect={onSelectBrowser}
            onRefresh={refresh}
          />
        )}
    </div>
  )
}

// Remount for each selection: a newly listed sidebar tab must not be rejected by an older viewer sample.
function SelectedBrowserPage(
  {
    workspacePath,
    sessionName,
    sessionNames,
    selection,
    watching,
    onObservedChange,
    attention,
    lifecycle,
    onSelectBrowser,
    onInteractionChange,
  }: {
    workspacePath: string
    sessionName: string
    sessionNames: ReadonlyMap<string, string>
    selection: BrowserSelection
    watching: boolean
    onObservedChange: (target: BrowserInstanceTarget | undefined) => void
    attention?: BrowserSelection
    lifecycle: ReturnType<typeof useBrowserLifecycle>
    onSelectBrowser: (selection: BrowserSelection | undefined) => void
    onInteractionChange: (selection: BrowserSelection | undefined) => void
  },
) {
  const { browserId, pageId } = selection
  const { tabs, error } = useBrowserTabs(
    workspacePath,
    browserId,
    'browser:tabs',
    0,
    watching ? null : 3_000,
  )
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
  const attentionHere = attention && attention.browserId === browserId
    && attention.pageId === selectedPageId
  const addTab = () => void lifecycle.addTab(browserId)
  return (
    <>
      {error && <p className='browser-session-error' role='alert'>{error}</p>}
      {lifecycle.error && <p className='browser-session-error' role='alert'>{lifecycle.error}</p>}
      {target
        ? (
          <BrowserPageView
            key={target.pageId}
            target={target}
            sessionName={sessionName}
            sessionNames={sessionNames}
            attention={attentionHere}
            onObservedChange={onObservedChange}
            lifecycle={lifecycle}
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
              <button
                className='browser-control'
                type='button'
                disabled={lifecycle.action === `tab:${browserId}`}
                onClick={addTab}
                aria-label='Open a new tab in this browser'
                title='Open a new tab in this browser'
              >
                +
              </button>
            </div>
            <p className='browser-hint' role='status'>
              {tabs
                ? 'No open tabs. Open one with + above.'
                : error
                ? 'Waiting to reconnect…'
                : 'Loading tabs…'}
            </p>
          </>
        )}
    </>
  )
}
