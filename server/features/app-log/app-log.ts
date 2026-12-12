import type {
  ClientLogRequestBody,
  ClientLogSource,
  OperationOrigin,
  SnapshotRpcWaits,
} from '../../../shared/types.ts'

import { isClientFault } from '../../../shared/client-log.ts'
import { diagnosticError } from '../../../shared/diagnostic-error.ts'
import type { OperationAnomaly } from '../diagnostics/operations.ts'
import type { StabilityLogKind } from '../diagnostics/stability.ts'
import type { PerformanceSummary } from '../diagnostics/performance.ts'

import { appendFileSync, closeSync, fstatSync, openSync, readSync } from 'node:fs'

/** Tail window used to find the previous run's last log line without reading the whole file. */
const previousRunTailBytes = 4096

/** Client entries retained per minute across all tabs; the cap resets without a restart. */
export const appLogClientEntryCap = 500
const reservedFaultEntries = 50
const clientWindowMs = 60_000

export const appLogMaxMessageLength = 300

/** Snapshots slower than this are logged as slow-snapshot entries. */
export const slowSnapshotThresholdMs = 1000

export interface AppLogPreviousRun {
  uptimeMs: number
  clean: boolean
}

export interface SlowSnapshotMeasurement {
  mode: 'full' | 'delta'
  rpcMs: number
  buildMs: number
  templatesMs: number
  totalMs: number
  bytes: number
  rpcWaitMs?: SnapshotRpcWaits
  sameSessionInFlight?: number
  totalInFlight?: number
}

/**
 * Parses the previous run's outcome from the last log line: a `shutdown` line reports a
 * known uptime (clean only when the reason is `exit`); anything else, including a torn
 * final line, means the run ended abruptly or the file is new or unreadable.
 */
export function parsePreviousRun(tail: string): AppLogPreviousRun | undefined {
  const lastLine = tail.split('\n').filter((line) => line.trim() !== '').at(-1)
  if (lastLine === undefined) return undefined
  try {
    const value: unknown = JSON.parse(lastLine)
    if (isObject(value) && value.kind === 'shutdown' && typeof value.uptimeMs === 'number') {
      return { uptimeMs: value.uptimeMs, clean: value.reason === 'exit' }
    }
  } catch {
    // A corrupt or torn tail line means the previous run ended abruptly.
  }
  return undefined
}

/**
 * Append-only JSONL log for post-hoc stability analysis. Entries are bounded and
 * content-free: no prompts, payloads, or session identifiers (routes keep the
 * `sessions/:id` template). The file grows without rotation by explicit decision;
 * revisit when size matters. Writes are synchronous and failures are swallowed so
 * logging can never take the backend down.
 */
export class AppLog {
  readonly #path: string
  readonly #startedAt = Date.now()
  #clientEntries = 0
  #routineEntries = 0
  #clientCapReported = false
  #clientWindowStartedAt: number
  #clientSuppressed = 0
  #shutdownWritten = false
  readonly #browserReads = new Map<string, {
    count: number
    totalMs: number
    maxMs: number
    peakInFlight: number
    slowestId?: string
  }>()
  #gitBursts = 0
  readonly #gitTriggers = new Map<string, number>()
  readonly #now: () => number
  #writes = { count: 0, failures: 0, totalMs: 0, maxMs: 0 }

  constructor(path: string, now: () => number = () => performance.now()) {
    this.#path = path
    this.#now = now
    this.#clientWindowStartedAt = now()
  }

  /** Records backend startup and what is known about the previous run. */
  boot(pid: number): void {
    this.#write('boot', {
      pid,
      schemaVersion: 3,
      previousRun: this.#readPreviousRun() ?? 'unknown',
    })
  }

  /**
   * Records the run ending. `exit` is the normal path; `crash` is written from the
   * uncaught-exception handler before the process dies. Only the first call writes.
   */
  shutdown(reason: 'exit' | 'crash'): void {
    if (this.#shutdownWritten) return
    this.#shutdownWritten = true
    this.flushAnomalies()
    this.#write('shutdown', { reason, uptimeMs: Date.now() - this.#startedAt })
  }

  /** Records an uncaught exception or unhandled rejection. */
  uncaught(source: 'uncaughtException' | 'unhandledRejection', error: unknown): void {
    this.#write('uncaught', { source, ...diagnosticError(error) })
  }

  /** Records one failed HTTP request; the route stays a template without identifiers. */
  requestError(route: string, status: number, context?: {
    method?: string
    requestId?: string
    cause: string
    durationMs: number
    error: unknown
  }): void {
    const { error, ...details } = context ?? {}
    this.#write('request-error', {
      route,
      status,
      ...details,
      ...(context ? diagnosticError(error) : {}),
    })
  }

  /** Records a manager connection state change. */
  manager(
    state: 'connected' | 'disconnected' | 'retrying',
    outage?: { durationMs: number; failedRetries: number },
  ): void {
    this.#write('manager', { state, ...outage })
  }

  /** Records a manager event stream opening (page loads and reconnects). */
  sseOpen(): void {
    this.#write('sse-open', {})
  }

  /**
   * Records a Pi provider request failure (the usual cause of silent stalls that show
   * as "getting things moving"). No session identifier or raw provider text.
   */
  providerFailure(model: string, message: string): void {
    this.#write('provider-failure', { model, ...diagnosticError(message) })
  }

  /** Records the existing stage measurements for one slow snapshot. */
  slowSnapshot(measurement: SlowSnapshotMeasurement, origin?: OperationOrigin): void {
    this.#write('slow-snapshot', { ...measurement, ...origin })
  }

  /**
   * Records one operation anomaly (slow operation, burst, or request fan-out) from the
   * backend's own ledger or forwarded by the manager; `process` tells them apart.
   */
  operationAnomaly(anomaly: OperationAnomaly, process: 'backend' | 'manager' = 'backend'): void {
    // Only fold known high-volume background work. Manager, failure, user action and
    // severe records retain their original timestamps and per-request context.
    if (process === 'backend' && anomaly.type === 'slow-operation') {
      const { operation, ok, durationMs, detail, route, cause, inFlight, requestId } = anomaly
        .report
      if (
        operation === 'browser-sessions' && (detail === 'list' || detail === 'tabs')
        && ok && durationMs < 5000
      ) {
        const trigger = `${detail} ← ${route} ← ${cause}`
        const key = this.#browserReads.size < 32 || this.#browserReads.has(trigger)
          ? trigger
          : 'other'
        const group = this.#browserReads.get(key)
          ?? { count: 0, totalMs: 0, maxMs: 0, peakInFlight: 0 }
        group.count++
        group.totalMs += durationMs
        group.peakInFlight = Math.max(group.peakInFlight, inFlight)
        if (durationMs > group.maxMs) {
          group.maxMs = durationMs
          group.slowestId = requestId
        }
        this.#browserReads.set(key, group)
        return
      }
    }
    if (
      process === 'backend' && anomaly.type === 'operation-burst'
      && anomaly.report.operation === 'git'
    ) {
      this.#gitBursts++
      for (const { trigger, operations } of anomaly.report.topTriggers) {
        const key = this.#gitTriggers.size < 32 || this.#gitTriggers.has(trigger)
          ? trigger
          : 'other'
        this.#gitTriggers.set(key, (this.#gitTriggers.get(key) ?? 0) + operations)
      }
      return
    }
    this.#write(anomaly.type, { process, ...anomaly.report })
  }

  /** The existing stability tick bounds the window even if no performance baseline is due. */
  flushAnomalies(): void {
    if (!this.#browserReads.size && !this.#gitBursts) return
    this.#write('operation-summary', {
      process: 'backend',
      slowBrowserReads: Object.fromEntries(this.#browserReads),
      gitBursts: this.#gitBursts,
      gitBurstTriggers: Object.fromEntries(this.#gitTriggers),
    })
    this.#browserReads.clear()
    this.#gitTriggers.clear()
    this.#gitBursts = 0
  }

  /** Keeps fast-work baselines and the cost of logging itself, without another process read. */
  performance(summary: PerformanceSummary): void {
    const writes = this.#writes
    this.#writes = { count: 0, failures: 0, totalMs: 0, maxMs: 0 }
    const clientSuppressed = this.#clientSuppressed
    this.#clientSuppressed = 0
    const { rss, heapUsed } = process.memoryUsage()
    this.#write('performance-summary', {
      process: 'backend',
      ...summary,
      rssBytes: rss,
      heapUsedBytes: heapUsed,
      logWrites: {
        ...writes,
        totalMs: Math.round(writes.totalMs * 100) / 100,
        maxMs: Math.round(writes.maxMs * 100) / 100,
      },
      clientSuppressed,
    })
  }

  /** Records one stability signal (event-loop lag, stream pressure, closures, browser capture). */
  stability(kind: StabilityLogKind, fields: Record<string, unknown>): void {
    this.#write(kind, fields)
  }

  /** Logs a failed snapshot without the session identity or the Pi error text. */
  snapshotFailure(
    rpc: keyof SnapshotRpcWaits | undefined,
    durationMs: number,
    sameSessionInFlight: number,
    origin?: OperationOrigin,
    error?: unknown,
  ): void {
    this.#write('snapshot-failure', {
      rpc: rpc ?? 'unknown',
      durationMs,
      sameSessionInFlight,
      ...origin,
      ...(error ? diagnosticError(error) : {}),
    })
  }

  /**
   * Records one client entry, with a resetting rate cap rather than permanent blindness
   * after an error storm. Suppressed counts are included in the performance summary.
   */
  client(body: ClientLogRequestBody): boolean {
    const now = this.#now()
    if (now - this.#clientWindowStartedAt >= clientWindowMs) {
      this.#clientWindowStartedAt = now
      this.#clientEntries = 0
      this.#routineEntries = 0
      this.#clientCapReported = false
    }
    const routine = !isClientFault(body.source)
    if (
      this.#clientEntries >= appLogClientEntryCap
      || (routine && this.#routineEntries >= appLogClientEntryCap - reservedFaultEntries)
    ) {
      this.#clientSuppressed += 1
      if (!this.#clientCapReported) {
        this.#clientCapReported = true
        this.#write('client-cap', {
          note: 'client entry budget reached; suppressing excess reports this minute',
          reservedFaultEntries,
          windowMs: clientWindowMs,
        })
      }
      return false
    }
    this.#clientEntries += 1
    if (routine) this.#routineEntries++
    this.#write('client', {
      source: body.source,
      view: /^view=([0-9a-f]{8})\b/.exec(body.message)?.[1],
      fields: body.fields,
      message: truncate(body.message, appLogMaxMessageLength),
      ...(body.suppressed ? { suppressed: body.suppressed } : {}),
    })
    return true
  }

  #readPreviousRun(): AppLogPreviousRun | undefined {
    let handle: number | undefined
    try {
      handle = openSync(this.#path, 'r')
      const size = fstatSync(handle).size
      const start = Math.max(0, size - previousRunTailBytes)
      const buffer = Buffer.alloc(size - start)
      readSync(handle, buffer, 0, buffer.length, start)
      return parsePreviousRun(buffer.toString('utf8'))
    } catch {
      return undefined
    } finally {
      if (handle !== undefined) {
        try {
          closeSync(handle)
        } catch {
          // Even cleanup of an unreadable log must not prevent startup.
        }
      }
    }
  }

  #write(kind: string, fields: Record<string, unknown>): void {
    const startedAt = performance.now()
    this.#writes.count += 1
    try {
      appendFileSync(this.#path, `${JSON.stringify({ t: Date.now(), kind, ...fields })}\n`)
    } catch {
      this.#writes.failures += 1
    } finally {
      const durationMs = performance.now() - startedAt
      this.#writes.totalMs += durationMs
      this.#writes.maxMs = Math.max(this.#writes.maxMs, durationMs)
    }
  }
}

function truncate(value: string, maxLength: number): string {
  return value.length > maxLength ? `${value.slice(0, maxLength)}…` : value
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

export type { ClientLogSource }
