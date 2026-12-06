import { parseBasaltServerStatus } from './basalt-status.ts'
import { isObject } from './is-object.ts'
import type { BasaltServerStatus, JsonObject } from './types.ts'

/**
 * Basalt details read on demand: the Basalt extension's private `/livecraft-basalt-details`
 * command fetches the server's status, metrics, slots, and optionally its log, and publishes this
 * report under `basaltDetailsStatusKey`. The backend validates it and answers the waiting request
 * whose nonce it carries. Only metadata crosses: never prompt or reply text.
 */
export const basaltDetailsStatusKey = 'pi-livecraft.basalt-details'
export const basaltDetailsCommand = 'livecraft-basalt-details'

/** What the server is doing right now, for the card's live line and the dialog header. */
export interface BasaltLive {
  /** Basalt's own word: `idle`, `reading`, `generating`, `loading`, … */
  state: string
  /** While generating: `thinking`, `answering`, or the tool call being written. */
  phase?: string
  promptTokens?: number
  generated?: number
  elapsedSeconds?: number
  tokensPerSecond?: number
  queued: number
  contextUsed?: number
  contextSize?: number
}

/** One finished request from Basalt's recent-request list. */
export interface BasaltRequestRow {
  id: string
  path: string
  time: number
  durationSeconds?: number
  finish?: string
  promptTokens?: number
  reusedTokens?: number
  outputTokens?: number
  promptMs?: number
  decodeTokensPerSecond?: number
  ttftSeconds?: number
  draftsOffered?: number
  draftsAccepted?: number
  /** Share of decode expert lookups served from the GPU expert cache. */
  expertHitRate?: number
}

export interface BasaltTotals {
  since: number
  requests: number
  promptTokens: number
  reusedTokens: number
  writtenTokens: number
  promptMs: number
  decodeMs: number
}

export interface BasaltEngine {
  version?: string
  commit?: string
  quant?: string
  kv?: string
  context?: number
  speculativeTokens?: number
  batchSlots?: number
  expertCacheMib?: number
  expertSlots?: number
  expertTotal?: number
  conversationCacheMib?: number
  conversationCacheSlots?: number
}

export interface BasaltGpu {
  name: string
  utilPercent?: number
  memUsedBytes?: number
  memTotalBytes?: number
  temperatureC?: number
  powerW?: number
  powerLimitW?: number
  pcie?: string
}

export interface BasaltHardware {
  gpus: BasaltGpu[]
  cpuName?: string
  cores?: number
  threads?: number
  cpuPercent?: number
  ramUsedBytes?: number
  ramTotalBytes?: number
  ramExpertsBytes?: number
  ramPageCacheBytes?: number
  ramOtherBytes?: number
  driver?: string
  cuda?: string
}

export interface BasaltLogLine {
  id: number
  time: number
  level: string
  source: string
  message: string
}

export interface BasaltDetails {
  status: BasaltServerStatus
  live: BasaltLive
  requests: BasaltRequestRow[]
  best: { prefillTokensPerSecond?: number; decodeTokensPerSecond?: number }
  totals?: BasaltTotals
  conversation?: { parked: number; bytes: number; evictions: number; refused: number }
  engine: BasaltEngine
  hardware: BasaltHardware
  /** Decode tokens per second, oldest first, one sample per second. */
  speedHistory: number[]
  log?: BasaltLogLine[]
}

export interface BasaltDetailsReport {
  protocol: typeof basaltDetailsStatusKey
  version: 1
  nonce: string
  fetchedAt: number
  details?: BasaltDetails
  error?: string
}

const maxRequests = 50
const maxHistory = 120
const maxLogLines = 300

/** Validates a report from the extension; undefined when it is not a well-formed report. */
export function parseBasaltDetailsReport(value: unknown): BasaltDetailsReport | undefined {
  const report = object(value)
  if (
    report?.protocol !== basaltDetailsStatusKey || report.version !== 1
    || typeof report.nonce !== 'string' || !report.nonce || !finite(report.fetchedAt)
  ) return undefined
  const base = {
    protocol: basaltDetailsStatusKey,
    version: 1,
    nonce: report.nonce.slice(0, 80),
    fetchedAt: report.fetchedAt,
  } as const
  if (typeof report.error === 'string') return { ...base, error: report.error.slice(0, 300) }
  const details = parseDetails(report.details)
  return details ? { ...base, details } : undefined
}

function parseDetails(value: unknown): BasaltDetails | undefined {
  const details = object(value)
  const status = parseBasaltServerStatus(details?.status)
  const live = object(details?.live)
  if (!details || !status || !live || typeof live.state !== 'string') return undefined
  const best = object(details.best) ?? {}
  const totals = object(details.totals)
  const conversation = object(details.conversation)
  const engine = object(details.engine) ?? {}
  const hardware = object(details.hardware) ?? {}
  return {
    status,
    live: {
      state: text(live.state, 40) ?? 'unknown',
      ...optionalText('phase', live.phase, 80),
      ...numbers(live, [
        'promptTokens',
        'generated',
        'elapsedSeconds',
        'tokensPerSecond',
        'contextUsed',
        'contextSize',
      ]),
      queued: count(live.queued) ?? 0,
    },
    requests: list(details.requests, maxRequests, parseRequest),
    best: numbers(best, ['prefillTokensPerSecond', 'decodeTokensPerSecond']),
    ...(totals && finite(totals.since) && finite(totals.requests)
      ? {
        totals: {
          since: totals.since,
          requests: count(totals.requests) ?? 0,
          promptTokens: count(totals.promptTokens) ?? 0,
          reusedTokens: count(totals.reusedTokens) ?? 0,
          writtenTokens: count(totals.writtenTokens) ?? 0,
          promptMs: count(totals.promptMs) ?? 0,
          decodeMs: count(totals.decodeMs) ?? 0,
        },
      }
      : {}),
    ...(conversation
      ? {
        conversation: {
          parked: count(conversation.parked) ?? 0,
          bytes: count(conversation.bytes) ?? 0,
          evictions: count(conversation.evictions) ?? 0,
          refused: count(conversation.refused) ?? 0,
        },
      }
      : {}),
    engine: {
      ...optionalText('version', engine.version, 40),
      ...optionalText('commit', engine.commit, 40),
      ...optionalText('quant', engine.quant, 40),
      ...optionalText('kv', engine.kv, 40),
      ...numbers(engine, [
        'context',
        'speculativeTokens',
        'batchSlots',
        'expertCacheMib',
        'expertSlots',
        'expertTotal',
        'conversationCacheMib',
        'conversationCacheSlots',
      ]),
    },
    hardware: {
      gpus: list(hardware.gpus, 16, parseGpu),
      ...optionalText('cpuName', hardware.cpuName, 120),
      ...optionalText('driver', hardware.driver, 40),
      ...optionalText('cuda', hardware.cuda, 40),
      ...numbers(hardware, [
        'cores',
        'threads',
        'cpuPercent',
        'ramUsedBytes',
        'ramTotalBytes',
        'ramExpertsBytes',
        'ramPageCacheBytes',
        'ramOtherBytes',
      ]),
    },
    speedHistory: Array.isArray(details.speedHistory)
      ? details.speedHistory.slice(-maxHistory).map((sample) => count(sample) ?? 0)
      : [],
    ...(Array.isArray(details.log) ? { log: list(details.log, maxLogLines, parseLogLine) } : {}),
  }
}

function parseRequest(value: unknown): BasaltRequestRow | undefined {
  const row = object(value)
  if (!row || typeof row.id !== 'string' || !finite(row.time)) return undefined
  return {
    id: row.id.slice(0, 40),
    path: text(row.path, 80) ?? '',
    time: row.time,
    ...optionalText('finish', row.finish, 40),
    ...numbers(row, [
      'durationSeconds',
      'promptTokens',
      'reusedTokens',
      'outputTokens',
      'promptMs',
      'decodeTokensPerSecond',
      'ttftSeconds',
      'draftsOffered',
      'draftsAccepted',
      'expertHitRate',
    ]),
  }
}

function parseGpu(value: unknown): BasaltGpu | undefined {
  const gpu = object(value)
  if (!gpu || typeof gpu.name !== 'string') return undefined
  return {
    name: gpu.name.slice(0, 80),
    ...optionalText('pcie', gpu.pcie, 40),
    ...numbers(gpu, [
      'utilPercent',
      'memUsedBytes',
      'memTotalBytes',
      'temperatureC',
      'powerW',
      'powerLimitW',
    ]),
  }
}

function parseLogLine(value: unknown): BasaltLogLine | undefined {
  const line = object(value)
  if (!line || !finite(line.id) || !finite(line.time) || typeof line.message !== 'string') {
    return undefined
  }
  return {
    id: line.id,
    time: line.time,
    level: text(line.level, 16) ?? 'info',
    source: text(line.source, 16) ?? '',
    message: line.message.slice(0, 600),
  }
}

function list<T>(value: unknown, max: number, parse: (item: unknown) => T | undefined): T[] {
  if (!Array.isArray(value)) return []
  return value.slice(-max).flatMap((item) => {
    const parsed = parse(item)
    return parsed === undefined ? [] : [parsed]
  })
}

function numbers<K extends string>(
  source: JsonObject,
  keys: readonly K[],
): { [P in K]?: number } {
  const result: { [P in K]?: number } = {}
  for (const key of keys) {
    const value = source[key]
    if (finite(value)) result[key] = value
  }
  return result
}

function optionalText<K extends string>(
  key: K,
  value: unknown,
  max: number,
): { [P in K]?: string } {
  const bounded = text(value, max)
  return (bounded === undefined ? {} : { [key]: bounded }) as { [P in K]?: string }
}

function text(value: unknown, max: number): string | undefined {
  return typeof value === 'string' && value ? value.slice(0, max) : undefined
}

function count(value: unknown): number | undefined {
  return finite(value) ? Math.max(0, value) : undefined
}

function object(value: unknown): JsonObject | undefined {
  return isObject(value) ? value : undefined
}

function finite(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value)
}
