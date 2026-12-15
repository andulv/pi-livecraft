import { monitorEventLoopDelay } from 'node:perf_hooks'
import type {
  StabilitySnapshot,
  StabilityStreamKind,
  StabilityWindow,
  TerminalActivity,
} from '../../../shared/types.ts'
import { emptyBrowserActivity, type BrowserActivity } from '../../../shared/browser-activity.ts'
import { emptyTerminalActivity } from '../terminal/metrics.ts'

/** Length of one sampling window. */
export const stabilityWindowMs = 10_000
/** Windows kept for `GET /api/diagnostics` (ten minutes). */
const maxRecentWindows = 60
/** A window whose worst event-loop delay reaches this is logged as `event-loop-lag`. */
export const eventLoopLagThresholdMs = 200
/** Use the same completed stability windows for both viewer summaries. */
const activityWindows = 6

/** One browser instance's capture counters; `session` is an opaque identity, never logged. */
export interface BrowserCaptureSample {
  session: object
  state: string
  viewerCount: number
}

export type StabilityLogKind =
  | 'event-loop-lag'
  | 'sse-close'
  | 'browser-activity'
  | 'terminal-activity'
  | 'browser-state'

export type StabilitySink = (kind: StabilityLogKind, fields: Record<string, unknown>) => void

/** The subset of a Node event-loop delay histogram the monitor reads (nanoseconds). */
export interface LoopDelayHistogram {
  readonly max: number
  percentile(percentile: number): number
  reset(): void
  enable(): void
  disable(): void
}

/** The subset of a `ServerResponse` needed to track a long-lived stream. */
export interface TrackedResponse {
  once(event: 'close', listener: () => void): unknown
  /** Only HTTP responses have it, so a WebSocket's closure is logged as `transport-closed`. */
  readonly writableFinished?: boolean
}

export interface StabilityMonitorOptions {
  sink: StabilitySink
  sampleBrowsers?: () => BrowserCaptureSample[]
  sampleBrowserActivity?: () => BrowserActivity
  sampleTerminals?: () => TerminalActivity
  loopDelay?: LoopDelayHistogram
  now?: () => number
  onSample?: (window: StabilityWindow, viewerWork: boolean) => void
}

/**
 * Bounded, content-free stability signals for diagnosing connection loss and stalls:
 * backend event-loop delay, open long-lived streams by kind, `/api/events` closures, and
 * browser capture and terminal activity. Every window is kept in memory for diagnostics; the
 * app log receives only anomalies, closures, state changes, and one capture summary per
 * active minute, so entries line up with client `sse-drop` and `fetch-stall` reports.
 */
export class StabilityMonitor {
  readonly #sink: StabilitySink
  readonly #sampleBrowsers: () => BrowserCaptureSample[]
  readonly #sampleTerminals: () => TerminalActivity
  readonly #loopDelay: LoopDelayHistogram
  readonly #now: () => number
  readonly #onSample: StabilityMonitorOptions['onSample']
  readonly #open: Record<StabilityStreamKind, number> = {
    'events': 0,
    'browser-socket': 0,
    'terminal': 0,
  }
  readonly #browserStates = new WeakMap<object, string>()
  readonly #sampleBrowserActivity: () => BrowserActivity
  #recent: StabilityWindow[] = []
  #peakStreams = 0
  #activityStartedAt: number
  #activityWindows = 0
  #timer: ReturnType<typeof setInterval> | undefined

  constructor(options: StabilityMonitorOptions) {
    this.#sink = options.sink
    this.#sampleBrowsers = options.sampleBrowsers ?? (() => [])
    this.#sampleBrowserActivity = options.sampleBrowserActivity ?? emptyBrowserActivity
    this.#loopDelay = options.loopDelay ?? monitorEventLoopDelay({ resolution: 10 })
    this.#now = options.now ?? Date.now
    this.#onSample = options.onSample
    this.#sampleTerminals = options.sampleTerminals ?? emptyTerminalActivity
    this.#activityStartedAt = this.#now()
  }

  /** Starts sampling; the timer never keeps the process alive. */
  start(): void {
    if (this.#timer) return
    this.#loopDelay.enable()
    this.#timer = setInterval(() => this.sample(), stabilityWindowMs)
    this.#timer.unref()
  }

  stop(): void {
    if (this.#timer) clearInterval(this.#timer)
    this.#timer = undefined
    this.#loopDelay.disable()
  }

  /**
   * Counts one long-lived stream until it closes. Manager event stream closures are logged
   * with their lifetime and who closed them.
   */
  trackStream(kind: StabilityStreamKind, response: TrackedResponse): void {
    const openedAt = this.#now()
    this.#open[kind] += 1
    const total = this.#totalOpen()
    this.#peakStreams = Math.max(this.#peakStreams, total)
    response.once('close', () => {
      this.#open[kind] = Math.max(0, this.#open[kind] - 1)

      if (kind !== 'events') return
      this.#sink('sse-close', {
        lifetimeMs: Math.max(0, this.#now() - openedAt),
        reason: response.writableFinished ? 'server-finished' : 'transport-closed',
        open: { ...this.#open },
      })
    })
  }

  /** Closes one sampling window; the interval timer calls it, tests call it directly. */
  sample(): void {
    const loopP50Ms = round(this.#loopDelay.percentile(50) / 1e6)
    const loopP99Ms = round(this.#loopDelay.percentile(99) / 1e6)
    const loopMaxMs = round(this.#loopDelay.max / 1e6)
    this.#loopDelay.reset()
    const browser = this.#sampleBrowserWindow()
    const terminal = this.#sampleTerminals()
    const window: StabilityWindow = {
      t: this.#now(),
      loopP50Ms,
      loopP99Ms,
      loopMaxMs,
      streams: { ...this.#open },
      browser,
      terminal,
    }
    this.#recent.push(window)
    if (this.#recent.length > maxRecentWindows) this.#recent.shift()
    if (loopMaxMs >= eventLoopLagThresholdMs) {
      this.#sink('event-loop-lag', {
        p50Ms: loopP50Ms,
        p99Ms: loopP99Ms,
        maxMs: loopMaxMs,
        windowMs: stabilityWindowMs,
        streams: window.streams,
        browserFrames: browser.frames,
        browserSentBytes: browser.sentBytes,
        browserSupersededFrames: browser.supersededFrames,
        browserAckMaxMs: browser.ackMaxMs,
        terminalBytes: terminal.ptyBytes,
        terminalPausedMs: terminal.pausedMs,
        mirrorPeakBytes: terminal.mirrorPeakBytes,
        socketPeakBytes: terminal.socketPeakBytes,
      })
    }
    if (++this.#activityWindows === activityWindows) {
      this.#summarizeActivity(Math.max(1, window.t - this.#activityStartedAt))
      this.#activityStartedAt = window.t
      this.#activityWindows = 0
    }
    this.#onSample?.(window, hasBrowserWork(browser) || hasTerminalWork(terminal))
  }

  /** Serializes the recent windows and current stream counts; bounded and content-free. */
  snapshotState(): StabilitySnapshot {
    return {
      windowMs: stabilityWindowMs,
      streams: { ...this.#open },
      peakStreams: this.#peakStreams,
      recent: [...this.#recent],
    }
  }

  #totalOpen(): number {
    return this.#open['events'] + this.#open['browser-socket'] + this.#open['terminal']
  }

  /** Count traffic even for short-lived pages; only viewer and state gauges need a page sample. */
  #sampleBrowserWindow(): BrowserActivity {
    const window = this.#sampleBrowserActivity()
    for (const { session, state, viewerCount } of this.#sampleBrowsers()) {
      const previous = this.#browserStates.get(session)
      if (previous && previous !== state) this.#sink('browser-state', { from: previous, to: state })
      this.#browserStates.set(session, state)
      window.viewers += viewerCount
    }
    return window
  }

  /** Reuse the ring instead of maintaining a second set of rolling counters. */
  #summarizeActivity(durationMs: number): void {
    const windows = this.#recent.slice(-activityWindows)
    const browser = emptyBrowserActivity()
    const terminal = emptyTerminalActivity()
    let maxViewers = 0
    for (const sample of windows) {
      for (const key of Object.keys(browser) as (keyof BrowserActivity)[]) {
        const value = sample.browser[key]
        if (key === 'live' || key === 'viewers' || key.endsWith('MaxMs') || key.includes('Peak'))
          browser[key] = Math.max(browser[key], value)
        else browser[key] += value
      }
      maxViewers = Math.max(maxViewers, sample.streams.terminal)
      for (const key of Object.keys(terminal) as (keyof TerminalActivity)[]) {
        const value = sample.terminal[key]
        if (key === 'mirrorPendingBytes') terminal[key] = value
        else if (
          key === 'live' || key === 'unwatched' || key === 'mirrorPeakBytes'
          || key === 'socketPeakBytes'
        )
          terminal[key] = Math.max(terminal[key], value)
        else terminal[key] += value
      }
    }
    if (hasBrowserWork(browser) || browser.viewers) {
      const { viewers, ...activity } = browser
      this.#sink('browser-activity', {
        ...activity,
        maxViewers: viewers,
        fps: round(browser.frames / (durationMs / 1000)),
        durationMs,
      })
    }
    if (hasTerminalWork(terminal)) {
      this.#sink('terminal-activity', { ...terminal, maxViewers, durationMs })
    }
  }
}

function hasBrowserWork(b: BrowserActivity): boolean {
  return Boolean(
    b.frames || b.sentFrames || b.acknowledgedFrames || b.ackTimeouts
      || b.captureStarts || b.captureStops || b.captureErrors || b.inputDispatches
      || b.discardedInputs || b.hoverQueries,
  )
}

function hasTerminalWork(t: TerminalActivity): boolean {
  return Boolean(
    t.ptyBytes || t.flushes || t.replayBytes || t.restores || t.resumes
      || t.pausedMs || t.congestions || t.backlogPauses,
  )
}

function round(value: number): number {
  return Number.isFinite(value) ? Math.round(value * 10) / 10 : 0
}
