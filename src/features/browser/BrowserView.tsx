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
  const [unavailable, setUnavailable] = useState<BrowserInstanceTarget>()
  const recovering = unavailable?.workspacePath === workspacePath
    && unavailable.browserId === selection?.browserId && unavailable.pageId === selection.pageId
  const { sessions, error, refresh } = useBrowserSessions(workspacePath, {
    provisional: provisionalBrowser,
    selectedId: selection?.browserId,
    paused: !!selection && !recovering,
  })
  const lifecycle = useBrowserLifecycle({
    workspacePath,
    sessionId,
    onSessionClosed: id => {
      // The picker has its own list. A close there must also retire our selection.
      if (selection?.browserId === id) refresh(id)
    },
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
      {selection && (selected || !sessions)
        ? (
          <>
            {error && <p className='browser-session-error' role='alert'>{error}</p>}
            <SelectedBrowserPage
              key={`${workspacePath}:${selection.browserId}:${selection.pageId}`}
              workspacePath={workspacePath}
              session={selected ?? provisionalBrowser}
              sessionNames={sessionNames}
              selection={selection}
              recovering={recovering}
              onUnavailableChange={setUnavailable}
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

// Attach by opaque IDs immediately. Only a failed or stopped stream needs a
// tab sample, and a late sample from a previous selection must never redirect it.
function SelectedBrowserPage(
  {
    workspacePath,
    session,
    sessionNames,
    selection,
    recovering,
    onUnavailableChange,
    attention,
    lifecycle,
    onSelectBrowser,
    onInteractionChange,
  }: {
    workspacePath: string
    session?: BrowserSessionInfo
    sessionNames: ReadonlyMap<string, string>
    selection: BrowserSelection
    recovering: boolean
    onUnavailableChange: (target: BrowserInstanceTarget | undefined) => void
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
    recovering ? 3_000 : null,
  )
  const missing = recovering && tabs && !tabs.some(tab => tab.id === pageId)
  const fallback = missing ? tabs[0]?.id : undefined
  useEffect(() => {
    if (fallback) onSelectBrowser({ browserId, pageId: fallback })
  }, [fallback, browserId, onSelectBrowser])
  const selectedPageId = missing ? undefined : pageId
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
            session={session}
            sessionNames={sessionNames}
            attention={attentionHere}
            onUnavailableChange={onUnavailableChange}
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
              <strong className='browser-session-name' title={session?.name}>
                {session ? browserSessionLabel(session.name, sessionNames) : 'Browser'}
              </strong>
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
