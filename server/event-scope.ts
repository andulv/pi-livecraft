import type { ManagerEvent, SessionSnapshot } from '../shared/types.ts'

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
 * Decides which tab's event stream receives which event. A tab names the sessions whose stream
 * it renders with a focus message on its own event socket; a delta for any other session is
 * then not sent to it. With several sessions working at once, most of what Pi emits is of no use
 * to a given tab, and parsing it costs main-thread time in every tab, including background ones
 * that share a browser process. A stream that has not named any sessions receives everything, so
 * the moments after it opens behave as before. Focus belongs to the stream and is released with
 * it.
 */
export class EventScope {
  readonly #sessions = new WeakMap<object, ReadonlySet<string>>()

  focus(stream: object, sessionIds: readonly string[]): void {
    this.#sessions.set(stream, new Set(sessionIds))
  }

  /** True when this stream must receive this event. */
  delivers(stream: object, event: ScopedEvent): boolean {
    if (event.event !== 'pi' || !isStreamedType(event.data)) return true
    const sessions = this.#sessions.get(stream)
    return sessions === undefined || sessions.has(event.sessionId)
  }
}

/**
 * Rebase only transient output, never lifecycle effects or dialogs. An HTTP catch-up alone
 * can race a newer delta and leave that delta appended to the pre-hide message.
 */
export function streamResume(
  sessionId: string,
  sequence: number,
  events: SessionSnapshot['liveEvents'],
): ManagerEvent {
  return {
    kind: 'event',
    event: 'stream_resume',
    sessionId,
    sequence,
    data: events.filter(({ data }) => isStreamedType(data)).map(({ data }) => data),
  }
}

function isStreamedType(data: unknown): boolean {
  if (typeof data !== 'object' || data === null) return false
  const type = (data as { type?: unknown }).type
  return typeof type === 'string' && streamedEventTypes.has(type)
}
