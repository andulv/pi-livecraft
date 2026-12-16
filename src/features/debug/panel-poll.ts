/** Interval ticks must not supersede slow reads. Explicit refreshes (including after a
 * mutation) still need fresh data, even when an older cycle has not completed yet. */
export class PanelPoll {
  #pending?: symbol

  start(explicit: boolean): symbol | undefined {
    if (this.#pending && !explicit) return undefined
    this.#pending = Symbol()
    return this.#pending
  }

  /** Sources can publish independently without releasing a still-pending cycle. */
  current(cycle: symbol): boolean {
    return cycle === this.#pending
  }

  /** Only the newest cycle may publish its result or allow another automatic read. */
  finish(cycle: symbol): boolean {
    if (!this.current(cycle)) return false
    this.#pending = undefined
    return true
  }
}
