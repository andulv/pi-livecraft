import { isObject } from '../../../shared/is-object.ts'
import { isSessionImagePart } from '../../../shared/session-image.ts'
import type { JsonObject, SessionEnvironmentSnapshot } from '../../../shared/types.ts'
import { compactionRecord } from './compaction.ts'

export type ContextPartId =
  | 'system'
  | 'tools'
  | 'summary'
  | 'user'
  | 'responses'
  | 'reasoning'
  | 'toolCalls'
  | 'toolResults'
  | 'extension'

export interface ContextPart {
  id: ContextPartId
  label: string
  chars: number
  /** Items behind this part, when countable. */
  count?: number
  /** Image parts inside these messages; their tokens are provider-specific and not estimated. */
  images?: number
}

export interface ContextComposition {
  /** Non-empty parts in display order. */
  parts: ContextPart[]
  totalChars: number
  userMessages: number
  assistantMessages: number
  toolCalls: number
  toolResults: number
  images: number
  /** Whether the visible history starts at the latest compaction or the session start. */
  since: 'session' | 'compaction'
  /** True when the kept boundary was not among the loaded messages, so the scope is a guess. */
  approximate: boolean
  /** Message chars excluding system prompt, tool definitions, and the summary. */
  historyChars: number
}

const labels: Record<ContextPartId, string> = {
  system: 'System prompt',
  tools: 'Tool definitions',
  summary: 'Compaction summary',
  user: 'User messages',
  responses: 'Responses',
  reasoning: 'Reasoning',
  toolCalls: 'Tool calls',
  toolResults: 'Tool results',
  extension: 'Extension messages',
}

/**
 * Estimates what the model currently sees, by source. Pi sends the system prompt, tool
 * definitions, the latest compaction summary, and messages from that compaction's kept boundary;
 * older messages stay in the snapshot for display only. Sizes are characters; context edits and
 * hidden extension messages are not visible to Livecraft and are not counted.
 */
export function contextComposition(
  messages: readonly JsonObject[],
  environment?: Pick<SessionEnvironmentSnapshot, 'systemPrompt' | 'tools'> | null,
): ContextComposition {
  const scope = modelVisibleMessages(messages)
  const chars: Record<ContextPartId, number> = {
    system: environment?.systemPrompt?.totalChars ?? 0,
    tools: (environment?.tools ?? []).reduce(
      (total, tool) => total + (tool.active ? tool.estimatedContextChars ?? 0 : 0),
      0,
    ),
    summary: scope.summary?.length ?? 0,
    user: 0,
    responses: 0,
    reasoning: 0,
    toolCalls: 0,
    toolResults: 0,
    extension: 0,
  }
  const counts = { user: 0, assistant: 0, toolCalls: 0, toolResults: 0, extension: 0, images: 0 }
  // Pi allows images only in user messages, tool results, and extension messages.
  const images: Partial<Record<ContextPartId, number>> = {}
  for (const message of scope.messages) {
    const target: ContextPartId | undefined = message.role === 'user'
      ? 'user'
      : message.role === 'toolResult'
      ? 'toolResults'
      : message.role === 'custom'
      ? 'extension'
      : undefined
    if (message.role === 'user') counts.user += 1
    else if (message.role === 'assistant') counts.assistant += 1
    else if (message.role === 'toolResult') counts.toolResults += 1
    else if (message.role === 'custom') counts.extension += 1
    const content = message.content ?? message.output
    if (typeof content === 'string') {
      if (target) chars[target] += content.length
      continue
    }
    if (!Array.isArray(content)) continue
    for (const part of content) {
      if (isSessionImagePart(part) || (isObject(part) && part.type === 'image')) {
        counts.images += 1
        if (target) images[target] = (images[target] ?? 0) + 1
        continue
      }
      if (!isObject(part)) continue
      if (part.type === 'thinking' && typeof part.thinking === 'string') {
        chars.reasoning += part.thinking.length
      } else if (part.type === 'toolCall') {
        counts.toolCalls += 1
        chars.toolCalls += (typeof part.name === 'string' ? part.name.length : 0)
          + JSON.stringify(part.arguments ?? {}).length
      } else if (part.type === 'text' && typeof part.text === 'string') {
        chars[target ?? 'responses'] += part.text.length
      }
    }
  }
  const countOf: Partial<Record<ContextPartId, number>> = {
    user: counts.user,
    responses: counts.assistant,
    toolCalls: counts.toolCalls,
    toolResults: counts.toolResults,
    extension: counts.extension,
  }
  const parts = (Object.keys(labels) as ContextPartId[])
    .filter((id) => chars[id] > 0 || images[id])
    .map((id) => ({
      id,
      label: labels[id],
      chars: chars[id],
      ...(countOf[id] ? { count: countOf[id] } : {}),
      ...(images[id] ? { images: images[id] } : {}),
    }))
  return {
    parts,
    totalChars: parts.reduce((total, part) => total + part.chars, 0),
    userMessages: counts.user,
    assistantMessages: counts.assistant,
    toolCalls: counts.toolCalls,
    toolResults: counts.toolResults,
    images: counts.images,
    since: scope.summary === undefined ? 'session' : 'compaction',
    approximate: scope.approximate,
    historyChars: chars.user + chars.responses + chars.reasoning + chars.toolCalls
      + chars.toolResults + chars.extension,
  }
}

/** Messages after the latest compaction's kept boundary, plus that compaction's summary. */
export function modelVisibleMessages(
  messages: readonly JsonObject[],
): { messages: JsonObject[]; summary?: string; approximate: boolean } {
  let compactionIndex = -1
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    if (messages[index]!.customType === 'compaction' && compactionRecord(messages[index]!)) {
      compactionIndex = index
      break
    }
  }
  const conversational = (message: JsonObject): boolean =>
    message.customType !== 'compaction' && message.customType !== 'compaction-failed'
  if (compactionIndex < 0)
    return { messages: messages.filter(conversational), approximate: false }
  const record = compactionRecord(messages[compactionIndex]!)!
  const keptIndex = record.firstKeptEntryId
    ? messages.findIndex((message) => message.entryId === record.firstKeptEntryId)
    : -1
  const start = keptIndex >= 0 && keptIndex < compactionIndex ? keptIndex : compactionIndex + 1
  return {
    messages: messages.slice(start).filter(conversational),
    summary: record.summary,
    // A kept boundary that is not a loaded message (or a retain-none compaction) leaves only the
    // messages after the compaction entry, which may miss a few kept ones.
    approximate: keptIndex < 0 && record.firstKeptEntryId !== record.entryId,
  }
}
