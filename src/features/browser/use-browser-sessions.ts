import { useCallback, useEffect, useState } from 'react'
import { getBrowserSessions, getBrowserWorkspaceSessions } from '../../api.ts'
import type { BrowserSessionInfo } from '../../../shared/types.ts'
import { useDocumentVisible } from './use-document-visible.ts'

/** Mounted surfaces poll only while visible, after the previous read settles. */
function useBrowserInventory<T>(read: () => Promise<T>) {
  const visible = useDocumentVisible()
  const [revision, setRevision] = useState(0)
  const [state, setState] = useState<{ read: typeof read; data?: T; error?: string }>({ read })

  useEffect(() => {
    if (!visible) return
    let active = true
    let timer: ReturnType<typeof setTimeout> | undefined
    const load = async (): Promise<void> => {
      try {
        const data = await read()
        if (active) setState({ read, data })
      } catch (error) {
        if (active)
          setState((previous) => ({
            read,
            data: previous.read === read ? previous.data : undefined,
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
  }, [read, visible, revision])

  return {
    data: state.read === read ? state.data : undefined,
    error: state.read === read ? state.error : undefined,
    revision,
    refresh: () => setRevision((value) => value + 1),
  }
}

/** The viewer stays scoped; keep newly created browsers visible until discovery catches up. */
export function useBrowserSessions(workspacePath: string, provisional?: BrowserSessionInfo) {
  const read = useCallback(() => getBrowserSessions(workspacePath, 'browser:list'), [workspacePath])
  const { data, error, refresh } = useBrowserInventory(read)
  return {
    sessions: provisional && data && !data.some((entry) => entry.id === provisional.id)
      ? [...data, provisional]
      : data,
    error,
    refresh,
  }
}

const readBrowserWorkspaceSessions = () => getBrowserWorkspaceSessions('browser:global-list')

export function useBrowserWorkspaceInventory() {
  return useBrowserInventory(readBrowserWorkspaceSessions)
}
