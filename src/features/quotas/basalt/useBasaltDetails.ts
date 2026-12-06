import { useEffect, useRef, useState } from 'react'
import type { BasaltDetailsReport } from '../../../../shared/basalt-details.ts'
import type { RequestCause } from '../../../api.ts'
import { liveBusy } from './basalt-format.ts'

export type BasaltDetailsReader = (
  log: boolean,
  cause: RequestCause,
) => Promise<BasaltDetailsReport>

/**
 * Polls Basalt details while `enabled`. `whileBusyOnly` stops polling once the server reports
 * no work (the card), and polling pauses while the page is hidden. Each poll waits for the
 * previous one, so a slow server never stacks reads. The last good report is kept on errors.
 */
export function useBasaltDetails(
  read: BasaltDetailsReader | undefined,
  options: {
    enabled: boolean
    intervalMs: number
    log?: boolean
    whileBusyOnly?: boolean
    /** A change restarts polling, e.g. a newer quota report that may show new work. */
    trigger?: unknown
    cause: RequestCause
  },
): { report?: BasaltDetailsReport; error?: string; loading: boolean } {
  const [report, setReport] = useState<BasaltDetailsReport>()
  const [error, setError] = useState<string>()
  const [loading, setLoading] = useState(false)
  const readRef = useRef(read)
  readRef.current = read
  const { enabled, intervalMs, log = false, whileBusyOnly = false, trigger, cause } = options

  useEffect(() => {
    if (!enabled || !readRef.current) return
    let cancelled = false
    let timer: number | undefined
    const poll = async (): Promise<void> => {
      const reader = readRef.current
      if (!reader || cancelled) return
      if (document.hidden) {
        timer = window.setTimeout(() => void poll(), intervalMs)
        return
      }
      setLoading(true)
      let busy = true
      try {
        const next = await reader(log, cause)
        if (cancelled) return
        if (next.details) {
          setReport(next)
          setError(undefined)
          busy = liveBusy(next.details.live)
        } else setError(next.error ?? 'Basalt returned no details.')
      } catch (cause_) {
        if (cancelled) return
        setError(cause_ instanceof Error ? cause_.message : String(cause_))
        // An unreachable server is not worth retrying until the next trigger.
        busy = false
      } finally {
        if (!cancelled) setLoading(false)
      }
      if (!cancelled && (!whileBusyOnly || busy)) {
        timer = window.setTimeout(() => void poll(), intervalMs)
      }
    }
    void poll()
    return () => {
      cancelled = true
      window.clearTimeout(timer)
    }
  }, [cause, enabled, intervalMs, log, trigger, whileBusyOnly])

  return { report, error, loading }
}
