import { readFileSync } from 'node:fs'
import type { OperationKind, StabilityWindow } from '../../../shared/types.ts'

const summaryIntervalMs = 60_000
const maxKeys = 50

/** Non-overlapping latency buckets: <100 ms, <1 s, <10 s, and >=10 s. */
interface TimingTotals {
  count: number
  failures: number
  totalMs: number
  maxMs: number
  buckets: [number, number, number, number]
}

/** Fixed labels only: these counters must never contain paths, ids, or user content. */
type WorkCounter =
  | 'session-scan-callers'
  | 'session-scan-shared'
  | 'session-files-statted'
  | 'session-metadata-hit'
  | 'session-metadata-miss'
  | 'session-content-reads'
  | 'session-content-bytes'
  | 'history-cold'
  | 'history-cursor-rejected'
  | 'history-chain-reset'
  | 'history-incremental'
  | 'history-full-entries'
  | 'history-tail-entries'
  | 'snapshot-full'
  | 'snapshot-delta'
  | 'snapshot-full-bytes'
  | 'snapshot-delta-bytes'
  | 'sse-events'
  | 'sse-pi-events'
  | 'sse-broadcast-chars'
  | 'sse-client-writes'

/** /proc reports KiB. Missing or inaccessible counters are unknown, not zero. */
export function memoryPressure(info: string): { availableBytes?: number; swapUsedBytes?: number } {
  const available = /^MemAvailable:\s+(\d+) kB$/m.exec(info)?.[1]
  const total = /^SwapTotal:\s+(\d+) kB$/m.exec(info)?.[1]
  const free = /^SwapFree:\s+(\d+) kB$/m.exec(info)?.[1]
  return {
    ...(available && { availableBytes: Number(available) * 1024 }),
    ...(total && free && { swapUsedBytes: Math.max(0, Number(total) - Number(free)) * 1024 }),
  }
}

function systemMemory() {
  if (process.platform !== 'linux') return
  try {
    return memoryPressure(readFileSync('/proc/meminfo', 'utf8'))
  } catch {
    return
  }
}

export interface PerformanceSummary {
  cpuMs?: number
  peakInFlight?: Partial<Record<OperationKind, number>>
  memory?: ReturnType<typeof memoryPressure>
  windowMs: number
  requests: Record<string, TimingTotals>
  operations: Record<string, TimingTotals>
  work: Partial<Record<WorkCounter, number>>
  loopMaxMs: number
}

/**
 * Backend interval totals, including fast work that never produces an anomaly. The existing
 * stability sampler drains this once a minute; no polling, payload retention, or own timer.
 * A completed operation belongs to its completion window; overlapping durations are not CPU time.
 */
export class PerformanceRecorder {
  readonly #now: () => number
  #startedAt: number
  #requests = new Map<string, TimingTotals>()
  #operations = new Map<string, TimingTotals>()
  #work: Partial<Record<WorkCounter, number>> = {}
  #loopMaxMs = 0
  #viewerWork = false
  #cpu = process.cpuUsage()
  #peakInFlight: Partial<Record<OperationKind, number>> = {}

  constructor(now: () => number = () => performance.now()) {
    this.#now = now
    this.#startedAt = now()
  }

  request(route: string, cause: string, durationMs: number, ok: boolean): void {
    record(this.#requests, `${route} ← ${cause}`, durationMs, ok)
  }

  operation(entry: {
    kind: OperationKind
    inFlight?: number
    detail: string
    route: string
    cause: string
    durationMs: number
    ok: boolean
  }): void {
    if (entry.inFlight !== undefined) {
      this.#peakInFlight[entry.kind] = Math.max(this.#peakInFlight[entry.kind] ?? 0, entry.inFlight)
    }
    record(
      this.#operations,
      `${entry.kind}:${entry.detail} ← ${entry.route} ← ${entry.cause}`,
      entry.durationMs,
      entry.ok,
    )
  }

  count(key: WorkCounter, amount = 1): void {
    this.#work[key] = (this.#work[key] ?? 0) + amount
  }

  /** Idle windows stay silent. Actual elapsed time includes delayed sampling. */
  sample(
    window: Pick<StabilityWindow, 'loopMaxMs'>,
    viewerWork = false,
  ): PerformanceSummary | undefined {
    // Preserve CPU and memory context even when all work bypassed the HTTP request ledger.
    this.#viewerWork ||= viewerWork
    this.#loopMaxMs = Math.max(this.#loopMaxMs, window.loopMaxMs)
    const now = this.#now()
    const windowMs = now - this.#startedAt
    if (windowMs < summaryIntervalMs) return undefined
    const cpu = process.cpuUsage()
    const summary: PerformanceSummary = {
      cpuMs: Math.round((cpu.user - this.#cpu.user + cpu.system - this.#cpu.system) / 1000),
      peakInFlight: this.#peakInFlight,
      windowMs: Math.round(windowMs),
      requests: serialize(this.#requests),
      operations: serialize(this.#operations),
      work: this.#work,
      loopMaxMs: this.#loopMaxMs,
    }
    const active = this.#viewerWork || this.#requests.size > 0 || this.#operations.size > 0
      || Object.keys(this.#work).length > 0 || this.#loopMaxMs >= 200
    this.#cpu = cpu
    this.#peakInFlight = {}
    this.#startedAt = now
    this.#requests = new Map()
    this.#operations = new Map()
    this.#work = {}
    this.#loopMaxMs = 0
    this.#viewerWork = false
    if (!active) return
    summary.memory = systemMemory()
    return summary
  }
}

function record(
  map: Map<string, TimingTotals>,
  key: string,
  durationMs: number,
  ok: boolean,
): void {
  const boundedKey = map.has(key) || map.size < maxKeys ? key : 'other'
  let totals = map.get(boundedKey)
  if (!totals) {
    totals = { count: 0, failures: 0, totalMs: 0, maxMs: 0, buckets: [0, 0, 0, 0] }
    map.set(boundedKey, totals)
  }
  const ms = Math.max(0, durationMs)
  totals.count += 1
  totals.failures += ok ? 0 : 1
  totals.totalMs += ms
  totals.maxMs = Math.max(totals.maxMs, ms)
  totals.buckets[ms < 100 ? 0 : ms < 1000 ? 1 : ms < 10_000 ? 2 : 3] += 1
}

function serialize(map: Map<string, TimingTotals>): Record<string, TimingTotals> {
  return Object.fromEntries([...map].map(([key, totals]) => [key, {
    ...totals,
    totalMs: Math.round(totals.totalMs * 100) / 100,
    maxMs: Math.round(totals.maxMs * 100) / 100,
  }]))
}

export const performanceRecorder = new PerformanceRecorder()
