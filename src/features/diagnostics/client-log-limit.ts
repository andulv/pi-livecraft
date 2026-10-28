import type { ClientLogSource } from '../../../shared/types.ts'

/** Bounds reporting traffic itself, not just the server's stored entries. No queue or retries. */
export class ClientLogLimit {
  readonly #now: () => number
  #windowStartedAt: number
  #sent = 0
  #pending = 0
  #suppressed = 0
  readonly #seen = new Set<string>()

  constructor(now: () => number = () => performance.now()) {
    this.#now = now
    this.#windowStartedAt = now()
  }

  /** Returns the suppressed count to attach to this send, or undefined when it must be dropped. */
  start(source: ClientLogSource, message: string): number | undefined {
    const now = this.#now()
    if (now - this.#windowStartedAt >= 60_000) {
      this.#windowStartedAt = now
      this.#sent = 0
      this.#seen.clear()
    }
    const key = `${source}:${message}`
    if (this.#pending >= 2 || this.#sent >= 20 || this.#seen.has(key)) {
      this.#suppressed += 1
      return undefined
    }
    this.#seen.add(key)
    this.#sent += 1
    this.#pending += 1
    const suppressed = this.#suppressed
    this.#suppressed = 0
    return suppressed
  }

  finish(): void {
    this.#pending -= 1
  }
}
