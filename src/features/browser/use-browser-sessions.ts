import { useEffect, useState } from 'react'
import { getBrowserSessions } from '../../api.ts'
import type { BrowserSessionInfo } from '../../../shared/types.ts'
import { useDocumentVisible } from './use-document-visible.ts'

/**
 * Mounted surfaces poll only while visible; backend discovery is shared across surfaces/tabs.
 * `provisional` is a browser the UI started itself: it is listed until discovery reports it,
 * so a just-opened page is not dropped by an older inventory sample.
 */
export function useBrowserSessions(workspacePath: string, provisional?: BrowserSessionInfo) {
  const visible = useDocumentVisible()
  const [revision, setRevision] = useState(0)
  const [state, setState] = useState<{
    workspace: string
    sessions?: BrowserSessionInfo[]
    error?: string
  }>({ workspace: workspacePath })

  useEffect(() => {
    if (!visible) return
    let active = true
    let timer: ReturnType<typeof setTimeout> | undefined
    const load = async (): Promise<void> => {
      try {
        const sessions = await getBrowserSessions(workspacePath, 'browser:list')
        if (active) setState({ workspace: workspacePath, sessions })
      } catch (error) {
        if (active)
          setState((previous) => ({
            workspace: workspacePath,
            sessions: previous.workspace === workspacePath ? previous.sessions : undefined,
            error: error instanceof Error ? error.message : String(error),
          }))
      } finally {
        if (active) timer = setTimeout(() => void load(), 5_000)
      }
    }
    void load()
    return () => {
      active = false
      clearTimeout(timer)
    }
  }, [workspacePath, visible, revision])

  const discovered = state.workspace === workspacePath ? state.sessions : undefined
  return {
    sessions: provisional && discovered && !discovered.some((entry) => entry.id === provisional.id)
      ? [...discovered, provisional]
      : discovered,
    error: state.workspace === workspacePath ? state.error : undefined,
    refresh: () => setRevision((value) => value + 1),
  }
}
