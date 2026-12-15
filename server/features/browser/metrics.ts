import { emptyBrowserActivity, type BrowserActivity } from '../../../shared/browser-activity.ts'

/** One bounded accumulator per browser service. Counters survive a page disappearing between
 * samples. Capture time is summed over pages, not multiplied by the number of viewers. */
export class BrowserMetrics {
  window = emptyBrowserActivity()
  readonly now: () => number
  #lastChange = 0
  #pending = 0

  constructor(now: () => number = () => performance.now()) {
    this.now = now
  }

  #accountCapture(now: number): void {
    this.window.captureActiveMs += (now - this.#lastChange) * this.window.live
    this.#lastChange = now
  }

  start(restart: boolean): number {
    const now = this.now()
    this.#accountCapture(now)
    this.window.live++
    this.window.captureStarts++
    if (restart) this.window.captureRestarts++
    return now
  }

  stop(): void {
    this.#accountCapture(this.now())
    this.window.live--
    this.window.captureStops++
  }

  pending(delta: 1 | -1): void {
    this.#pending += delta
    this.window.pendingFramesPeak = Math.max(this.window.pendingFramesPeak, this.#pending)
  }

  drain(): BrowserActivity {
    this.#accountCapture(this.now())
    const result = this.window
    this.window = emptyBrowserActivity()
    this.window.live = result.live
    this.window.pendingFramesPeak = this.#pending
    for (const key of Object.keys(result) as (keyof BrowserActivity)[]) {
      if (key.endsWith('Ms')) result[key] = Math.round(result[key])
    }
    return result
  }
}
