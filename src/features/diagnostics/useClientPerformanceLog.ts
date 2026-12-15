import { useEffect, type RefObject } from 'react'
import type { ConversationStream } from '../conversation/conversation-stream.ts'
import { postClientLog } from '../../api.ts'
import { ClientPerformanceRecorder } from './client-performance.ts'
import { maxima, sampleTerminalWrites, workload } from './workload.ts'

export interface ClientPerformanceScope {
  streaming: boolean
  events: number
  historyMessages: number
  panel: string
  viewer: string
}

const tickMs = 1000

/** A single visible-only clock detects main-thread stalls even without the Long Tasks API.
 * No animation loop, key contents, component state updates or per-event network writes. */
export function useClientPerformanceLog(
  scope: RefObject<ClientPerformanceScope>,
  stream: ConversationStream,
): void {
  useEffect(() => {
    const recorder = new ClientPerformanceRecorder()
    let seenEvents = scope.current.events
    let previous = { ...workload }
    let lastTick = performance.now()
    let started = lastTick
    let timer: number | undefined
    const report = (force: boolean): void => {
      const now = performance.now()
      if (!force && now - started < 60_000) return
      const { events, historyMessages, panel, viewer } = scope.current
      const { liveMessages, toolExecutions } = stream.getSnapshot()
      recorder.recordEvents(events - seenEvents)
      seenEvents = events
      recorder.recordScope(historyMessages + liveMessages.length, toolExecutions.length)
      const delta = { ...workload }
      for (const key of Object.keys(delta) as Array<keyof typeof workload>) {
        delta[key] -= previous[key]
      }
      previous = { ...workload }
      const terminal = sampleTerminalWrites()
      const summary = recorder.drain(
        true,
        delta.emptyVisible + delta.emptyReconnect + delta.browserFrames + delta.browserDecodedFrames
            + delta.browserDecodeFailures + delta.browserReconnects + delta.terminalWrites
            + delta.terminalParsedBytes + terminal.terminalPendingBytes > 0,
      )
      started = now
      if (summary) {
        void postClientLog('client-performance', {
          ...summary,
          ...delta,
          ...maxima,
          ...terminal,
          panel,
          viewer,
          dom: document.getElementsByTagName('*').length,
          mountedRows: document.getElementsByClassName('conversation-history-entry').length,
        })
      }
      for (const key of Object.keys(maxima) as (keyof typeof maxima)[]) maxima[key] = 0
    }

    const supported = globalThis.PerformanceObserver?.supportedEntryTypes ?? []
    const observers: PerformanceObserver[] = []
    const observe = (type: string, record: (entry: PerformanceEntry) => void): void => {
      if (!supported.includes(type)) return
      const observer = new PerformanceObserver(list => {
        for (const entry of list.getEntries()) record(entry)
      })
      try {
        const options = type === 'event' ? { type, durationThreshold: 16 } : { type }
        observer.observe(options)
        observers.push(observer)
      } catch {
        observer.disconnect()
      }
    }
    observe('longtask', entry => recorder.recordLongTask(entry.duration, scope.current.streaming))
    observe('event', entry => {
      if (entry.duration >= 200) recorder.recordInteraction(entry.duration, entry.startTime)
      const timing = entry as PerformanceEventTiming
      if (entry.name === 'keydown' && isComposer(timing.target)) recorder.recordKeyTiming(timing)
    })
    const onKey = (event: KeyboardEvent) => {
      if (isComposer(event.target)) recorder.recordKey()
    }
    const visibility = (): void => {
      window.clearInterval(timer)
      recorder.setHidden(document.hidden)
      if (document.hidden) {
        report(true)
        return
      }
      lastTick = performance.now()
      timer = window.setInterval(() => {
        if (document.hidden) return
        const now = performance.now()
        recorder.recordTimerLag(now - lastTick - tickMs)
        lastTick = now
        report(false)
      }, tickMs)
    }
    document.addEventListener('keydown', onKey, true)
    document.addEventListener('visibilitychange', visibility)
    visibility()
    return () => {
      window.clearInterval(timer)
      document.removeEventListener('keydown', onKey, true)
      document.removeEventListener('visibilitychange', visibility)
      for (const observer of observers) observer.disconnect()
      report(true)
    }
  }, [scope, stream])
}

function isComposer(target: EventTarget | null): boolean {
  return target instanceof HTMLTextAreaElement && target.closest('.composer') !== null
}
