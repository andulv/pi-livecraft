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
  /** Tokens: measured from response usage where possible, otherwise chars/4. */
  tokens: number
  /** Share of `tokens` that came from the chars/4 estimate rather than measured usage. */
  estimatedShare: number
  /** Items behind this part, when countable. */
  count?: number
  /** Image parts inside these messages. */
  images?: number
}

export interface ContextComposition {
  /** Non-empty parts in display order. */
  parts: ContextPart[]
  totalTokens: number
  /** Share of `totalTokens` taken from measured response usage. */
  measuredShare: number
  userMessages: number
  assistantMessages: number
  toolCalls: number
  toolResults: number
  images: number
  /** Whether the visible history starts at the latest compaction or the session start. */
  since: 'session' | 'compaction'
  /** True when the kept boundary was not among the loaded messages, so the scope is a guess. */
  approximate: boolean
  /** Message tokens excluding system prompt, tool definitions, and the summary. */
  historyTokens: number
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
const partIds = Object.keys(labels) as ContextPartId[]
const historyIds: ContextPartId[] = [
  'user',
  'responses',
  'reasoning',
  'toolCalls',
  'toolResults',
  'extension',
]
/**
 * Allocation weight of one image inside a measured gap, in characters (about 1,000 tokens).
 * Image tokens are provider-specific; this only keeps them from being charged to nearby text.
 */
const imageWeightChars = 4_000

type Amounts = Partial<Record<ContextPartId, number>>

interface Segment {
  chars: Amounts
  images: Amounts
}

/**
 * Breaks down what the model currently sees by source. Pi sends the system prompt, tool
 * definitions, the latest compaction summary, and messages from that compaction's kept boundary.
 *
 * Totals come from response usage: a response's input tokens measure everything before it, the
 * growth between two responses measures the previous response plus what arrived in between, and
 * the last response adds its output. Within each measured span, tokens are split by characters.
 * Content after the last response, or before any usable response, is estimated at chars/4 — the
 * same rule Pi uses, so the total matches Pi's reported context size.
 */
export function contextComposition(
  messages: readonly JsonObject[],
  environment?: Pick<SessionEnvironmentSnapshot, 'systemPrompt' | 'tools'> | null,
): ContextComposition {
  const scope = modelVisibleMessages(messages)
  const fixed: Segment = {
    chars: {
      system: environment?.systemPrompt?.totalChars ?? 0,
      tools: (environment?.tools ?? []).reduce(
        (total, tool) => total + (tool.active ? tool.estimatedContextChars ?? 0 : 0),
        0,
      ),
      summary: scope.summary?.length ?? 0,
    },
    images: {},
  }
  const totals: Segment = { chars: { ...fixed.chars }, images: {} }
  const counts = { user: 0, assistant: 0, toolCalls: 0, toolResults: 0, extension: 0, images: 0 }
  const measured: Amounts = {}
  const estimated: Amounts = {}

  /** Everything seen since the last baseline, for a full re-measurement after a model change. */
  let sinceBaseline: Segment = cloneSegment(fixed)
  let pending: Segment = cloneSegment(fixed)
  let anchor: { input: number; output: number; model: string; response: Segment } | undefined

  scope.messages.forEach((message, index) => {
    const segment = messageSegment(message)
    addSegment(totals, segment)
    countMessage(message, segment, counts)
    const usage = index >= scope.keptCount ? responseUsage(message) : undefined
    if (!usage) {
      addSegment(pending, segment)
      addSegment(sinceBaseline, segment)
      return
    }
    if (!anchor || anchor.model !== usage.model) {
      // First usable response, or a different tokenizer: its input measures everything before it.
      if (anchor) {
        for (const id of partIds) {
          delete measured[id]
          delete estimated[id]
        }
      }
      allocate(measured, usage.input, sinceBaseline)
    } else {
      const growth = usage.input - anchor.input
      if (growth < 0) {
        // Context shrank (edited out); this span cannot be measured.
        addEstimate(estimated, anchor.response)
        addEstimate(estimated, pending)
      } else if (growth >= anchor.output) {
        allocate(measured, anchor.output, anchor.response)
        allocate(measured, growth - anchor.output, pending, anchor.response)
      } else {
        // Less growth than the response produced: the provider dropped earlier reasoning.
        const resent = { ...anchor.response, chars: { ...anchor.response.chars, reasoning: 0 } }
        allocate(measured, growth, mergeSegments(resent, pending))
      }
    }
    anchor = { input: usage.input, output: usage.output, model: usage.model, response: segment }
    pending = emptySegment()
    sinceBaseline = mergeSegments(sinceBaseline, segment)
  })

  if (anchor) {
    allocate(measured, anchor.output, anchor.response)
    addEstimate(estimated, pending)
  } else {
    addEstimate(estimated, pending)
  }

  const countOf: Amounts = {
    user: counts.user,
    responses: counts.assistant,
    toolCalls: counts.toolCalls,
    toolResults: counts.toolResults,
    extension: counts.extension,
  }
  const parts = partIds
    .map((id): ContextPart => {
      const tokens = Math.round((measured[id] ?? 0) + (estimated[id] ?? 0))
      return {
        id,
        label: labels[id],
        chars: totals.chars[id] ?? 0,
        tokens,
        estimatedShare: tokens > 0 ? (estimated[id] ?? 0) / tokens : 1,
        ...(countOf[id] ? { count: countOf[id] } : {}),
        ...(totals.images[id] ? { images: totals.images[id] } : {}),
      }
    })
    .filter((part) => part.tokens > 0 || part.images)
  const totalTokens = parts.reduce((total, part) => total + part.tokens, 0)
  const estimatedTokens = partIds.reduce((total, id) => total + (estimated[id] ?? 0), 0)
  return {
    parts,
    totalTokens,
    measuredShare: totalTokens > 0 ? Math.max(0, 1 - estimatedTokens / totalTokens) : 0,
    userMessages: counts.user,
    assistantMessages: counts.assistant,
    toolCalls: counts.toolCalls,
    toolResults: counts.toolResults,
    images: counts.images,
    since: scope.summary === undefined ? 'session' : 'compaction',
    approximate: scope.approximate,
    historyTokens: parts
      .filter((part) => historyIds.includes(part.id))
      .reduce((total, part) => total + part.tokens, 0),
  }
}

/**
 * Messages after the latest compaction's kept boundary, plus that compaction's summary.
 * `keptCount` leading messages predate the compaction; their usage describes the old context.
 */
export function modelVisibleMessages(
  messages: readonly JsonObject[],
): { messages: JsonObject[]; summary?: string; approximate: boolean; keptCount: number } {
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
    return { messages: messages.filter(conversational), approximate: false, keptCount: 0 }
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
    keptCount: messages
      .slice(start, Math.max(start, compactionIndex))
      .filter(conversational)
      .length,
  }
}

function messageSegment(message: JsonObject): Segment {
  const target: ContextPartId | undefined = message.role === 'user'
    ? 'user'
    : message.role === 'toolResult'
    ? 'toolResults'
    : message.role === 'custom'
    ? 'extension'
    : undefined
  const segment = emptySegment()
  const content = message.content ?? message.output
  if (typeof content === 'string') {
    if (target) add(segment.chars, target, content.length)
    return segment
  }
  if (!Array.isArray(content)) return segment
  for (const part of content) {
    if (isSessionImagePart(part) || (isObject(part) && part.type === 'image')) {
      if (target) add(segment.images, target, 1)
      continue
    }
    if (!isObject(part)) continue
    if (part.type === 'thinking' && typeof part.thinking === 'string') {
      add(segment.chars, 'reasoning', part.thinking.length)
    } else if (part.type === 'toolCall') {
      add(
        segment.chars,
        'toolCalls',
        (typeof part.name === 'string' ? part.name.length : 0)
          + JSON.stringify(part.arguments ?? {}).length,
      )
    } else if (part.type === 'text' && typeof part.text === 'string') {
      add(segment.chars, target ?? 'responses', part.text.length)
    }
  }
  return segment
}

function countMessage(
  message: JsonObject,
  segment: Segment,
  counts: {
    user: number
    assistant: number
    toolCalls: number
    toolResults: number
    extension: number
    images: number
  },
): void {
  if (message.role === 'user') counts.user += 1
  else if (message.role === 'assistant') counts.assistant += 1
  else if (message.role === 'toolResult') counts.toolResults += 1
  else if (message.role === 'custom') counts.extension += 1
  const content = message.content
  if (Array.isArray(content))
    counts.toolCalls += content.filter((part) => isObject(part) && part.type === 'toolCall').length
  for (const value of Object.values(segment.images)) counts.images += value ?? 0
}

/** Input (including cache) and output tokens of a successful response, or undefined. */
function responseUsage(
  message: JsonObject,
): { input: number; output: number; model: string } | undefined {
  if (message.role !== 'assistant' || !isObject(message.usage)) return undefined
  if (message.stopReason === 'error' || message.stopReason === 'aborted') return undefined
  const usage = message.usage
  const number = (value: unknown) => typeof value === 'number' && Number.isFinite(value) ? value : 0
  const input = number(usage.input) + number(usage.cacheRead) + number(usage.cacheWrite)
  if (input <= 0) return undefined
  return {
    input,
    output: number(usage.output),
    model: `${String(message.provider ?? '')}/${String(message.model ?? '')}`,
  }
}

/** Splits `tokens` over a segment by characters, counting images at a nominal weight. */
function allocate(target: Amounts, tokens: number, segment: Segment, fallback?: Segment): void {
  if (tokens <= 0) return
  const weights = weightsOf(segment)
  const total = Object.values(weights).reduce((sum, value) => sum + (value ?? 0), 0)
  if (total <= 0) {
    if (fallback) allocate(target, tokens, fallback)
    return
  }
  for (const id of partIds) {
    const weight = weights[id] ?? 0
    if (weight > 0) add(target, id, tokens * weight / total)
  }
}

function addEstimate(target: Amounts, segment: Segment): void {
  for (const id of partIds) {
    const chars = segment.chars[id] ?? 0
    if (chars > 0) add(target, id, chars / 4)
  }
}

function weightsOf(segment: Segment): Amounts {
  const weights: Amounts = {}
  for (const id of partIds) {
    const weight = (segment.chars[id] ?? 0) + (segment.images[id] ?? 0) * imageWeightChars
    if (weight > 0) weights[id] = weight
  }
  return weights
}

function emptySegment(): Segment {
  return { chars: {}, images: {} }
}

function cloneSegment(segment: Segment): Segment {
  return { chars: { ...segment.chars }, images: { ...segment.images } }
}

function mergeSegments(left: Segment, right: Segment): Segment {
  const merged = cloneSegment(left)
  addSegment(merged, right)
  return merged
}

function addSegment(target: Segment, segment: Segment): void {
  for (const id of partIds) {
    if (segment.chars[id]) add(target.chars, id, segment.chars[id]!)
    if (segment.images[id]) add(target.images, id, segment.images[id]!)
  }
}

function add(target: Amounts, id: ContextPartId, value: number): void {
  target[id] = (target[id] ?? 0) + value
}
