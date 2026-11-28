import { createHash, randomUUID } from 'node:crypto'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { ExtensionAPI, ExtensionContext } from '@earendil-works/pi-coding-agent'
import {
  type CompactionInputCapture,
  compactionInputDirectory,
  compactionInputFileName,
  type CompactionRun,
  compactionRunCustomType,
  type CompactionRunInput,
  type CompactionRunOutcome,
  type CompactionRunReason,
} from '../shared/compaction-run.ts'
import type { ExtensionSettingGroup } from '../shared/extension-settings.ts'
import { isObject } from '../shared/is-object.ts'
import { publishExtensionSettings, resolveExtensionSettings } from './extension-settings-store.ts'

export const COMPACTION_TELEMETRY_SETTINGS: ExtensionSettingGroup = {
  name: 'compaction-telemetry',
  description:
    'Records how each Pi compaction ran (duration, model, settings, and what was summarized) so Pi Livecraft can explain it.',
  settings: [{
    id: 'captureInput',
    label: 'Capture summarization input',
    description:
      'Also save the full conversation text sent to the summary model in a file beside the session (often several hundred KB per compaction). Never stored in the session itself.',
    type: 'boolean',
    defaultValue: false,
    env: 'LIVECRAFT_COMPACTION_CAPTURE_INPUT',
    effect: 'next-call',
  }],
}

/** Turns agent messages into the text Pi's summarizer sends inside `<conversation>`. */
export type ConversationSerializer = (messages: unknown[]) => string

export interface CompactionTelemetryOptions {
  /** Defaults to Pi's public `serializeConversation(convertToLlm(messages))`. */
  loadSerializer?: () => Promise<ConversationSerializer | undefined>
  /** Defaults to the shared extension setting. */
  captureInput?: () => Promise<boolean>
  now?: () => number
  monotonicNow?: () => number
}

interface PendingRun {
  runId: string
  startedAt: number
  startedMono: number
  reason: CompactionRunReason
  willRetry: boolean
  customInstructions?: string
  model?: CompactionRun['model']
  thinkingLevel?: string
  settings?: CompactionRun['settings']
  input?: CompactionRunInput
  capture?: CompactionInputCapture
}

const truncationMarker = /\[\.\.\. (\d+) more characters truncated\]/g

/**
 * Observes Pi's public compaction hooks and appends one hidden `livecraft.compaction-run` entry
 * per attempt. It never changes the compaction: `session_before_compact` returns nothing.
 */
export function createCompactionTelemetry(options: CompactionTelemetryOptions = {}) {
  const now = options.now ?? Date.now
  const monotonicNow = options.monotonicNow ?? (() => performance.now())
  const loadSerializer = options.loadSerializer ?? loadPiSerializer
  const captureInput = options.captureInput ?? captureInputSetting
  let serializer: Promise<ConversationSerializer | undefined> | undefined

  return function registerCompactionTelemetry(pi: ExtensionAPI): void {
    let pending: PendingRun | undefined

    pi.on('session_start', async () => {
      pending = undefined
      await publishExtensionSettings({
        ...COMPACTION_TELEMETRY_SETTINGS,
        sourcePath: fileURLToPath(import.meta.url),
      })
        .catch(() => undefined)
    })

    pi.on('session_before_compact', async (event, ctx) => {
      const startedAt = now()
      const startedMono = monotonicNow()
      const { preparation } = event
      serializer ??= loadSerializer().catch(() => undefined)
      const serialize = await serializer
      const capture = await captureInput().catch(() => false)
      const conversation = safeSerialize(serialize, preparation.messagesToSummarize)
      const turnPrefix = preparation.turnPrefixMessages.length > 0
        ? safeSerialize(serialize, preparation.turnPrefixMessages)
        : undefined
      const runId = randomUUID()
      const customInstructions = event.customInstructions?.trim() || undefined
      const settings = preparation.settings
      pending = {
        runId,
        startedAt,
        startedMono,
        reason: event.reason,
        willRetry: event.willRetry,
        ...(customInstructions ? { customInstructions } : {}),
        ...modelOf(ctx),
        thinkingLevel: pi.getThinkingLevel(),
        settings: {
          reserveTokens: settings.reserveTokens,
          keepRecentTokens: settings.keepRecentTokens,
        },
        input: describeInput(
          preparation,
          event.branchEntries as unknown[],
          conversation,
          turnPrefix,
        ),
        ...(capture && conversation !== undefined
          ? {
            capture: {
              v: 1 as const,
              runId,
              capturedAt: startedAt,
              conversation,
              ...(turnPrefix !== undefined ? { turnPrefix } : {}),
              ...(preparation.previousSummary
                ? { previousSummary: preparation.previousSummary }
                : {}),
              ...(customInstructions ? { customInstructions } : {}),
            },
          }
          : {}),
      }
      return undefined
    })

    pi.on('session_compact', async (event, ctx) => {
      const run = pending
      pending = undefined
      if (!run) return
      await finish(pi, ctx, run, 'succeeded', {
        compactionEntryId: event.compactionEntry.id,
        fromExtension: event.fromExtension,
        willRetry: event.willRetry,
      })
    })

    pi.on('session_compact_failed', async (event, ctx) => {
      const run = pending
      pending = undefined
      if (!run) return
      await finish(pi, ctx, run, event.aborted ? 'aborted' : 'failed', {
        fromExtension: event.fromExtension,
        willRetry: event.willRetry,
        ...(event.errorMessage ? { errorMessage: event.errorMessage } : {}),
      })
    })
  }

  async function finish(
    pi: ExtensionAPI,
    ctx: ExtensionContext,
    run: PendingRun,
    outcome: CompactionRunOutcome,
    result: {
      compactionEntryId?: string
      errorMessage?: string
      fromExtension: boolean
      willRetry: boolean
    },
  ): Promise<void> {
    const inputFile = run.capture ? await writeCapture(ctx, run.capture) : undefined
    const record: CompactionRun = {
      v: 1,
      runId: run.runId,
      ...(result.compactionEntryId ? { compactionEntryId: result.compactionEntryId } : {}),
      outcome,
      ...(result.errorMessage ? { errorMessage: result.errorMessage } : {}),
      reason: run.reason,
      willRetry: result.willRetry,
      fromExtension: result.fromExtension,
      startedAt: run.startedAt,
      endedAt: now(),
      durationMs: Math.max(0, Math.round(monotonicNow() - run.startedMono)),
      ...(run.model ? { model: run.model } : {}),
      ...(run.thinkingLevel ? { thinkingLevel: run.thinkingLevel } : {}),
      ...(run.customInstructions ? { customInstructions: run.customInstructions } : {}),
      ...(run.settings ? { settings: run.settings } : {}),
      ...(run.input ? { input: run.input } : {}),
      ...(inputFile ? { inputFile } : {}),
    }
    pi.appendEntry(compactionRunCustomType, record)
  }
}

export default createCompactionTelemetry()

async function loadPiSerializer(): Promise<ConversationSerializer | undefined> {
  const pi = await import('@earendil-works/pi-coding-agent')
  if (typeof pi.serializeConversation !== 'function' || typeof pi.convertToLlm !== 'function')
    return undefined
  return (messages) =>
    pi.serializeConversation(pi.convertToLlm(messages as Parameters<typeof pi.convertToLlm>[0]))
}

async function captureInputSetting(): Promise<boolean> {
  const resolved = await resolveExtensionSettings(COMPACTION_TELEMETRY_SETTINGS)
  return resolved.captureInput === true
}

/** Writes the capture beside the session file; a failure only drops the capture. */
async function writeCapture(
  ctx: ExtensionContext,
  capture: CompactionInputCapture,
): Promise<string | undefined> {
  const sessionFile = ctx.sessionManager.getSessionFile()
  const fileName = compactionInputFileName(capture.runId)
  if (!sessionFile || !fileName) return undefined
  try {
    const directory = compactionInputDirectory(sessionFile)
    await mkdir(directory, { recursive: true, mode: 0o700 })
    await writeFile(join(directory, fileName), JSON.stringify(capture), { mode: 0o600 })
    return fileName
  } catch {
    return undefined
  }
}

function safeSerialize(
  serialize: ConversationSerializer | undefined,
  messages: unknown[],
): string | undefined {
  if (!serialize) return undefined
  try {
    return serialize(messages)
  } catch {
    return undefined
  }
}

function modelOf(ctx: ExtensionContext): { model?: CompactionRun['model'] } {
  const model = ctx.model
  if (!model) return {}
  return {
    model: {
      provider: model.provider,
      id: model.id,
      ...(Number.isFinite(model.contextWindow) ? { contextWindow: model.contextWindow } : {}),
      ...(Number.isFinite(model.maxTokens) ? { maxTokens: model.maxTokens } : {}),
      ...(typeof model.reasoning === 'boolean' ? { reasoning: model.reasoning } : {}),
    },
  }
}

/** Measures what Pi is about to summarize, including what its serializer leaves out. */
export function describeInput(
  preparation: {
    firstKeptEntryId: string
    messagesToSummarize: unknown[]
    turnPrefixMessages: unknown[]
    isSplitTurn: boolean
    tokensBefore: number
    previousSummary?: string
  },
  branchEntries: unknown[],
  conversation: string | undefined,
  turnPrefix: string | undefined,
): CompactionRunInput {
  const byRole: Record<string, number> = {}
  let sourceChars = 0
  let thinkingChars = 0
  let images = 0
  for (const message of preparation.messagesToSummarize) {
    const role = isObject(message) && typeof message.role === 'string' ? message.role : 'other'
    byRole[role] = (byRole[role] ?? 0) + 1
  }
  for (const message of [...preparation.messagesToSummarize, ...preparation.turnPrefixMessages]) {
    if (!isObject(message)) continue
    const content = message.content
    if (typeof content === 'string') {
      sourceChars += content.length
      continue
    }
    if (!Array.isArray(content)) continue
    for (const block of content) {
      if (!isObject(block)) continue
      if (block.type === 'text' && typeof block.text === 'string') sourceChars += block.text.length
      else if (block.type === 'thinking' && typeof block.thinking === 'string') {
        sourceChars += block.thinking.length
        thinkingChars += block.thinking.length
      } else if (block.type === 'image') images += 1
      else if (block.type === 'toolCall')
        sourceChars += JSON.stringify(block.arguments ?? {}).length
    }
  }
  let toolResultsTruncated = 0
  let toolResultCharsTruncated = 0
  for (const text of [conversation, turnPrefix]) {
    if (text === undefined) continue
    for (const match of text.matchAll(truncationMarker)) {
      toolResultsTruncated += 1
      toolResultCharsTruncated += Number(match[1])
    }
  }
  const range = summarizedEntryRange(branchEntries, preparation.firstKeptEntryId)
  return {
    tokensBefore: preparation.tokensBefore,
    firstKeptEntryId: preparation.firstKeptEntryId,
    summarizedMessages: preparation.messagesToSummarize.length,
    summarizedByRole: byRole,
    ...(range ? { summarizedEntryIds: range } : {}),
    isSplitTurn: preparation.isSplitTurn,
    turnPrefixMessages: preparation.turnPrefixMessages.length,
    ...(preparation.previousSummary
      ? { previousSummaryChars: preparation.previousSummary.length }
      : {}),
    sourceChars,
    thinkingCharsOmitted: thinkingChars,
    imagesOmitted: images,
    ...(conversation !== undefined
      ? {
        serializedChars: conversation.length,
        serializedSha256: createHash('sha256').update(conversation).digest('hex'),
        toolResultsTruncated,
        toolResultCharsTruncated,
      }
      : {}),
    ...(turnPrefix !== undefined ? { turnPrefixSerializedChars: turnPrefix.length } : {}),
  }
}

/**
 * Message entries between the previous compaction's kept boundary (or the branch start) and this
 * compaction's kept boundary. Pi may still omit some of them (for example edited-out attempts).
 */
function summarizedEntryRange(
  branchEntries: unknown[],
  firstKeptEntryId: string,
): { first: string; last: string; count: number } | undefined {
  const entries = branchEntries.filter(isObject)
  const keptIndex = entries.findIndex((entry) => entry.id === firstKeptEntryId)
  if (keptIndex < 0) return undefined
  // This compaction is not appended yet, so the last compaction entry is the previous one.
  const previous = entries.findLast((entry) => entry.type === 'compaction')
  const previousKept = previous && typeof previous.firstKeptEntryId === 'string'
    ? entries.findIndex((entry) => entry.id === previous.firstKeptEntryId)
    : -1
  const ids = entries
    .slice(Math.max(0, previousKept), keptIndex)
    .filter((entry) =>
      (entry.type === 'message' || entry.type === 'custom_message'
        || entry.type === 'branch_summary') && typeof entry.id === 'string'
    )
    .map((entry) => entry.id as string)
  return ids.length > 0 ? { first: ids[0]!, last: ids.at(-1)!, count: ids.length } : undefined
}
