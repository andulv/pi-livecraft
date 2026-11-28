/**
 * Versioned contract for the compaction telemetry that `pi-extensions/compaction-telemetry.ts`
 * persists as a hidden `custom` session entry, and for the optional captured summarization input
 * it writes next to the session file. The extension, the backend snapshot, and the conversation
 * card all parse through this module, so an unknown or older payload degrades to "no telemetry".
 */
import { isObject } from './is-object.ts'

export const compactionRunCustomType = 'livecraft.compaction-run'

export type CompactionRunOutcome = 'succeeded' | 'failed' | 'aborted'
export type CompactionRunReason = 'manual' | 'threshold' | 'overflow'

/** Measured from the messages Pi handed to its summarizer, via Pi's public serializer. */
export interface CompactionRunInput {
  /** Context tokens Pi estimated before compaction. */
  tokensBefore: number
  firstKeptEntryId: string
  /** Messages Pi summarized (excluding a split-turn prefix). */
  summarizedMessages: number
  summarizedByRole: Record<string, number>
  /** Session entries from the previous kept boundary up to, not including, the kept boundary. */
  summarizedEntryIds?: { first: string; last: string; count: number }
  isSplitTurn: boolean
  turnPrefixMessages: number
  previousSummaryChars?: number
  /** Raw text, thinking, and image content in the summarized messages before serialization. */
  sourceChars?: number
  thinkingCharsOmitted?: number
  imagesOmitted?: number
  /** Serialized conversation text sent inside `<conversation>`; absent when unavailable. */
  serializedChars?: number
  turnPrefixSerializedChars?: number
  /** Tool results Pi shortened, and the characters it dropped from them. */
  toolResultsTruncated?: number
  toolResultCharsTruncated?: number
  serializedSha256?: string
}

export interface CompactionRun {
  v: 1
  runId: string
  compactionEntryId?: string
  outcome: CompactionRunOutcome
  errorMessage?: string
  reason: CompactionRunReason
  willRetry: boolean
  fromExtension: boolean
  startedAt: number
  endedAt: number
  durationMs: number
  model?: {
    provider: string
    id: string
    contextWindow?: number
    maxTokens?: number
    reasoning?: boolean
  }
  thinkingLevel?: string
  customInstructions?: string
  settings?: { reserveTokens?: number; keepRecentTokens?: number }
  input?: CompactionRunInput
  /** File name of the captured input next to the session file, when capture was enabled. */
  inputFile?: string
}

/** Full summarization input captured on request; large, so it never enters the session file. */
export interface CompactionInputCapture {
  v: 1
  runId: string
  capturedAt: number
  conversation: string
  turnPrefix?: string
  previousSummary?: string
  customInstructions?: string
}

const runIdPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/

/** Directory beside the session JSONL that holds captured inputs for that session. */
export function compactionInputDirectory(sessionFile: string): string {
  return `${sessionFile.replace(/\.jsonl$/, '')}.compaction-inputs`
}

/** Returns the capture file name for a run id, or undefined for anything but a UUID. */
export function compactionInputFileName(runId: string): string | undefined {
  return runIdPattern.test(runId) ? `${runId}.json` : undefined
}

export function parseCompactionRun(value: unknown): CompactionRun | undefined {
  if (!isObject(value) || value.v !== 1) return undefined
  const outcome = value.outcome
  const reason = value.reason
  if (
    typeof value.runId !== 'string'
    || (outcome !== 'succeeded' && outcome !== 'failed' && outcome !== 'aborted')
    || (reason !== 'manual' && reason !== 'threshold' && reason !== 'overflow')
  ) return undefined
  const startedAt = finite(value.startedAt)
  const endedAt = finite(value.endedAt)
  const durationMs = finite(value.durationMs)
  if (startedAt === undefined || endedAt === undefined || durationMs === undefined)
    return undefined
  const model = isObject(value.model) && typeof value.model.provider === 'string'
      && typeof value.model.id === 'string'
    ? {
      provider: value.model.provider,
      id: value.model.id,
      ...optionalNumber('contextWindow', value.model.contextWindow),
      ...optionalNumber('maxTokens', value.model.maxTokens),
      ...(typeof value.model.reasoning === 'boolean' ? { reasoning: value.model.reasoning } : {}),
    }
    : undefined
  const settings = isObject(value.settings)
    ? {
      ...optionalNumber('reserveTokens', value.settings.reserveTokens),
      ...optionalNumber('keepRecentTokens', value.settings.keepRecentTokens),
    }
    : undefined
  const input = parseInput(value.input)
  return {
    v: 1,
    runId: value.runId,
    ...optionalString('compactionEntryId', value.compactionEntryId),
    outcome,
    ...optionalString('errorMessage', value.errorMessage),
    reason,
    willRetry: value.willRetry === true,
    fromExtension: value.fromExtension === true,
    startedAt,
    endedAt,
    durationMs,
    ...(model ? { model } : {}),
    ...optionalString('thinkingLevel', value.thinkingLevel),
    ...optionalString('customInstructions', value.customInstructions),
    ...(settings ? { settings } : {}),
    ...(input ? { input } : {}),
    ...(typeof value.inputFile === 'string' && compactionInputFileName(value.runId)
        === value.inputFile
      ? { inputFile: value.inputFile }
      : {}),
  }
}

export function parseCompactionInputCapture(value: unknown): CompactionInputCapture | undefined {
  if (
    !isObject(value) || value.v !== 1 || typeof value.runId !== 'string'
    || typeof value.conversation !== 'string'
  ) return undefined
  return {
    v: 1,
    runId: value.runId,
    capturedAt: finite(value.capturedAt) ?? 0,
    conversation: value.conversation,
    ...optionalString('turnPrefix', value.turnPrefix),
    ...optionalString('previousSummary', value.previousSummary),
    ...optionalString('customInstructions', value.customInstructions),
  }
}

function parseInput(value: unknown): CompactionRunInput | undefined {
  if (!isObject(value)) return undefined
  const tokensBefore = finite(value.tokensBefore)
  const summarizedMessages = finite(value.summarizedMessages)
  const turnPrefixMessages = finite(value.turnPrefixMessages)
  if (
    tokensBefore === undefined || summarizedMessages === undefined
    || turnPrefixMessages === undefined || typeof value.firstKeptEntryId !== 'string'
  ) return undefined
  const byRole: Record<string, number> = {}
  if (isObject(value.summarizedByRole)) {
    for (const [role, count] of Object.entries(value.summarizedByRole)) {
      const parsed = finite(count)
      if (parsed !== undefined) byRole[role] = parsed
    }
  }
  const range = isObject(value.summarizedEntryIds)
      && typeof value.summarizedEntryIds.first === 'string'
      && typeof value.summarizedEntryIds.last === 'string'
      && finite(value.summarizedEntryIds.count) !== undefined
    ? {
      first: value.summarizedEntryIds.first,
      last: value.summarizedEntryIds.last,
      count: finite(value.summarizedEntryIds.count)!,
    }
    : undefined
  return {
    tokensBefore,
    firstKeptEntryId: value.firstKeptEntryId,
    summarizedMessages,
    summarizedByRole: byRole,
    ...(range ? { summarizedEntryIds: range } : {}),
    isSplitTurn: value.isSplitTurn === true,
    turnPrefixMessages,
    ...optionalNumber('previousSummaryChars', value.previousSummaryChars),
    ...optionalNumber('sourceChars', value.sourceChars),
    ...optionalNumber('thinkingCharsOmitted', value.thinkingCharsOmitted),
    ...optionalNumber('imagesOmitted', value.imagesOmitted),
    ...optionalNumber('serializedChars', value.serializedChars),
    ...optionalNumber('turnPrefixSerializedChars', value.turnPrefixSerializedChars),
    ...optionalNumber('toolResultsTruncated', value.toolResultsTruncated),
    ...optionalNumber('toolResultCharsTruncated', value.toolResultCharsTruncated),
    ...optionalString('serializedSha256', value.serializedSha256),
  }
}

function finite(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

function optionalNumber<K extends string>(key: K, value: unknown): Partial<Record<K, number>> {
  const parsed = finite(value)
  return parsed === undefined ? {} : { [key]: parsed } as Record<K, number>
}

function optionalString<K extends string>(key: K, value: unknown): Partial<Record<K, string>> {
  return typeof value === 'string' && value !== '' ? { [key]: value } as Record<K, string> : {}
}
