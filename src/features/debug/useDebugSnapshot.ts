import { useCallback, useEffect, useRef, useState } from 'react'
import { useDocumentVisible } from '../browser/use-document-visible.ts'
import { PanelPoll } from './panel-poll.ts'

export interface DebugSnapshotState<T> {
  /** Last successfully loaded snapshot; kept while a later poll fails or is paused. */
  data: T | null
  error: string | null
  refreshing: boolean
  /** When the last successful read finished, so the panel can say how stale it is. */
  sampledAt: number | null
  paused: boolean
  setPaused: (paused: boolean) => void
  refresh: (showProgress?: boolean) => Promise<void>
}

/**
 * Polls one debug snapshot the same way in every panel: immediately when it opens, then on the
 * shared interval, never while the document is hidden or the user paused it, and always dropping
 * a response that arrived after a newer request started.
 */
export function useDebugSnapshot<T>(
  load: () => Promise<T>,
  { intervalMs, errorMessage }: { intervalMs: number; errorMessage: string },
): DebugSnapshotState<T> {
  const [data, setData] = useState<T | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [refreshing, setRefreshing] = useState(false)
  const [paused, setPaused] = useState(false)
  const [sampledAt, setSampledAt] = useState<number | null>(null)
  const [poll] = useState(() => new PanelPoll())
  const documentVisible = useDocumentVisible()
  // The loader identity changes with props such as the selected workspace; holding it in a ref
  // keeps one interval instead of restarting the poll on every render.
  const loadRef = useRef(load)
  loadRef.current = load

  const refresh = useCallback(async (showProgress = false): Promise<void> => {
    const cycle = poll.start(showProgress)
    if (!cycle) return
    if (showProgress) setRefreshing(true)
    try {
      const next = await loadRef.current()
      if (!poll.finish(cycle)) return
      setData(next)
      setSampledAt(Date.now())
      setError(null)
    } catch (cause) {
      if (!poll.finish(cycle)) return
      setError(cause instanceof Error ? cause.message : errorMessage)
    }
    setRefreshing(false)
  }, [errorMessage, poll])

  useEffect(() => {
    if (!documentVisible || paused) return
    void refresh(true)
    const timer = window.setInterval(() => void refresh(), intervalMs)
    return () => window.clearInterval(timer)
  }, [documentVisible, intervalMs, paused, refresh])

  return { data, error, refreshing, sampledAt, paused, setPaused, refresh }
}
