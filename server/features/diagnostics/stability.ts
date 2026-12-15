import { monitorEventLoopDelay } from 'node:perf_hooks'
import type {
  StabilitySnapshot,
  StabilityStreamKind,
  StabilityWindow,
  TerminalActivity,
} from '../../../shared/types.ts'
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
  capturedFrames: number
  capturedBytes: number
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
  sampleTerminals?: () => TerminalActivity
  loopDelay?: LoopDelayHistogram
  now?: () => number
  onSample?: (window: StabilityWindow, viewerWork: boolean) => void
}

interface BrowserTotals {
  frames: number
  bytes: number
  state: string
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
  readonly #browserTotals = new WeakMap<object, BrowserTotals>()
  #recent: StabilityWindow[] = []
  #peakStreams = 0
  #activityStartedAt: number
  #activityWindows = 0
  #timer: ReturnType<typeof setInterval> | undefined

  constructor(options: StabilityMonitorOptions) {
    this.#sink = options.sink
    this.#sampleBrowsers = options.sampleBrowsers ?? (() => [])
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
    this.#onSample?.(window, browser.frames > 0 || hasTerminalWork(terminal))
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

  /** Converts per-instance cumulative counters into this window's frames, bytes, and states. */
  #sampleBrowserWindow(): StabilityWindow['browser'] {
    const window = { live: 0, viewers: 0, frames: 0, bytes: 0 }
    for (const sample of this.#sampleBrowsers()) {
      const previous = this.#browserTotals.get(sample.session)
      // A restarted capture resets its counters, so a smaller value starts a new count.
      const frames = previous && sample.capturedFrames >= previous.frames
        ? sample.capturedFrames - previous.frames
        : sample.capturedFrames
      const bytes = previous && sample.capturedBytes >= previous.bytes
        ? sample.capturedBytes - previous.bytes
        : sample.capturedBytes
      if (previous && previous.state !== sample.state)
        this.#sink('browser-state', { from: previous.state, to: sample.state })
      this.#browserTotals.set(sample.session, {
        frames: sample.capturedFrames,
        bytes: sample.capturedBytes,
        state: sample.state,
      })
      if (sample.state === 'live') window.live += 1
      window.viewers += sample.viewerCount
      window.frames += frames
      window.bytes += bytes
    }
    return window
  }

  /** Reuse the ring instead of maintaining a second set of rolling counters. */
  #summarizeActivity(durationMs: number): void {
    const windows = this.#recent.slice(-activityWindows)
    const browser = { live: 0, maxViewers: 0, frames: 0, bytes: 0 }
    const terminal = emptyTerminalActivity()
    let maxViewers = 0
    for (const sample of windows) {
      browser.frames += sample.browser.frames
      browser.bytes += sample.browser.bytes
      browser.maxViewers = Math.max(browser.maxViewers, sample.browser.viewers)
      browser.live = Math.max(browser.live, sample.browser.live)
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
    if (browser.frames || browser.maxViewers) {
      this.#sink('browser-activity', {
        ...browser,
        fps: round(browser.frames / (durationMs / 1000)),
        durationMs,
      })
    }
    if (hasTerminalWork(terminal)) {
      this.#sink('terminal-activity', { ...terminal, maxViewers, durationMs })
    }
  }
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
