import { useEffect, useMemo, useState } from 'react'
import { getBrowserTabs } from '../../api.ts'
import type { BrowserTabInfo } from '../../../shared/types.ts'
import { BrowserPageView } from './BrowserPageView.tsx'
import { BrowserSessions } from './BrowserSessions.tsx'
import { useBrowserSessions } from './use-browser-sessions.ts'
import { useDocumentVisible } from './use-document-visible.ts'

/** Session → tab → live page, following Playwright dashboard's navigation model. */
export function BrowserView({ workspacePath, selectedBrowserId, onSelectBrowser }: {
  workspacePath: string
  selectedBrowserId?: string
  onSelectBrowser: (id: string | undefined) => void
}) {
  const { sessions, error, refresh } = useBrowserSessions(workspacePath)
  const selected = sessions?.find((session) => session.id === selectedBrowserId)
  useEffect(() => {
    if (sessions && selectedBrowserId && !selected) onSelectBrowser(undefined)
  }, [sessions, selectedBrowserId, selected, onSelectBrowser])

  return (
    <div className='browser-view' aria-label='Browser'>
      {selected
        ? (
          <>
            <header className='browser-session-heading'>
              <button
                className='browser-control'
                onClick={() => onSelectBrowser(undefined)}
                type='button'
              >
                ← Sessions
              </button>
              <strong className='browser-session-name' title={selected.name}>
                {selected.name}
              </strong>
            </header>
            {error && <p className='browser-session-error' role='alert'>{error}</p>}
            <BrowserTabsView
              key={`${workspacePath}:${selected.id}`}
              workspacePath={workspacePath}
              browserId={selected.id}
            />
          </>
        )
        : (
          <BrowserSessions
            sessions={sessions}
            error={error}
            onSelect={onSelectBrowser}
            onRefresh={refresh}
          />
        )}
    </div>
  )
}

function BrowserTabsView(
  { workspacePath, browserId }: { workspacePath: string; browserId: string },
) {
  const [tabs, setTabs] = useState<BrowserTabInfo[]>()
  const [pageId, setPageId] = useState<string>()
  const [error, setError] = useState('')
  const [revision, setRevision] = useState(0)
  const visible = useDocumentVisible()

  useEffect(() => {
    if (!visible) return
    let active = true
    let timer: ReturnType<typeof setTimeout> | undefined
    const load = async (): Promise<void> => {
      try {
        const next = await getBrowserTabs(workspacePath, browserId)
        if (active) {
          setTabs(next)
          setError('')
          setPageId((current) => next.some((tab) => tab.id === current) ? current : next[0]?.id)
        }
      } catch (cause) {
        if (active) {
          setError(cause instanceof Error ? cause.message : String(cause))
          setTabs(undefined)
          setPageId(undefined)
        }
      } finally {
        if (active) timer = setTimeout(() => void load(), 3_000)
      }
    }
    void load()
    return () => {
      active = false
      clearTimeout(timer)
    }
  }, [workspacePath, browserId, visible, revision])

  const target = useMemo(() => pageId ? { workspacePath, browserId, pageId } : undefined, [
    workspacePath,
    browserId,
    pageId,
  ])
  return (
    <>
      <div className='browser-tabs' aria-label='Browser tabs'>
        <div className='browser-tab-list'>
          {tabs?.map((tab) => (
            <button
              className='browser-tab'
              key={tab.id}
              type='button'
              aria-pressed={tab.id === pageId}
              onClick={() => setPageId(tab.id)}
              title={`${tab.title}\n${tab.url}`}
            >
              {tab.title || tab.url || 'Untitled tab'}
            </button>
          ))}
        </div>
        <button
          className='browser-control'
          aria-label='Refresh browser tabs'
          onClick={() => setRevision((value) => value + 1)}
          type='button'
        >
          ↻
        </button>
      </div>
      {error && <p className='browser-session-error' role='alert'>{error}</p>}
      {target
        ? <BrowserPageView key={pageId} target={target} />
        : (
          <p className='browser-hint' role='status'>
            {tabs
              ? 'No open tabs. The agent can open one with playwright-cli tab-new.'
              : error
              ? 'Reconnect by refreshing the tabs.'
              : 'Loading tabs…'}
          </p>
        )}
    </>
  )
}
