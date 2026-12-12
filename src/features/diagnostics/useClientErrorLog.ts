import { useEffect } from 'react'
import { postClientLog } from '../../api.ts'
import { diagnosticError } from '../../../shared/diagnostic-error.ts'
import type { ClientLogFields } from '../../../shared/client-log.ts'
import { pageInfo } from './workload.ts'

let announced = false
type Source = 'window-error' | 'unhandled-rejection'

/** Report the first fault immediately; retain only bounded counters, never error objects. */
export function useClientErrorLog(): void {
  useEffect(() => {
    if (!announced) {
      announced = true
      void postClientLog(
        'page-start',
        pageInfo(navigator.userAgent, globalThis.PerformanceObserver?.supportedEntryTypes ?? []),
      )
    }
    const groups = new Map<string, {
      source: Source
      fields: ClientLogFields
      occurrences: number
      firstAt: number
      lastAt: number
    }>()
    let timer: number | undefined
    const flush = () => {
      for (const { source, fields, occurrences, firstAt, lastAt } of groups.values()) {
        if (occurrences > 1)
          void postClientLog(source, { ...fields, occurrences, firstAt, lastAt })
      }
      groups.clear()
      window.clearTimeout(timer)
      timer = undefined
    }
    const report = (source: Source, fields: ClientLogFields) => {
      const key = [source, fields.fingerprint, fields.line, fields.column].join(':')
      const group = groups.get(key)
      const now = Date.now()
      if (group) {
        group.occurrences++
        group.lastAt = now
        return
      }
      if (groups.size < 20) {
        groups.set(key, { source, fields, occurrences: 1, firstAt: now, lastAt: now })
        timer ??= window.setTimeout(flush, 60_000)
      }
      void postClientLog(source, fields)
    }
    const onError = (event: ErrorEvent): void => {
      report('window-error', {
        ...diagnosticError(event.error ?? event.message),
        line: event.lineno,
        column: event.colno,
      })
    }
    const onRejection = (event: PromiseRejectionEvent): void => {
      report('unhandled-rejection', diagnosticError(event.reason))
    }
    window.addEventListener('error', onError)
    window.addEventListener('unhandledrejection', onRejection)
    window.addEventListener('pagehide', flush)
    return () => {
      window.removeEventListener('error', onError)
      window.removeEventListener('unhandledrejection', onRejection)
      window.removeEventListener('pagehide', flush)
      flush()
    }
  }, [])
}
