import type { JsonObject } from '../shared/types.ts'
import { isObject } from '../shared/is-object.ts'
import { performanceRecorder } from './features/diagnostics/performance.ts'
import {
  extendSessionHistory,
  sessionHistoryFromEntries,
  type SessionHistory,
} from './session-snapshot.ts'

/**
 * Bounded per-session store of the visible conversation plus the Pi entry cursor that extends it.
 * Pi's entry ids are durable for the life of a session file, so a history survives Pi restarts;
 * it is dropped with the metadata cache on session exit, reassignment, and manager reconnect.
 * A rebuilt conversation is the largest object the backend holds, so retention is bounded both by
 * session count and by the approximate conversation size it carries.
 */
export class SessionHistoryCache {
  readonly #maxSessions: number
  readonly #maxBytes: number
  readonly #histories = new Map<string, SessionHistory>()

  constructor(options: { maxSessions?: number; maxBytes?: number } = {}) {
    this.#maxSessions = options.maxSessions ?? 8
    this.#maxBytes = options.maxBytes ?? 96 * 1024 * 1024
  }

  /** Returns the history for a session and marks it most recently used. */
  get(sessionId: string): SessionHistory | undefined {
    const history = this.#histories.get(sessionId)
    if (!history) return undefined
    this.#histories.delete(sessionId)
    this.#histories.set(sessionId, history)
    return history
  }

  set(sessionId: string, history: SessionHistory): void {
    this.#histories.delete(sessionId)
    this.#histories.set(sessionId, history)
    this.#evict()
  }

  dropSession(sessionId: string): void {
    this.#histories.delete(sessionId)
  }

  clear(): void {
    this.#histories.clear()
  }

  /** Drops the least recently read sessions until both bounds hold again. */
  #evict(): void {
    const evictOne = (): boolean => {
      const oldest = this.#histories.keys().next()
      if (oldest.done !== false) return false
      this.#histories.delete(oldest.value)
      return true
    }
    while (this.#histories.size > this.#maxSessions && evictOne()) continue
    let retained = 0
    for (const history of this.#histories.values()) retained += history.bytes
    while (retained > this.#maxBytes && this.#histories.size > 1) {
      const oldest = this.#histories.keys().next()
      if (oldest.done !== false) break
      const history = this.#histories.get(oldest.value)!
      this.#histories.delete(oldest.value)
      retained -= history.bytes
    }
  }
}

/**
 * Reads the visible conversation for a session. A cached session is read with Pi's durable
 * `since` cursor, so a warm snapshot asks only for entries appended since the last one; a cold
 * session, an entry id Pi no longer knows, and a chain that no longer continues from the cursor
 * (fork, tree move, compaction) all take one full entry read instead.
 */
export async function loadSessionHistory(
  sessionId: string,
  command: (sessionId: string, request: JsonObject) => Promise<JsonObject>,
  cache: SessionHistoryCache,
  forkEntryIds: ReadonlySet<string> = new Set(),
): Promise<SessionHistory> {
  const cached = cache.get(sessionId)
  if (cached?.cursor) {
    const tail = await readTail(command, sessionId, cached.cursor)
    if (tail) performanceRecorder.count('history-tail-entries', tail.entries.length)
    const extended = tail
      ? extendSessionHistory(cached, tail.entries, tail.leafId, forkEntryIds)
      : null
    if (extended) {
      performanceRecorder.count('history-incremental')
      cache.set(sessionId, extended)
      return extended
    }
    performanceRecorder.count(tail ? 'history-chain-reset' : 'history-cursor-rejected')
  } else {
    performanceRecorder.count('history-cold')
  }
  const full = await command(sessionId, { type: 'get_entries' })
  const entries = entriesOf(full)
  performanceRecorder.count('history-full-entries', entries.length)
  const history = sessionHistoryFromEntries(entries, leafIdOf(full), forkEntryIds)
  if (history.cursor) cache.set(sessionId, history)
  return history
}

/** A rejected `since` read only means the cursor is stale, so the caller falls back to a full read. */
async function readTail(
  command: (sessionId: string, request: JsonObject) => Promise<JsonObject>,
  sessionId: string,
  cursor: string,
): Promise<{ entries: JsonObject[]; leafId: unknown } | undefined> {
  try {
    const response = await command(sessionId, { type: 'get_entries', since: cursor })
    return { entries: entriesOf(response), leafId: leafIdOf(response) }
  } catch {
    return undefined
  }
}

function entriesOf(response: JsonObject): JsonObject[] {
  if (!isObject(response.data) || !Array.isArray(response.data.entries)) return []
  return response.data.entries.filter(isObject)
}

function leafIdOf(response: JsonObject): unknown {
  return isObject(response.data) ? response.data.leafId : undefined
}
