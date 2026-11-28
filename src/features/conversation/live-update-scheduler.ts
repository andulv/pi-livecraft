/**
 * Coalesces streamed updates into commits that are never closer together than the interval.
 * Several `schedule()` calls before a commit merge into that one commit, and the first commit
 * after an idle period runs as soon as possible. Pure and content-free: its owner supplies the
 * timers, so it is unit-tested apart from the runtime that owns it (see `useConversationRuntime`).
 */
export class LiveUpdateScheduler {
  readonly #flush: () => void
  readonly #intervalMs: number
  readonly #now: () => number
  readonly #setTimer: (callback: () => void, delayMs: number) => number
  readonly #clearTimer: (timer: number) => void
  #timer: number | undefined
  #committedAt: number | undefined

  constructor(
    flush: () => void,
    options: {
      intervalMs: number
      setTimer: (callback: () => void, delayMs: number) => number
      clearTimer: (timer: number) => void
      now?: () => number
    },
  ) {
    this.#flush = flush
    this.#intervalMs = options.intervalMs
    this.#now = options.now ?? (() => performance.now())
    this.#setTimer = options.setTimer
    this.#clearTimer = options.clearTimer
  }

  /** Schedules one commit; further calls before it runs merge into it. */
  schedule(): void {
    if (this.#timer !== undefined) return
    const earliest = this.#committedAt === undefined ? 0 : this.#committedAt + this.#intervalMs
    this.#timer = this.#setTimer(() => {
      this.#timer = undefined
      this.#committedAt = this.#now()
      this.#flush()
    }, Math.max(0, earliest - this.#now()))
  }

  /** Drops a commit that has not run yet. */
  cancel(): void {
    if (this.#timer !== undefined) this.#clearTimer(this.#timer)
    this.#timer = undefined
  }

  get pending(): boolean {
    return this.#timer !== undefined
  }
}
