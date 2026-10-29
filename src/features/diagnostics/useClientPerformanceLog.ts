import { useEffect, useRef } from 'react'

import { postClientLog } from '../../api.ts'
import { ClientPerformanceRecorder, formatClientPerformance } from './client-performance.ts'

/** How often the timer checks whether the window elapsed. */
const checkIntervalMs = 10_000
/** Only interactions slower than this (input to next paint) are counted as jank. */
const slowInteractionMs = 200

/**
 * Observes main-thread long tasks and slow interactions with the browser's own
 * `PerformanceObserver`, then posts one bounded summary per active minute to the app log.
 * The observers are passive (the browser collects the entries; this only sums deltas), fire
 * only when something janks, and pause while the tab is hidden. `streaming` tags blocking
 * that coincided with agent streaming — the composer-freeze case we want to measure.
 */
export function useClientPerformanceLog(streaming: boolean): void {
  const streamingRef = useRef(streaming)
  streamingRef.current = streaming

  useEffect(() => {
    if (typeof PerformanceObserver === 'undefined') return
    const recorder = new ClientPerformanceRecorder()
    const report = (force: boolean): void => {
      const summary = recorder.drain(force)
      if (summary) void postClientLog('client-performance', formatClientPerformance(summary))
    }

    const supported = PerformanceObserver.supportedEntryTypes ?? []
    const observers: PerformanceObserver[] = []
    if (supported.includes('longtask')) {
      const observer = new PerformanceObserver((list) => {
        for (const entry of list.getEntries()) {
          recorder.recordLongTask(entry.duration, streamingRef.current)
        }
      })
      try {
        observer.observe({ entryTypes: ['longtask'] })
        observers.push(observer)
      } catch {
        // An unsupported entry type simply yields no data.
      }
    }
    if (supported.includes('event')) {
      const observer = new PerformanceObserver((list) => {
        for (const entry of list.getEntries()) recorder.recordInteraction(entry.duration)
      })
      const eventObserverInit: PerformanceObserverInit & { durationThreshold: number } = {
        type: 'event',
        durationThreshold: slowInteractionMs,
      }
      try {
        observer.observe(eventObserverInit)
        observers.push(observer)
      } catch {
        // An unsupported option simply yields no data.
      }
    }

    const timer = window.setInterval(() => {
      if (!document.hidden) report(false)
    }, checkIntervalMs)
    const onVisibilityChange = (): void => {
      if (document.hidden) report(true)
    }
    document.addEventListener('visibilitychange', onVisibilityChange)

    return () => {
      window.clearInterval(timer)
      document.removeEventListener('visibilitychange', onVisibilityChange)
      for (const observer of observers) observer.disconnect()
      report(true)
    }
  }, [])
}
