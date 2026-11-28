import { isObject } from '../../../shared/is-object.ts'
import { providerFailure, type ProviderFailure } from '../../../shared/provider-failure.ts'
import type { JsonObject } from '../../../shared/types.ts'

export { providerFailure as providerError }
export type { ProviderFailure as ProviderError }

export type ReasoningView = 'expanded' | 'live' | 'collapsed' | 'hidden'
export type TurnView = 'show' | 'responses' | 'hide'

/** Resolves the stored display preference while keeping malformed values harmless. */
export function reasoningViewFromStorage(value: string | null): ReasoningView {
  return value === 'expanded' || value === 'collapsed' || value === 'hidden'
      || value === 'live'
    ? value
    : 'live'
}

/** Resolves the turn-footer preference independently from message content. */
export function turnViewFromStorage(value: string | null): TurnView {
  return value === 'hide' || value === 'responses' ? value : 'show'
}

/** Keeps reasoning open while streaming in live-only mode, and always in expanded mode. */
export function reasoningExpandedByDefault(view: ReasoningView, live: boolean): boolean {
  return view === 'expanded' || (view === 'live' && live)
}

/** Coalesces adjacent displayed reasoning parts into a single disclosure without crossing output. */
export function mergeConsecutiveReasoningContent(content: unknown): unknown {
  if (!Array.isArray(content)) return content
  const merged: unknown[] = []
  let changed = false
  for (const part of content) {
    if (!isObject(part)) {
      merged.push(part)
      continue
    }
    if (part.type === 'text' && typeof part.text === 'string' && !part.text.trim()) {
      changed = true
      continue
    }
    if (part.type !== 'thinking') {
      merged.push(part)
      continue
    }
    if (typeof part.thinking !== 'string' || !part.thinking.trim()) {
      changed = true
      continue
    }
    const previous = merged[merged.length - 1]
    if (
      isObject(previous) && previous.type === 'thinking'
      && typeof previous.thinking === 'string' && previous.thinking.trim()
    ) {
      merged[merged.length - 1] = {
        ...previous,
        thinking: `${previous.thinking.trimEnd()}\n\n${part.thinking.trimStart()}`,
      }
      changed = true
    } else {
      merged.push(part)
    }
  }
  return changed ? merged : content
}

/** Extracts all reasoning from an assistant message that has no user-facing text or image. */
export function reasoningOnlyMessageText(message: JsonObject): string | undefined {
  if (message.role !== 'assistant' || providerFailure(message) !== undefined) return undefined
  const content = message.content ?? message.output
  if (hasVisibleContent(content, false) || !Array.isArray(content)) return undefined
  const reasoning = content.flatMap((part) =>
    isObject(part) && part.type === 'thinking' && typeof part.thinking === 'string'
      && part.thinking.trim()
      ? [part.thinking]
      : []
  )
  return reasoning.length > 0 ? reasoning.join('\n\n') : undefined
}

/** Creates one display message for a run of consecutive reasoning-only assistant calls. */
export function mergeReasoningMessages(messages: readonly JsonObject[]): JsonObject | undefined {
  if (messages.length === 0) return undefined
  const reasoning: string[] = []
  for (const message of messages) {
    const text = reasoningOnlyMessageText(message)
    if (text === undefined) return undefined
    reasoning.push(text)
  }
  return {
    ...messages[0],
    content: [{ type: 'thinking', thinking: reasoning.join('\n\n') }],
  }
}

const ESC = String.fromCodePoint(0x1B)
const C1_CSI = String.fromCodePoint(0x9B)
const SGR_SEQUENCE = new RegExp(`(?:${ESC}\\[|${C1_CSI})[0-?]*[ -/]*m`, 'g')

/** Removes terminal SGR styling only from assistant reasoning rendered by the browser. */
export function reasoningTextForDisplay(role: unknown, text: string): string {
  return role === 'assistant' ? text.replace(SGR_SEQUENCE, '') : text
}

/** Accepts only protocol messages whose selected content has a visible thread representation. */
export function isVisibleConversationMessage(
  message: JsonObject,
  includeReasoning = true,
): boolean {
  const role = message.role
  const content = message.content ?? message.output
  if (role === 'custom') {
    if (message.display !== true || typeof message.customType !== 'string') return false
    // Keep custom messages' existing fallback for unsupported content, but suppress a hidden
    // thinking-only extension message instead of leaving an empty custom shell behind.
    return includeReasoning || !hasVisibleContent(content)
      || hasVisibleContent(content, false)
  }
  if (role !== 'user' && role !== 'assistant' && role !== 'system') return false
  // A failed provider response carries no content but must stay visible as an error.
  if (role === 'assistant' && providerFailure(message) !== undefined) return true
  return hasVisibleContent(content, includeReasoning)
}

/** Concatenates the text parts of a user message, for retrying its prompt. */
export function userPromptText(message: JsonObject): string | undefined {
  if (message.role !== 'user') return undefined
  const content = message.content
  if (!Array.isArray(content))
    return typeof content === 'string' && content.trim()
      ? content
      : undefined
  const text = content
    .filter((part): part is { text: string } =>
      isObject(part) && part.type === 'text' && typeof part.text === 'string'
    )
    .map((part) => part.text)
    .join('\n')
    .trim()
  return text || undefined
}

/**
 * Returns empty provider failures superseded by Pi's next automatic retry attempt.
 * Pi persists one assistant error per attempt, but only the final failure is actionable.
 */
export function supersededProviderFailures(
  messages: Iterable<JsonObject>,
): ReadonlySet<JsonObject> {
  const superseded = new Set<JsonObject>()
  let previousFailure: JsonObject | undefined
  for (const message of messages) {
    const isEmptyFailure = providerFailure(message) !== undefined
      && !hasVisibleContent(message.content ?? message.output)
    if (!isEmptyFailure) {
      previousFailure = undefined
      continue
    }
    if (previousFailure) superseded.add(previousFailure)
    previousFailure = message
  }
  return superseded
}

/** Distinguishes a user-facing assistant response from a tool/reasoning-only model call. */
export function isAssistantResponseMessage(message: JsonObject): boolean {
  return message.role === 'assistant'
    && hasVisibleContent(message.content ?? message.output, false)
}

/** Reports whether selected protocol content has a visible text, thinking, or image part. */
export function hasVisibleContent(content: unknown, includeReasoning = true): boolean {
  if (typeof content === 'string') return content.trim().length > 0
  return Array.isArray(content) && content.some((part) =>
    isObject(part) && (
      (part.type === 'text' && typeof part.text === 'string' && part.text.trim().length > 0)
      || (includeReasoning && part.type === 'thinking' && typeof part.thinking === 'string'
        && part.thinking.trim().length > 0)
      || isImageContent(part)
    )
  )
}

function isImageContent(value: unknown): boolean {
  return isObject(value) && value.type === 'image' && typeof value.data === 'string'
    && typeof value.mimeType === 'string'
    && /^image\/(?:gif|jpeg|png|webp)$/.test(value.mimeType)
}
