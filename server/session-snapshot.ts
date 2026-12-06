import {
  assistantMessageAfterEvent,
  assistantMessageInEvent,
} from '../shared/assistant-message-stream.ts'
import type {
  BasaltSamplingPresetId,
  ConversationMessage,
  JsonObject,
  ResponseControlsState,
} from '../shared/types.ts'
import { basaltSamplingProtocol, parseBasaltSampling } from '../shared/basalt-sampling.ts'
import { isObject } from '../shared/is-object.ts'
import {
  type CompactionRun,
  compactionRunCustomType,
  parseCompactionRun,
} from '../shared/compaction-run.ts'
import {
  parseResponseControlsState,
  responseControlsProtocol,
} from '../shared/response-controls.ts'

export interface SequencedPiEvent {
  data: JsonObject
  sequence: number
  /** Server receipt time, present for compaction lifecycle replay. */
  observedAt?: number
}

/** Keeps current-turn events plus the last completed compaction needed to rebuild transient state. */
export class LiveSessionEvents {
  readonly #events = new Map<string, SequencedPiEvent>()
  #assistantMessage: JsonObject | null = null
  #compactionActive = false

  receive(data: JsonObject, sequence: number): void {
    const type = data.type
    const observedAt = Date.now()
    if (type === 'agent_settled') {
      // A manual compaction aborts the running turn first, and that turn's `agent_settled` can
      // arrive after `compaction_start`; keep an in-progress compaction so replay keeps its start.
      const compaction = this.#compactionActive || this.#events.has('compaction:end')
        ? [...this.#events].filter(([key]) => key.startsWith('compaction:'))
        : []
      this.#events.clear()
      for (const [key, value] of compaction) this.#events.set(key, value)
      this.#assistantMessage = null
      return
    }
    if (type === 'compaction_start') {
      this.#deletePrefix('compaction:')
      this.#compactionActive = true
      this.#events.set('compaction:start', { data, sequence, observedAt })
    }
    if (
      (type === 'summarization_retry_scheduled'
        || type === 'summarization_retry_attempt_start'
        || type === 'summarization_retry_finished')
      && (data.source === 'compaction' || this.#compactionActive)
    ) this.#events.set('compaction:retry', { data, sequence, observedAt })
    if (type === 'compaction_end') {
      this.#compactionActive = false
      this.#events.set('compaction:end', { data, sequence, observedAt })
    }
    if (type === 'agent_start') this.#events.set('agent', { data, sequence })
    if (type === 'queue_update') this.#events.set('queue', { data, sequence })
    if (type === 'message_start') {
      this.#deletePrefix('message:')
      this.#assistantMessage = assistantMessageInEvent(data)
      this.#events.set('message:start', { data, sequence })
    }
    if (type === 'message_update') {
      const message = assistantMessageAfterEvent(this.#assistantMessage, data)
      if (message) this.#assistantMessage = message
      // RPC deltas omit cumulative messages; retain one assembled message for snapshot replay.
      const storedData = message ? { ...data, message } : data
      this.#events.set('message:update', { data: storedData, sequence })
      const update = isObject(data.assistantMessageEvent) ? data.assistantMessageEvent : undefined
      if (
        (update?.type === 'toolcall_start' || update?.type === 'toolcall_delta' || update
              ?.type === 'toolcall_end')
        && Number.isSafeInteger(update.contentIndex)
      )
        this.#events.set(`message:tool:${String(update.contentIndex)}`, {
          data: storedData,
          sequence,
        })
    }
    if (type === 'message_end') {
      this.#deletePrefix('message:')
      this.#assistantMessage = null
    }
    if (
      (type === 'tool_execution_start' || type === 'tool_execution_update')
      && typeof data.toolCallId === 'string'
    ) {
      this.#events.set(
        `tool:${data.toolCallId}:${type === 'tool_execution_start' ? 'start' : 'update'}`,
        { data, sequence },
      )
    }
    if (type === 'tool_execution_end' && typeof data.toolCallId === 'string')
      this.#deletePrefix(`tool:${data.toolCallId}:`)
    if (type === 'auto_retry_start') this.#events.set('retry', { data, sequence })
    if (type === 'auto_retry_end') this.#events.delete('retry')
  }

  snapshot(): SequencedPiEvent[] {
    return [...new Map([...this.#events.values()].map((event) => [event.sequence, event])).values()]
      .sort((left, right) => left.sequence - right.sequence)
  }

  #deletePrefix(prefix: string): void {
    for (const key of this.#events.keys()) if (key.startsWith(prefix)) this.#events.delete(key)
  }
}

/**
 * Incremental conversation state for one session: the visible history plus what the next
 * `get_entries since` read needs to extend it without re-reading the whole session file.
 * Pi records reasoning-effort switches and response-control overrides as separate entries, so
 * the level and the controls in effect at the cursor are carried alongside the messages.
 */
export interface SessionHistory {
  /** Pi entry id naming the end of the chain `messages` covers; the durable `since` cursor. */
  cursor: string
  messages: ConversationMessage[]
  thinkingLevel: string
  controls: ResponseControlsState
  /** The Basalt sampling preset in effect at the cursor; absent means the model's defaults. */
  basaltSampling?: BasaltSamplingPresetId
  /** Approximate characters the messages carry, used only to bound retained memory. */
  bytes: number
}

/** Rebuilds the active conversation without dropping messages hidden from Pi by compaction. */
export function activeSessionMessages(
  entries: JsonObject[],
  leafId: unknown,
  forkEntryIds: ReadonlySet<string> = new Set(),
): ConversationMessage[] {
  return messagesFromChain(activeChainEntries(entries, leafId), forkEntryIds, '').messages
}

/** Builds the history a session starts its incremental reads from, after a full entry read. */
export function sessionHistoryFromEntries(
  entries: JsonObject[],
  leafId: unknown,
  forkEntryIds: ReadonlySet<string> = new Set(),
): SessionHistory {
  const derived = messagesFromChain(activeChainEntries(entries, leafId), forkEntryIds, '')
  return {
    cursor: typeof leafId === 'string' ? leafId : '',
    messages: derived.messages,
    thinkingLevel: derived.thinkingLevel,
    controls: derived.controls ?? {},
    ...historySampling(derived.sampling?.preset),
    bytes: derived.bytes,
  }
}

/**
 * Extends a history with the entries Pi returned for `since: history.cursor`. Returns null when
 * the active chain no longer continues from that cursor, which is how a fork, a tree move, or a
 * compaction that rewires the branch is detected and answered with a fresh full read.
 */
export function extendSessionHistory(
  history: SessionHistory,
  tailEntries: JsonObject[],
  leafId: unknown,
  forkEntryIds: ReadonlySet<string> = new Set(),
): SessionHistory | null {
  if (typeof leafId !== 'string' || !history.cursor) return null
  const entriesById = new Map(
    tailEntries.flatMap((entry) =>
      typeof entry.id === 'string' ? [[entry.id, entry] as const] : []
    ),
  )
  const appended: JsonObject[] = []
  const visited = new Set<string>()
  let id: string | null = leafId
  let anchored = false
  while (id !== null && !visited.has(id)) {
    visited.add(id)
    const entry = entriesById.get(id)
    if (!entry) {
      anchored = id === history.cursor
      break
    }
    appended.push(entry)
    id = typeof entry.parentId === 'string' ? entry.parentId : null
  }
  if (!anchored) return null
  const derived = messagesFromChain(appended.reverse(), forkEntryIds, history.thinkingLevel)
  const previous = derived.detachedRuns.length
    ? attachCompactionRuns(history.messages, derived.detachedRuns)
    : history.messages
  return {
    cursor: leafId,
    messages: appended.length ? [...previous, ...derived.messages] : history.messages,
    thinkingLevel: derived.thinkingLevel,
    controls: derived.controls ?? history.controls,
    ...historySampling(derived.sampling ? derived.sampling.preset : history.basaltSampling),
    bytes: history.bytes + derived.bytes,
  }
}

function historySampling(
  preset: BasaltSamplingPresetId | undefined,
): Pick<SessionHistory, 'basaltSampling'> {
  return preset ? { basaltSampling: preset } : {}
}

function withPreset(
  preset: BasaltSamplingPresetId | undefined,
): { preset?: BasaltSamplingPresetId } {
  return preset ? { preset } : {}
}

/** Walks the entry tree from the leaf to its root, oldest entry first. */
function activeChainEntries(entries: JsonObject[], leafId: unknown): JsonObject[] {
  if (typeof leafId !== 'string') return []
  const entriesById = new Map(
    entries.flatMap((entry) => typeof entry.id === 'string' ? [[entry.id, entry] as const] : []),
  )
  const activeEntries: JsonObject[] = []
  const visited = new Set<string>()
  let id: string | null = leafId
  while (id && !visited.has(id)) {
    visited.add(id)
    const entry = entriesById.get(id)
    if (!entry) break
    activeEntries.push(entry)
    id = typeof entry.parentId === 'string' ? entry.parentId : null
  }
  return activeEntries.reverse()
}

/**
 * Derives the visible messages of one active chain, oldest entry first, starting from the
 * thinking level the caller carries in. `controls` stays undefined until the chain records a
 * response-controls entry, so an extension can tell "no entry" from "entry cleared the state".
 */
function messagesFromChain(
  chain: JsonObject[],
  forkEntryIds: ReadonlySet<string>,
  thinkingLevelIn: string,
): {
  messages: ConversationMessage[]
  thinkingLevel: string
  controls?: ResponseControlsState
  /** Present once the chain records a sampling entry; its preset is absent when it cleared one. */
  sampling?: { preset?: BasaltSamplingPresetId }
  bytes: number
  /** Successful runs whose compaction entry was derived by an earlier read. */
  detachedRuns: CompactionRun[]
} {
  let thinkingLevel = thinkingLevelIn
  let controls: ResponseControlsState | undefined
  let sampling: { preset?: BasaltSamplingPresetId } | undefined
  let bytes = 0
  const compactions = new Map<string, ConversationMessage>()
  const detachedRuns: CompactionRun[] = []
  const messages = visibleSessionMessages(
    chain.flatMap((entry) => {
      // Pi records reasoning-effort switches as separate entries; assistant messages
      // themselves do not carry the level they ran with.
      if (entry.type === 'thinking_level_change') {
        if (typeof entry.thinkingLevel === 'string') thinkingLevel = entry.thinkingLevel
        return []
      }
      if (entry.type === 'custom' && entry.customType === responseControlsProtocol) {
        controls = parseResponseControlsState(entry.data)
        return []
      }
      if (entry.type === 'custom' && entry.customType === basaltSamplingProtocol) {
        sampling = withPreset(parseBasaltSampling(entry.data))
        return []
      }
      if (entry.type === 'custom' && entry.customType === compactionRunCustomType) {
        const run = parseCompactionRun(entry.data)
        if (!run) return []
        if (run.outcome !== 'succeeded') {
          // A failed or cancelled attempt leaves no compaction entry; the run is its only trace.
          return [{
            ...(typeof entry.id === 'string' ? { entryId: entry.id } : {}),
            role: 'custom',
            customType: 'compaction-failed',
            content: '',
            display: true,
            compaction: { run } as unknown as JsonObject,
            timestamp: run.endedAt,
          }]
        }
        const target = run.compactionEntryId ? compactions.get(run.compactionEntryId) : undefined
        if (target) target.compaction = { ...asObject(target.compaction), run } as JsonObject
        else detachedRuns.push(run)
        return []
      }
      return messageFromEntry(entry, forkEntryIds).map((message) => {
        bytes += estimateMessageBytes(message)
        const stamped: ConversationMessage = {
          ...(typeof entry.id === 'string' ? { entryId: entry.id } : {}),
          ...message,
        }
        if (entry.type === 'compaction' && typeof entry.id === 'string')
          compactions.set(entry.id, stamped)
        return message.role === 'assistant' && thinkingLevel !== ''
            && message.thinkingLevel === undefined
          ? { ...stamped, thinkingLevel }
          : stamped
      })
    }),
  )
  return { messages, thinkingLevel, controls, sampling, bytes, detachedRuns }
}

/** Attaches runs to compaction messages an earlier incremental read already derived. */
function attachCompactionRuns(
  messages: ConversationMessage[],
  runs: CompactionRun[],
): ConversationMessage[] {
  const byEntryId = new Map(runs.map((run) => [run.compactionEntryId, run]))
  return messages.map((message) => {
    const run = typeof message.entryId === 'string' ? byEntryId.get(message.entryId) : undefined
    return run && message.customType === 'compaction'
      ? { ...message, compaction: { ...asObject(message.compaction), run } as JsonObject }
      : message
  })
}

function asObject(value: unknown): JsonObject {
  return isObject(value) ? value : {}
}

/**
 * Cheap proxy for the payload a message carries, counted without serializing it. It only has to
 * be stable enough to bound how many rebuilt conversations the backend retains.
 */
function estimateMessageBytes(message: JsonObject): number {
  let bytes = 0
  for (const value of Object.values(message)) bytes += estimateValueBytes(value)
  return bytes
}

function estimateValueBytes(value: unknown): number {
  if (typeof value === 'string') return value.length
  if (Array.isArray(value)) {
    return value.reduce<number>((total, item) => total + estimateValueBytes(item), 0)
  }
  if (isObject(value)) {
    return Object.values(value).reduce<number>((total, item) => total + estimateValueBytes(item), 0)
  }
  return 8
}

/** Keeps messages useful to the interface without exposing hidden custom messages. */
export function visibleSessionMessages(messages: JsonObject[]): JsonObject[] {
  return messages.filter((message) =>
    message.role === 'user'
    || message.role === 'assistant'
    || message.role === 'toolResult'
    || (message.role === 'custom' && message.display === true
      && typeof message.customType === 'string')
  )
}

/** Names the current visible history so a client can request only later messages. */
export function snapshotCursor(messages: ConversationMessage[]): string {
  const last = messages.at(-1)
  return `${messages.length}:${typeof last?.entryId === 'string' ? last.entryId : ''}`
}

/** Splits a fresh snapshot for a client holding `since` (`<count>:<last entryId>`).
 *  The cursor is valid only when the exact prefix is still the current active chain:
 *  compaction, a branch change, or an unknown cursor falls back to a full snapshot. */
export function sliceSnapshotDelta(
  messages: ConversationMessage[],
  since: string,
): { mode: 'delta'; appended: ConversationMessage[]; cursor: string } | {
  mode: 'full'
  cursor: string
} {
  const cursor = snapshotCursor(messages)
  const separator = since.indexOf(':')
  if (separator < 0) return { mode: 'full', cursor }
  const count = Number(since.slice(0, separator))
  const entryId = since.slice(separator + 1)
  if (!Number.isInteger(count) || count < 0 || count > messages.length || !entryId)
    return { mode: 'full', cursor }
  const anchor = messages[count - 1]
  if (!anchor || anchor.entryId !== entryId) return { mode: 'full', cursor }
  return { mode: 'delta', appended: messages.slice(count), cursor }
}

function messageFromEntry(
  entry: JsonObject,
  forkEntryIds: ReadonlySet<string>,
): ConversationMessage[] {
  if (entry.type === 'message' && isObject(entry.message)) {
    const forkEntryId = entry.message.role === 'user' && typeof entry.id === 'string'
        && forkEntryIds.has(entry.id)
      ? entry.id
      : undefined
    return [forkEntryId ? { ...entry.message, forkEntryId } : entry.message]
  }
  if (entry.type === 'compaction' && typeof entry.summary === 'string') {
    const compaction: JsonObject = {}
    if (typeof entry.firstKeptEntryId === 'string')
      compaction.firstKeptEntryId = entry.firstKeptEntryId
    if (typeof entry.tokensBefore === 'number' && Number.isFinite(entry.tokensBefore))
      compaction.tokensBefore = entry.tokensBefore
    if (isObject(entry.usage)) compaction.usage = entry.usage
    if (entry.details !== undefined) compaction.details = entry.details
    if (entry.fromHook === true) compaction.fromHook = true
    if (typeof entry.parentId === 'string') compaction.parentId = entry.parentId
    // The full prompt and tool state Pi carries across this boundary.
    if (isObject(entry.systemMessage)) compaction.systemMessage = entry.systemMessage
    const timestamp = typeof entry.timestamp === 'number'
      ? entry.timestamp
      : typeof entry.timestamp === 'string'
      ? Date.parse(entry.timestamp)
      : undefined
    return [{
      role: 'custom',
      customType: 'compaction',
      content: entry.summary,
      display: true,
      ...(Object.keys(compaction).length > 0 ? { compaction } : {}),
      ...(timestamp !== undefined && Number.isFinite(timestamp) ? { timestamp } : {}),
    }]
  }
  if (entry.type !== 'custom_message' || typeof entry.customType !== 'string') return []
  return [{
    role: 'custom',
    customType: entry.customType,
    content: entry.content,
    display: entry.display,
    details: entry.details,
  }]
}
