/** Window length for one client performance summary. */
const windowMs = 60_000
/** Cap on hidden spans retained per window; a minute rarely hides more than a handful. */
const maxHiddenSpans = 64

/**
 * Content-free client performance window: main-thread blocking and slow interactions, plus
 * the event volume and rendered scale that make those numbers comparable between windows.
 * Without the scale, a heavily blocked minute on a 300-message session is indistinguishable
 * from one on a 5,000-message session; without the event count, Pi's output rate cannot be
 * separated from our per-event render cost.
 */
export interface ClientPerformanceSummary {
  windowMs: number
  composerKeys: number
  timedKeys: number
  keysUnder50: number
  keysUnder200: number
  keysUnder1000: number
  keysOver1000: number
  worstKeyMs: number
  queueMs: number
  handlerMs: number
  paintMs: number
  maxTimerLagMs: number
  longTasks: number
  blockedMs: number
  maxTaskMs: number
  slowInteractions: number
  worstInteractionMs: number
  /** Blocked ms that landed while the agent was streaming — the composer-freeze case. */
  streamingBlockedMs: number
  /** Manager events delivered to this page in the window: the volume Pi drives at us. */
  events: number
  /** Conversation messages rendered when the window closed — the scale denominator. */
  messages: number
  /** Live tool executions rendered when the window closed. */
  tools: number
  /** Ms the tab spent hidden in the window; rendering is throttled then, so rates need it. */
  hiddenMs: number
  /**
   * Slow interactions that began while the tab was hidden. Their input-to-paint latency
   * measures the browser's rendering throttle rather than app jank, so they are kept apart
   * from `slowInteractions` instead of inflating it.
   */
  hiddenInteractions: number
  /** Elements in the document when the window closed: the size every style and layout pass scales with. */
  dom: number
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
  #keys = emptyKeys()
  #maxTimerLagMs = 0
  #longTasks = 0
  #blockedMs = 0
  #maxTaskMs = 0
  #slowInteractions = 0
  #worstInteractionMs = 0
  #streamingBlockedMs = 0
  #events = 0
  #messages = 0
  #tools = 0
  #hiddenMs = 0
  #hiddenInteractions = 0
  #dom = 0
  /** Closed hidden spans of this window, in the recorder's own time base. */
  #hiddenSpans: [number, number][] = []
  /** Start of the still-open hidden span, or undefined while visible. */
  #hiddenSince: number | undefined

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

  /**
   * Records one slow interaction's input-to-paint latency. `startedAt` is the entry's start
   * in the recorder's time base; an interaction that began while hidden is counted apart
   * because the browser defers its paint, so the latency is not app jank.
   */
  recordInteraction(durationMs: number, startedAt: number): void {
    if (this.#wasHiddenAt(startedAt)) {
      this.#hiddenInteractions += 1
      return
    }
    this.#slowInteractions += 1
    this.#worstInteractionMs = Math.max(this.#worstInteractionMs, durationMs)
  }

  /** Counts all visible composer keydowns, even below Event Timing's 16 ms minimum. */
  recordKey(): void {
    if (this.#hiddenSince === undefined) this.#keys.composerKeys++
  }

  recordKeyTiming(
    entry: Pick<
      PerformanceEventTiming,
      'startTime' | 'processingStart' | 'processingEnd' | 'duration'
    >,
  ): void {
    const { startTime, processingStart, processingEnd, duration } = entry
    if (
      this.#wasHiddenAt(startTime) || this.#hiddenSince !== undefined
      || this.#hiddenSpans.some(([start]) => start >= startTime && start < startTime + duration)
    ) return
    const keys = this.#keys
    keys.timedKeys++
    if (duration < 50) keys.keysUnder50++
    else if (duration < 200) keys.keysUnder200++
    else if (duration < 1000) keys.keysUnder1000++
    else keys.keysOver1000++
    if (duration <= keys.worstKeyMs) return
    keys.worstKeyMs = Math.round(duration)
    keys.queueMs = Math.max(0, Math.round(processingStart - startTime))
    keys.handlerMs = Math.max(0, Math.round(processingEnd - processingStart))
    // Event Timing rounds duration independently of its processing timestamps.
    keys.paintMs = Math.max(0, Math.round(duration - (processingEnd - startTime)))
  }

  recordTimerLag(ms: number): void {
    if (this.#hiddenSince === undefined)
      this.#maxTimerLagMs = Math.max(this.#maxTimerLagMs, Math.round(ms))
  }

  /** Adds manager events delivered since the previous call. */
  recordEvents(count: number): void {
    this.#events += count
  }

  /** Records the rendered scale; the last call before a drain is the one reported. */
  recordScope(messages: number, tools: number): void {
    this.#messages = messages
    this.#tools = tools
  }

  /** Records the document's element count; the last call before a drain is the one reported. */
  recordDom(dom: number): void {
    this.#dom = dom
  }

  /**
   * Opens or closes a hidden span. Spans both total `hiddenMs` and classify interactions,
   * so a call that arrives late still attributes the entries it carries correctly.
   */
  setHidden(hidden: boolean): void {
    if (hidden) {
      this.#hiddenSince ??= this.#now()
      return
    }
    if (this.#hiddenSince !== undefined) this.#closeHiddenSpan(this.#now())
  }

  #closeHiddenSpan(end: number): void {
    const start = this.#hiddenSince
    this.#hiddenSince = undefined
    if (start === undefined) return
    this.#hiddenMs += Math.max(0, end - start)
    if (this.#hiddenSpans.length >= maxHiddenSpans) this.#hiddenSpans.shift()
    this.#hiddenSpans.push([start, end])
  }

  #wasHiddenAt(at: number): boolean {
    if (this.#hiddenSince !== undefined && at >= this.#hiddenSince) return true
    return this.#hiddenSpans.some(([start, end]) => at >= start && at <= end)
  }

  /** Active minutes include healthy typing and streaming. Idle windows stay silent. */
  drain(force = false, hasActivity = false): ClientPerformanceSummary | undefined {
    const now = this.#now()
    if (!force && now - this.#windowStartedAt < windowMs) return undefined
    // A tab still hidden keeps its span open across the boundary, so the next window still
    // classifies its deferred interactions as hidden.
    if (this.#hiddenSince !== undefined) {
      this.#closeHiddenSpan(now)
      this.#hiddenSince = now
    }
    const had = this.#longTasks > 0 || this.#slowInteractions > 0 || this.#keys.composerKeys > 0
      || this.#keys.timedKeys > 0 || this.#events > 0 || this.#maxTimerLagMs >= 200
    const summary: ClientPerformanceSummary = {
      ...this.#keys,
      windowMs: Math.round(now - this.#windowStartedAt),
      maxTimerLagMs: this.#maxTimerLagMs,
      longTasks: this.#longTasks,
      blockedMs: Math.round(this.#blockedMs),
      maxTaskMs: Math.round(this.#maxTaskMs),
      slowInteractions: this.#slowInteractions,
      worstInteractionMs: Math.round(this.#worstInteractionMs),
      streamingBlockedMs: Math.round(this.#streamingBlockedMs),
      events: this.#events,
      messages: this.#messages,
      tools: this.#tools,
      hiddenMs: Math.round(this.#hiddenMs),
      hiddenInteractions: this.#hiddenInteractions,
      dom: this.#dom,
    }
    this.#windowStartedAt = now
    this.#keys = emptyKeys()
    this.#maxTimerLagMs = 0
    this.#longTasks = 0
    this.#blockedMs = 0
    this.#maxTaskMs = 0
    this.#slowInteractions = 0
    this.#worstInteractionMs = 0
    this.#streamingBlockedMs = 0
    this.#events = 0
    this.#messages = 0
    this.#tools = 0
    this.#hiddenMs = 0
    this.#hiddenInteractions = 0
    // Keep the bounded span history: delayed paint entries can cross a drain.
    this.#dom = 0
    return had || hasActivity ? summary : undefined
  }
}

function emptyKeys() {
  return {
    composerKeys: 0,
    timedKeys: 0,
    keysUnder50: 0,
    keysUnder200: 0,
    keysUnder1000: 0,
    keysOver1000: 0,
    worstKeyMs: 0,
    queueMs: 0,
    handlerMs: 0,
    paintMs: 0,
  }
}
