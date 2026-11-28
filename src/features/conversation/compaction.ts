import type { PiSettingsSnapshot } from '../../../shared/pi-settings.ts'
import { readSettingPath } from '../../../shared/pi-settings.ts'
import type { JsonObject } from '../../../shared/types.ts'
import { isObject } from '../../../shared/is-object.ts'
import { type CompactionRun, parseCompactionRun } from '../../../shared/compaction-run.ts'
export { compactionContinuesRun } from '../../../shared/compaction.ts'

export type CompactionReason = 'manual' | 'threshold' | 'overflow'
export type CompactionStatus =
  | 'preparing'
  | 'compacting'
  | 'retrying'
  | 'succeeded'
  | 'failed'
  | 'aborted'
  | 'unknown'

export interface CompactionRetry {
  attempt?: number
  delayMs?: number
  errorMessage?: string
  maxAttempts?: number
  scheduledAt: number
  stage: 'scheduled' | 'started' | 'finished'
}

export interface CompactionResult {
  details?: JsonObject
  estimatedTokensAfter?: number
  firstKeptEntryId?: string
  summary?: string
  tokensBefore?: number
  usage?: JsonObject
}

export interface CompactionOperation {
  customInstructions?: string
  endedAt?: number
  errorMessage?: string
  reason?: CompactionReason
  result?: CompactionResult
  retry?: CompactionRetry
  startedAt?: number
  status: CompactionStatus
  willRetry?: boolean
}

export interface CompactionRecord {
  details?: JsonObject
  /** Pi's compaction entry id; absent for a failed attempt, which has no entry. */
  entryId?: string
  firstKeptEntryId?: string
  fromHook?: boolean
  parentId?: string
  /** Telemetry from `pi-extensions/compaction-telemetry.ts`, when it observed this run. */
  run?: CompactionRun
  summary: string
  /** Prompt and tool state Pi persisted at this boundary. */
  systemMessage?: JsonObject
  timestamp?: number
  tokensBefore?: number
  usage?: JsonObject
}

export interface CompactionSettings {
  autoEnabled: boolean
  keepRecentTokens: number
  modelId?: string
  modelOverride: boolean
  reserveTokens: number
}

/** Starts the transient lifecycle immediately, before Pi publishes its start event. */
export function manualCompactionOperation(
  customInstructions?: string,
  now = Date.now(),
): CompactionOperation {
  return {
    ...(customInstructions?.trim() ? { customInstructions: customInstructions.trim() } : {}),
    reason: 'manual',
    startedAt: now,
    status: 'preparing',
  }
}

/** Folds the public Pi compaction and summarization retry events into one operation. */
export function applyCompactionEvent(
  current: CompactionOperation | null,
  event: JsonObject,
  now = Date.now(),
): CompactionOperation | null {
  if (event.type === 'compaction_start') {
    const active = isCompactionActive(current) ? current : undefined
    return {
      ...active,
      reason: compactionReason(event.reason),
      retry: undefined,
      startedAt: active?.startedAt ?? now,
      status: 'compacting',
    }
  }
  if (
    event.type === 'summarization_retry_scheduled'
    && (event.source === 'compaction' || isCompactionActive(current))
  ) {
    return {
      ...(current ?? { status: 'compacting', startedAt: now }),
      reason: compactionReason(event.reason) ?? current?.reason,
      retry: {
        ...(typeof event.attempt === 'number' ? { attempt: event.attempt } : {}),
        ...(typeof event.delayMs === 'number' ? { delayMs: event.delayMs } : {}),
        ...(typeof event.errorMessage === 'string' ? { errorMessage: event.errorMessage } : {}),
        ...(typeof event.maxAttempts === 'number' ? { maxAttempts: event.maxAttempts } : {}),
        scheduledAt: now,
        stage: 'scheduled',
      },
      status: 'retrying',
    }
  }
  if (
    event.type === 'summarization_retry_attempt_start'
    && (event.source === 'compaction' || isCompactionActive(current))
  ) {
    return {
      ...(current ?? { status: 'compacting', startedAt: now }),
      reason: compactionReason(event.reason) ?? current?.reason,
      retry: {
        ...current?.retry,
        scheduledAt: current?.retry?.scheduledAt ?? now,
        stage: 'started',
      },
      status: 'retrying',
    }
  }
  if (event.type === 'summarization_retry_finished' && isCompactionActive(current)) {
    return current
      ? {
        ...current,
        retry: current.retry ? { ...current.retry, stage: 'finished' } : undefined,
        status: 'compacting',
      }
      : current
  }
  if (event.type !== 'compaction_end') return current
  const result = compactionResult(event.result)
  const errorMessage = typeof event.errorMessage === 'string' ? event.errorMessage : undefined
  const status: CompactionStatus = event.aborted === true
    ? 'aborted'
    : result && typeof result.summary === 'string'
    ? 'succeeded'
    : 'failed'
  return {
    ...current,
    endedAt: now,
    errorMessage: errorMessage ?? (status === 'aborted' ? 'Compaction was cancelled.' : undefined),
    reason: compactionReason(event.reason) ?? current?.reason,
    result,
    status,
    willRetry: event.willRetry === true,
  }
}

/** Reconciles the raw compact-command response if the event stream missed completion. */
export function finishManualCompaction(
  current: CompactionOperation | null,
  response: JsonObject,
  customInstructions?: string,
  now = Date.now(),
): CompactionOperation {
  const instructions = customInstructions?.trim() || current?.customInstructions
  if (response.success === false) {
    return {
      ...current,
      ...(instructions ? { customInstructions: instructions } : {}),
      endedAt: now,
      errorMessage: typeof response.error === 'string'
        ? response.error
        : 'Pi could not compact the session.',
      reason: 'manual',
      startedAt: current?.startedAt ?? now,
      status: 'failed',
    }
  }
  const result = compactionResult(response.data)
  if (current?.status === 'succeeded' && !result) return current
  const mergedResult = current?.result && result
    ? { ...result, ...current.result }
    : current?.result ?? result
  return {
    ...current,
    ...(instructions ? { customInstructions: instructions } : {}),
    endedAt: current?.endedAt ?? now,
    reason: 'manual',
    result: mergedResult,
    startedAt: current?.startedAt ?? now,
    status: mergedResult?.summary ? 'succeeded' : 'failed',
    ...(!mergedResult?.summary ? { errorMessage: 'Pi returned no compaction summary.' } : {}),
  }
}

/** Marks a command that failed before or outside Pi's event stream. */
export function failedManualCompaction(
  current: CompactionOperation | null,
  error: unknown,
  customInstructions?: string,
  now = Date.now(),
): CompactionOperation {
  return {
    ...current,
    ...(customInstructions?.trim() ? { customInstructions: customInstructions.trim() } : {}),
    endedAt: now,
    errorMessage: error instanceof Error ? error.message : String(error),
    reason: 'manual',
    startedAt: current?.startedAt ?? now,
    status: 'failed',
  }
}

/** Reconciles an in-flight or recently restored compaction against Pi state. */
export function reconcileCompactionState(
  current: CompactionOperation | null,
  isCompacting: unknown,
  now = Date.now(),
): CompactionOperation | null {
  if (isCompacting === true)
    return current && isCompactionActive(current)
      ? current
      : { reason: undefined, status: 'compacting' }
  if (isCompacting !== false || !current || !isCompactionActive(current)) return current
  return { ...current, endedAt: now, status: 'unknown' }
}

export function isCompactionActive(operation: CompactionOperation | null): boolean {
  return operation?.status === 'preparing' || operation?.status === 'compacting'
    || operation?.status === 'retrying'
}

/** Reads metadata that the snapshot now preserves with a durable compaction entry. */
export function compactionRecord(message: JsonObject): CompactionRecord | null {
  if (
    message.role !== 'custom'
    || (message.customType !== 'compaction' && message.customType !== 'compaction-failed')
    || typeof message.content !== 'string'
  ) return null
  const stored = isObject(message.compaction) ? message.compaction : {}
  const run = parseCompactionRun(stored.run)
  // A failed attempt is only represented by its run record.
  if (message.customType === 'compaction-failed' && !run) return null
  const timestamp = typeof message.timestamp === 'number' && Number.isFinite(message.timestamp)
    ? message.timestamp
    : undefined
  const details = isObject(stored.details) ? stored.details : undefined
  const usage = isObject(stored.usage) ? stored.usage : undefined
  return {
    ...(details ? { details } : {}),
    ...(message.customType === 'compaction' && typeof message.entryId === 'string'
      ? { entryId: message.entryId }
      : {}),
    ...(typeof stored.parentId === 'string' ? { parentId: stored.parentId } : {}),
    ...(run ? { run } : {}),
    ...(isObject(stored.systemMessage) ? { systemMessage: stored.systemMessage } : {}),
    ...(typeof stored.firstKeptEntryId === 'string'
      ? { firstKeptEntryId: stored.firstKeptEntryId }
      : {}),
    ...(stored.fromHook === true ? { fromHook: true } : {}),
    summary: message.content,
    ...(timestamp === undefined ? {} : { timestamp }),
    ...(nonNegativeNumber(stored.tokensBefore) !== undefined
      ? { tokensBefore: nonNegativeNumber(stored.tokensBefore) }
      : {}),
    ...(usage ? { usage } : {}),
  }
}

/** Rebuilds the finished lifecycle of a historical card from its persisted telemetry. */
export function operationFromRun(run: CompactionRun): CompactionOperation {
  const status: CompactionStatus = run.outcome === 'succeeded'
    ? 'succeeded'
    : run.outcome === 'aborted'
    ? 'aborted'
    : 'failed'
  return {
    ...(run.customInstructions ? { customInstructions: run.customInstructions } : {}),
    endedAt: run.startedAt + run.durationMs,
    ...(status === 'failed'
      ? { errorMessage: run.errorMessage ?? 'Pi reported that compaction failed.' }
      : status === 'aborted'
      ? { errorMessage: run.errorMessage ?? 'Compaction was cancelled.' }
      : {}),
    reason: run.reason,
    startedAt: run.startedAt,
    status,
    ...(run.willRetry ? { willRetry: true } : {}),
  }
}

/** Associates a durable card with the transient result that produced it. */
export function compactionMessageMatchesOperation(
  message: JsonObject,
  operation: CompactionOperation | null,
): boolean {
  if (!operation) return false
  const record = compactionRecord(message)
  if (!record) return false
  const latestAllowed = (operation.endedAt ?? Date.now()) + 10_000
  if (record.run && record.run.outcome !== 'succeeded') {
    // A failed or cancelled attempt has ended, so it is never the operation still running; a
    // manual compaction that aborts an automatic one must not adopt the aborted attempt's card.
    if (isCompactionActive(operation) || operation.startedAt === undefined) return false
    return record.run.startedAt >= operation.startedAt - 1_000
      && record.run.startedAt <= latestAllowed
  }
  if (operation.result?.summary && operation.result.summary === record.summary) return true
  if (
    operation.result?.firstKeptEntryId
    && operation.result.firstKeptEntryId === record.firstKeptEntryId
  ) return true
  if (record.timestamp === undefined || operation.startedAt === undefined) return false
  return record.timestamp >= operation.startedAt - 1_000 && record.timestamp <= latestAllowed
}

/** Resolves current Pi compaction settings using the same global/project precedence as Pi. */
export function compactionSettings(
  snapshot: PiSettingsSnapshot | null,
  model: JsonObject | null | undefined,
  runtimeAutoCompaction?: boolean,
): CompactionSettings | null {
  if (!snapshot) return null
  const scopes = new Map(snapshot.scopes.map((scope) => [scope.scope, scope.values]))
  const globalCompaction = isObject(readSettingPath(scopes.get('global') ?? {}, 'compaction'))
    ? (readSettingPath(scopes.get('global') ?? {}, 'compaction') as Record<string, unknown>)
    : {}
  const projectCompaction = isObject(readSettingPath(scopes.get('project') ?? {}, 'compaction'))
    ? (readSettingPath(scopes.get('project') ?? {}, 'compaction') as Record<string, unknown>)
    : {}
  const modelId = compactionModelId(model)
  const globalOverrides = isObject(globalCompaction.modelOverrides)
    ? globalCompaction.modelOverrides
    : {}
  const projectOverrides = isObject(projectCompaction.modelOverrides)
    ? projectCompaction.modelOverrides
    : {}
  const globalModel = modelId && isObject(globalOverrides[modelId])
    ? globalOverrides[modelId]
    : {}
  const projectModel = modelId && isObject(projectOverrides[modelId])
    ? projectOverrides[modelId]
    : {}
  const reserveTokens = resolvedNumber(
    [
      projectModel.reserveTokens,
      globalModel.reserveTokens,
      projectCompaction.reserveTokens,
      globalCompaction.reserveTokens,
    ],
    defaultSetting(snapshot, 'compaction.reserveTokens', 16_384),
  )
  const keepRecentTokens = resolvedNumber(
    [
      projectModel.keepRecentTokens,
      globalModel.keepRecentTokens,
      projectCompaction.keepRecentTokens,
      globalCompaction.keepRecentTokens,
    ],
    defaultSetting(snapshot, 'compaction.keepRecentTokens', 20_000),
  )
  const configuredEnabled = typeof projectCompaction.enabled === 'boolean'
    ? projectCompaction.enabled
    : typeof globalCompaction.enabled === 'boolean'
    ? globalCompaction.enabled
    : true
  return {
    autoEnabled: runtimeAutoCompaction ?? configuredEnabled,
    keepRecentTokens,
    ...(modelId ? { modelId } : {}),
    modelOverride: modelId !== undefined
      && (projectModel.reserveTokens !== undefined
        || projectModel.keepRecentTokens !== undefined
        || globalModel.reserveTokens !== undefined
        || globalModel.keepRecentTokens !== undefined),
    reserveTokens,
  }
}

export function formatCompactionDuration(durationMs: number): string {
  let seconds = Math.max(0, Math.floor(durationMs / 1000))
  const hours = Math.floor(seconds / 3600)
  seconds %= 3600
  const minutes = Math.floor(seconds / 60)
  seconds %= 60
  const clock = `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`
  return hours > 0 ? `${hours}:${clock}` : clock
}

const compactNumberFormat = new Intl.NumberFormat('en-US', { maximumFractionDigits: 1 })

export function formatCompactionTokens(tokens: number): string {
  if (tokens >= 1_000_000) return `${compactNumberFormat.format(tokens / 1_000_000)}m`
  if (tokens >= 1_000) return `${compactNumberFormat.format(tokens / 1_000)}k`
  return compactNumberFormat.format(tokens)
}

/** Character counts for compaction input and output, compact above 10k. */
export function formatCompactionChars(value: number): string {
  return value >= 10_000
    ? `${formatCompactionTokens(value)} chars`
    : `${value.toLocaleString()} chars`
}

function compactionResult(value: unknown): CompactionResult | undefined {
  if (!isObject(value)) return undefined
  const estimatedTokensAfter = nonNegativeNumber(value.estimatedTokensAfter)
  const tokensBefore = nonNegativeNumber(value.tokensBefore)
  return {
    ...(isObject(value.details) ? { details: value.details } : {}),
    ...(estimatedTokensAfter !== undefined ? { estimatedTokensAfter } : {}),
    ...(typeof value.firstKeptEntryId === 'string'
      ? { firstKeptEntryId: value.firstKeptEntryId }
      : {}),
    ...(typeof value.summary === 'string' ? { summary: value.summary } : {}),
    ...(tokensBefore !== undefined ? { tokensBefore } : {}),
    ...(isObject(value.usage) ? { usage: value.usage } : {}),
  }
}

function compactionReason(value: unknown): CompactionReason | undefined {
  return value === 'manual' || value === 'threshold' || value === 'overflow'
    ? value
    : undefined
}

function compactionModelId(model: JsonObject | null | undefined): string | undefined {
  if (!model || typeof model.provider !== 'string') return undefined
  const id = typeof model.id === 'string'
    ? model.id
    : typeof model.modelId === 'string'
    ? model.modelId
    : undefined
  return id ? `${model.provider}/${id}` : undefined
}

function defaultSetting(
  snapshot: PiSettingsSnapshot,
  id: string,
  fallback: number,
): number {
  const value = snapshot.fields.find((field) => field.id === id)?.defaultValue
  return nonNegativeNumber(value) ?? fallback
}

function resolvedNumber(values: unknown[], fallback: number): number {
  for (const value of values) {
    const parsed = nonNegativeNumber(value)
    if (parsed !== undefined) return parsed
  }
  return fallback
}

function nonNegativeNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : undefined
}
