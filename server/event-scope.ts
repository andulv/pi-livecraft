/**
 * Pi event types that stream one session's output. They are the bulk of what Pi emits and are of
 * use only to a tab that shows that session. Every other event goes to every tab, including
 * `tool_execution_end`, which refreshes the Git widget for any session in the workspace.
 */
const streamedEventTypes = new Set([
  'message_start',
  'message_update',
  'message_end',
  'tool_execution_start',
  'tool_execution_update',
])

interface ScopedEvent {
  event: string
  sessionId: string
  data?: unknown
}

/**
 * Decides which open `/api/events` stream receives which event. A tab names the sessions whose
 * stream it renders through `POST /api/events/focus`, keyed by the page token it opened the
 * stream with; a delta for any other session is then not written to it. With several sessions
 * working at once, most of what Pi emits is of no use to a given tab, and parsing it costs
 * main-thread time in every tab, including background ones that share a browser process.
 * A stream whose tab has not named any sessions receives everything, so the first moments after
 * a load and any client that never reports focus behave as before.
 */
export class EventScope {
  readonly #viewOf = new WeakMap<object, string>()
  readonly #sessions = new Map<string, Set<string>>()

  /** Tags an opening stream with its tab's page token. */
  attach(stream: object, view: string | undefined): void {
    if (view) this.#viewOf.set(stream, view)
  }

  /**
   * Forgets a closing stream and its tab's focus. The tab names its sessions again when its
   * stream reopens, so nothing is kept for a tab that has gone away.
   */
  detach(stream: object): void {
    const view = this.#viewOf.get(stream)
    if (view !== undefined) this.#sessions.delete(view)
    this.#viewOf.delete(stream)
  }

  focus(view: string, sessionIds: readonly string[]): void {
    this.#sessions.set(view, new Set(sessionIds))
  }

  /** True when this stream must receive this event. */
  delivers(stream: object, event: ScopedEvent): boolean {
    if (event.event !== 'pi' || !isStreamedType(event.data)) return true
    const view = this.#viewOf.get(stream)
    if (view === undefined) return true
    const sessions = this.#sessions.get(view)
    return sessions === undefined || sessions.has(event.sessionId)
  }
}

function isStreamedType(data: unknown): boolean {
  if (typeof data !== 'object' || data === null) return false
  const type = (data as { type?: unknown }).type
  return typeof type === 'string' && streamedEventTypes.has(type)
}
