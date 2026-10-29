/** Window length for one client performance summary. */
const windowMs = 60_000

/** Content-free client performance window: main-thread blocking and slow interactions. */
export interface ClientPerformanceSummary {
  longTasks: number
  blockedMs: number
  maxTaskMs: number
  slowInteractions: number
  worstInteractionMs: number
  /** Blocked ms that landed while the agent was streaming — the composer-freeze case. */
  streamingBlockedMs: number
}

/**
 * Accumulates main-thread jank into bounded per-window counters. Pure and content-free: it
 * holds only durations and counts, never payloads, so it is safe to post to the app log and
 * simple to unit-test apart from the browser observers that feed it (see
 * [`useClientPerformanceLog`](./useClientPerformanceLog.ts)).
 */
export class ClientPerformanceRecorder {
  readonly #now: () => number
  #windowStartedAt: number
  #longTasks = 0
  #blockedMs = 0
  #maxTaskMs = 0
  #slowInteractions = 0
  #worstInteractionMs = 0
  #streamingBlockedMs = 0

  constructor(now: () => number = () => performance.now()) {
    this.#now = now
    this.#windowStartedAt = now()
  }

  /** Records one main-thread long task (browsers only emit tasks of at least 50 ms). */
  recordLongTask(durationMs: number, streaming: boolean): void {
    this.#longTasks += 1
    this.#blockedMs += durationMs
    this.#maxTaskMs = Math.max(this.#maxTaskMs, durationMs)
    if (streaming) this.#streamingBlockedMs += durationMs
  }

  /** Records one slow interaction's input-to-paint latency. */
  recordInteraction(durationMs: number): void {
    this.#slowInteractions += 1
    this.#worstInteractionMs = Math.max(this.#worstInteractionMs, durationMs)
  }

  /**
   * Returns a summary and resets the window. Without `force` it waits for the full window
   * and stays silent when nothing janked, so idle minutes produce no entries; `force`
   * (tab hide, unmount) flushes a partial window that still had jank.
   */
  drain(force = false): ClientPerformanceSummary | undefined {
    const now = this.#now()
    if (!force && now - this.#windowStartedAt < windowMs) return undefined
    const had = this.#longTasks > 0 || this.#slowInteractions > 0
    const summary: ClientPerformanceSummary = {
      longTasks: this.#longTasks,
      blockedMs: Math.round(this.#blockedMs),
      maxTaskMs: Math.round(this.#maxTaskMs),
      slowInteractions: this.#slowInteractions,
      worstInteractionMs: Math.round(this.#worstInteractionMs),
      streamingBlockedMs: Math.round(this.#streamingBlockedMs),
    }
    this.#windowStartedAt = now
    this.#longTasks = 0
    this.#blockedMs = 0
    this.#maxTaskMs = 0
    this.#slowInteractions = 0
    this.#worstInteractionMs = 0
    this.#streamingBlockedMs = 0
    return had ? summary : undefined
  }
}

/** Formats a summary as one content-free `key=value` line, matching the other client reports. */
export function formatClientPerformance(summary: ClientPerformanceSummary): string {
  return `longTasks=${summary.longTasks}; blockedMs=${summary.blockedMs}; `
    + `maxTaskMs=${summary.maxTaskMs}; slowInteractions=${summary.slowInteractions}; `
    + `worstInteractionMs=${summary.worstInteractionMs}; `
    + `streamingBlockedMs=${summary.streamingBlockedMs}`
}
