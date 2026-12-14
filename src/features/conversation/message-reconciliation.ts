import { isObject } from '../../../shared/is-object.ts'
import type { JsonObject } from '../../../shared/types.ts'
import { toolCallsInMessage, type ToolCall } from './tool-protocol.ts'

export type AssistantTurnPart = { kind: 'message'; message: JsonObject } | {
  kind: 'tool'
  call: ToolCall
}

export interface LiveMessage {
  id: string
  message: JsonObject
}

export type ConversationMessageEntry =
  | { key: string; message: JsonObject; source: 'history'; historyIndex: number }
  | { key: string; message: JsonObject; source: 'live' }

/** Matches assistant messages by role, timestamp when available, and serialized content. */
export function sameAssistantMessage(left: JsonObject, right: JsonObject): boolean {
  if (left.role !== 'assistant' || right.role !== 'assistant') return false
  if (
    typeof left.timestamp === 'number' && typeof right.timestamp === 'number'
    && left.timestamp !== right.timestamp
  ) return false
  const leftContent = assistantContentKey(left)
  const rightContent = assistantContentKey(right)
  return leftContent !== null && rightContent !== null && leftContent === rightContent
}

/** Extracts the concatenated text from a user message's content, or null when no text is present. */
function extractUserText(message: JsonObject): string | null {
  if (message.role !== 'user') return null
  const content = message.content
  if (typeof content === 'string') return content
  if (Array.isArray(content)) {
    const text = content
      .filter((part): part is { type: string; text: string } =>
        isObject(part) && part.type === 'text' && typeof part.text === 'string'
      )
      .map((part) => part.text)
      .join('')
    return text || null
  }
  return null
}

/**
 * Retains one key per message object. Reconciliation runs for every streamed frame, so without
 * this the whole history reserializes on each one. Protocol messages are replaced rather than
 * mutated, so object identity tracks their content.
 */
const keysByMessage = new WeakMap<JsonObject, { key: string | null }>()

/** Returns a stable comparison key without reserializing the same message for every candidate. */
function messageMatchKey(message: JsonObject): string | null {
  const cached = keysByMessage.get(message)
  if (cached) return cached.key
  const key = computeMessageMatchKey(message)
  keysByMessage.set(message, { key })
  return key
}

function computeMessageMatchKey(message: JsonObject): string | null {
  const userText = extractUserText(message)
  if (userText !== null) return `user\u0000${userText}`
  const assistantContent = assistantContentKey(message)
  return assistantContent === null ? null : `assistant\u0000${assistantContent}`
}

function assistantContentKey(message: JsonObject): string | null {
  if (message.role !== 'assistant') return null
  const content = message.content ?? message.output
  if (content === undefined) return null
  return JSON.stringify(content) ?? null
}

/** Checks the non-content part of a match after both messages share an index key. */
function sameIndexedMessage(left: JsonObject, right: JsonObject): boolean {
  if (left.role === 'user' && right.role === 'user') return extractUserText(left) !== null
  if (left.role !== 'assistant' || right.role !== 'assistant') return false
  return !(
    typeof left.timestamp === 'number' && typeof right.timestamp === 'number'
    && left.timestamp !== right.timestamp
  )
}

/** Matches messages so optimistic users reconcile with history and assistants retain their identity. */
export function sameMessage(left: JsonObject, right: JsonObject): boolean {
  const leftKey = messageMatchKey(left)
  return leftKey !== null && leftKey === messageMatchKey(right)
    && sameIndexedMessage(left, right)
}

/**
 * Build once per snapshot, not per token. Match against the entire history (an optimistic
 * message can already be offscreen) but only allocate rows for the mounted window.
 */
export function indexConversationHistory(history: JsonObject[]) {
  const byKey = new Map<string, number[]>()
  history.forEach((message, index) => {
    const key = messageMatchKey(message)
    if (key === null) return
    const bucket = byKey.get(key)
    if (bucket) bucket.push(index)
    else byKey.set(key, [index])
  })

  return (
    liveMessages: LiveMessage[],
    start = 0,
    end = history.length,
  ): ConversationMessageEntry[] => {
    const matched = new Map<number, string>()
    const unmatched: ConversationMessageEntry[] = []
    for (const { id, message } of liveMessages) {
      const key = messageMatchKey(message)
      const index = key === null ? undefined : byKey.get(key)?.find((candidate) => {
        const stored = history[candidate]
        return stored && !matched.has(candidate) && sameIndexedMessage(stored, message)
      })
      if (index === undefined) unmatched.push({ key: id, message, source: 'live' })
      else matched.set(index, id)
    }

    const entries: ConversationMessageEntry[] = []
    for (let historyIndex = start; historyIndex < end; historyIndex++) {
      const message = history[historyIndex]
      if (!message) continue
      entries.push({
        key: matched.get(historyIndex)
          ?? `history-${String(message.timestamp ?? '')}-${historyIndex}`,
        message,
        source: 'history',
        historyIndex,
      })
    }
    return end === history.length ? entries.concat(unmatched) : entries
  }
}

/** Returns assistant content before the tool calls belonging to that message. */
export function assistantTurnParts(message: JsonObject): AssistantTurnPart[] {
  return [
    { kind: 'message', message },
    ...toolCallsInMessage(message).map((call) => ({ kind: 'tool' as const, call })),
  ]
}
