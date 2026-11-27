import { useEffect, type RefObject } from 'react'

import { postClientLog } from '../../api.ts'
import { ClientPerformanceRecorder, formatClientPerformance } from './client-performance.ts'

/** How often the timer checks whether the window elapsed. */
const checkIntervalMs = 10_000
/** Only interactions slower than this (input to next paint) are counted as jank. */
const slowInteractionMs = 200

/**
 * The scale and stream state a client performance window is reported against. The caller
 * owns one ref and mutates it, so the observers read the current values at drain time
 * without re-subscribing, and a main thread blocked by the very jank being measured cannot
 * make the report stale.
 */
export interface ClientPerformanceScope {
  /** True while Pi is streaming into the selected session. */
  streaming: boolean
  /** Manager SSE events delivered since the page loaded; monotonic. */
  events: number
  /** Conversation messages rendered for the selected session. */
  messages: number
  /** Live tool executions rendered for the selected session. */
  tools: number
}

/**
 * Observes main-thread long tasks and slow interactions with the browser's own
 * `PerformanceObserver`, then posts one bounded summary per active minute to the app log.
 * The observers are passive (the browser collects the entries; this only sums deltas), fire
 * only when something janks, and pause while the tab is hidden. `streaming` tags blocking
 * that coincided with agent streaming — the composer-freeze case we want to measure — while
 * the scope's event count and rendered scale separate Pi's output volume from our per-event
 * render cost.
 */
export function useClientPerformanceLog(scope: RefObject<ClientPerformanceScope>): void {
  // Subscribes once: `scope` is a stable ref the caller mutates in place, so the observers read
  // current values at drain time and a main thread blocked by the jank being measured cannot
  // make the report stale.
  // oxlint-disable react-hooks/exhaustive-deps
  useEffect(() => {
    if (typeof PerformanceObserver === 'undefined') return
    const recorder = new ClientPerformanceRecorder()
    let seenEvents = scope.current.events
    recorder.setHidden(document.hidden)

    const report = (force: boolean): void => {
      const { events, messages, tools } = scope.current
      if (events > seenEvents) recorder.recordEvents(events - seenEvents)
      seenEvents = events
      recorder.recordScope(messages, tools)
      recorder.recordDom(document.getElementsByTagName('*').length)
      const summary = recorder.drain(force)
      if (summary) void postClientLog('client-performance', formatClientPerformance(summary))
    }

    const supported = PerformanceObserver.supportedEntryTypes ?? []
    const observers: PerformanceObserver[] = []
    if (supported.includes('longtask')) {
      const observer = new PerformanceObserver((list) => {
        for (const entry of list.getEntries()) {
          recorder.recordLongTask(entry.duration, scope.current.streaming)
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
        for (const entry of list.getEntries()) {
          recorder.recordInteraction(entry.duration, entry.startTime)
        }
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
      recorder.setHidden(document.hidden)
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
