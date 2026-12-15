import type { TerminalActivity } from '../../../shared/types.ts'

export function emptyTerminalActivity(): TerminalActivity {
  return {
    live: 0,
    unwatched: 0,
    ptyBytes: 0,
    ptyChunks: 0,
    flushes: 0,
    unwatchedBytes: 0,
    liveEncodes: 0,
    outputBytes: 0,
    outputMessages: 0,
    replayBytes: 0,
    restores: 0,
    resumes: 0,
    mirrorPendingBytes: 0,
    mirrorPeakBytes: 0,
    socketPeakBytes: 0,
    congestions: 0,
    backlogPauses: 0,
    socketPauses: 0,
    pausedMs: 0,
  }
}

/** One accumulator per service, not per viewer. Closed shells still contribute to this window.
 * No payload retention, timers or clock reads on the output path. */
export class TerminalMetrics {
  window = emptyTerminalActivity()
  readonly #now: () => number
  #paused = 0
  #lastChange = 0

  constructor(now: () => number = () => performance.now()) {
    this.#now = now
  }

  mirrorQueued(bytes: number): void {
    this.window.mirrorPendingBytes += bytes
    this.window.mirrorPeakBytes = Math.max(
      this.window.mirrorPeakBytes,
      this.window.mirrorPendingBytes,
    )
  }

  /** Charge a pause spanning a sample boundary to both windows, never twice to one shell. */
  #accountPaused(): void {
    const now = this.#now()
    this.window.pausedMs += (now - this.#lastChange) * this.#paused
    this.#lastChange = now
  }

  pause(socket: boolean): void {
    this.#accountPaused()
    this.#paused++
    if (socket) this.window.socketPauses++
    else this.window.backlogPauses++
  }

  resume(): void {
    this.#accountPaused()
    this.#paused--
  }

  drain(): TerminalActivity {
    if (this.#paused) this.#accountPaused()
    const activity = this.window
    activity.pausedMs = Math.round(activity.pausedMs)
    this.window = emptyTerminalActivity()
    this.window.live = activity.live
    this.window.unwatched = activity.unwatched
    this.window.mirrorPendingBytes = this.window.mirrorPeakBytes = activity.mirrorPendingBytes
    return activity
  }
}
