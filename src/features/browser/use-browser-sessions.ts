import { useCallback, useEffect, useState } from 'react'
import { getBrowserSessions } from '../../api.ts'
import type { BrowserSessionInfo } from '../../../shared/types.ts'
import { sameBrowserInventory } from './browser-inventory.ts'
import { useDocumentVisible } from './use-document-visible.ts'

/** Mounted surfaces poll only while visible, after the previous read settles. */
function useBrowserInventory(read: () => Promise<BrowserSessionInfo[]>) {
  const visible = useDocumentVisible()
  const [revision, setRevision] = useState(0)
  const [state, setState] = useState<
    { read: typeof read; data?: BrowserSessionInfo[]; error?: string }
  >({ read })

  useEffect(() => {
    if (!visible) return
    let active = true
    let timer: ReturnType<typeof setTimeout> | undefined
    const load = async (): Promise<void> => {
      try {
        const data = await read()
        if (active)
          setState(previous =>
            previous.read === read && previous.error === undefined
              && sameBrowserInventory(previous.data, data)
              ? previous
              : { read, data }
          )
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        if (active)
          setState(previous =>
            previous.read === read && previous.error === message
              ? previous
              : { read, data: previous.read === read ? previous.data : undefined, error: message }
          )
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
