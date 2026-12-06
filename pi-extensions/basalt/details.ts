import type { ExtensionAPI } from '@earendil-works/pi-coding-agent'
import {
  type BasaltDetails,
  basaltDetailsCommand,
  type BasaltDetailsReport,
  basaltDetailsStatusKey,
  type BasaltGpu,
  type BasaltLogLine,
  type BasaltRequestRow,
} from '../../shared/basalt-details.ts'
import { isObject } from '../../shared/is-object.ts'
import type { JsonObject } from '../../shared/types.ts'
import { basaltRequest, connectionFromContext, parseServerStatus } from './client.ts'

/**
 * Registers the private command Livecraft's Basalt dialog and live card line call:
 * `/livecraft-basalt-details <nonce> [log]`. It reads `/v1/status`, `/metrics`, `/slots`, and with
 * `log` the newest log lines, and publishes one normalized report carrying the nonce.
 */
export function registerBasaltDetails(pi: ExtensionAPI): void {
  pi.registerCommand(basaltDetailsCommand, {
    description: 'Publish Basalt server details for Pi Livecraft',
    handler: async (args, ctx) => {
      const [nonce = '', option] = args.trim().split(/\s+/)
      if (!nonce) return
      const report = (fields: Partial<BasaltDetailsReport>): void =>
        ctx.ui.setStatus(
          basaltDetailsStatusKey,
          JSON.stringify({
            protocol: basaltDetailsStatusKey,
            version: 1,
            nonce,
            fetchedAt: Date.now(),
            ...fields,
          }),
        )
      const server = await connectionFromContext(ctx)
      if (!server) return report({ error: 'Basalt is not configured in this Pi session.' })
      try {
        const [status, metrics, slots, log] = await Promise.all([
          basaltRequest(server, '/v1/status'),
          basaltRequest(server, '/metrics', { headers: { Accept: 'application/json' } }),
          basaltRequest(server, '/slots').catch(() => undefined),
          option === 'log'
            ? basaltRequest(server, '/api/logs?limit=200').catch(() => undefined)
            : undefined,
        ])
        const details = basaltDetails(status, metrics, slots, option === 'log' ? log : undefined)
        report(details ? { details } : { error: 'The server did not answer as Basalt.' })
      } catch (error) {
        report({
          error: `The Basalt server is unreachable${
            error instanceof Error ? ` (${error.message})` : ''
          }.`
            .slice(0, 300),
        })
      }
    },
  })
}

/** Normalizes the raw Basalt responses; undefined when the status is not Basalt's. */
export function basaltDetails(
  statusBody: unknown,
  metricsBody: unknown,
  slotsBody: unknown,
  logBody: unknown,
): BasaltDetails | undefined {
  const status = parseServerStatus(statusBody)
  if (!status) return undefined
  const metrics = object(metricsBody) ?? {}
  const live = object(metrics.live) ?? {}
  const engine = object(metrics.engine) ?? {}
  const best = object(metrics.best) ?? {}
  const totals = object(metrics.totals)
  const conversation = object(metrics.conversation)
  const hardware = object(metrics.hardware) ?? {}
  const hardwareStatic = object(metrics.hardware_static) ?? {}
  const ramParts = object(hardware.ram_parts) ?? {}
  const history = object(metrics.history) ?? {}
  const slot = Array.isArray(slotsBody)
    ? slotsBody.map(object).find((row) => row?.is_processing === true) ?? object(slotsBody[0])
    : undefined
  const logLines = object(logBody)?.lines
  return {
    status,
    live: {
      state: typeof live.state === 'string' ? live.state : status.state,
      ...(typeof live.phase === 'string' && live.phase ? { phase: live.phase } : {}),
      ...pick({
        promptTokens: live.prompt_tokens,
        generated: live.generated,
        elapsedSeconds: live.elapsed_s,
        tokensPerSecond: live.tok_s,
        contextUsed: slot?.is_processing === true ? slot.ctx_used : undefined,
        contextSize: slot?.n_ctx,
      }),
      queued: number(live.queued) ?? status.queued,
    },
    requests: Array.isArray(metrics.requests) ? metrics.requests.flatMap(requestRow) : [],
    best: pick({
      prefillTokensPerSecond: object(best.prefill)?.tok_s,
      decodeTokensPerSecond: object(best.decode)?.tok_s,
    }),
    ...(totals && number(totals.since) !== undefined
      ? {
        totals: {
          since: seconds(totals.since) ?? 0,
          requests: number(totals.requests) ?? 0,
          promptTokens: number(totals.prompt) ?? 0,
          reusedTokens: number(totals.reused) ?? 0,
          writtenTokens: number(totals.written) ?? 0,
          promptMs: number(totals.prompt_ms) ?? 0,
          decodeMs: number(totals.decode_ms) ?? 0,
        },
      }
      : {}),
    ...(conversation
      ? {
        conversation: {
          parked: number(conversation.parked) ?? 0,
          bytes: number(conversation.bytes) ?? 0,
          evictions: number(conversation.evictions) ?? 0,
          refused: number(conversation.refused) ?? 0,
        },
      }
      : {}),
    engine: {
      ...strings({
        version: engine.version,
        commit: engine.commit,
        quant: engine.quant,
        kv: engine.kv,
      }),
      ...pick({
        context: engine.context ?? engine.max_context,
        speculativeTokens: engine.spec,
        batchSlots: engine.batch_slots,
        expertCacheMib: engine.expert_cache_mib,
        expertSlots: engine.expert_slots,
        expertTotal: engine.expert_total,
        conversationCacheMib: engine.conversation_cache_mib,
        conversationCacheSlots: engine.conversation_cache_slots,
      }),
    },
    hardware: {
      gpus: gpus(hardware.gpus, hardwareStatic.gpus),
      ...strings({
        cpuName: hardwareStatic.cpu_name,
        driver: hardwareStatic.driver,
        cuda: hardwareStatic.cuda,
      }),
      ...pick({
        cores: hardwareStatic.cores,
        threads: hardwareStatic.threads,
        cpuPercent: hardware.cpu,
        ramUsedBytes: hardware.ram_used,
        ramTotalBytes: hardware.ram_total,
        ramExpertsBytes: ramParts.experts,
        ramPageCacheBytes: ramParts.page_cache,
        ramOtherBytes: ramParts.other,
      }),
    },
    speedHistory: Array.isArray(history.tok_s)
      ? history.tok_s.map((sample) => number(sample) ?? 0)
      : [],
    ...(Array.isArray(logLines) ? { log: logLines.flatMap(logLine) } : {}),
  }
}

function requestRow(value: unknown): BasaltRequestRow[] {
  const row = object(value)
  const time = seconds(row?.time)
  if (!row || typeof row.id !== 'string' || time === undefined) return []
  return [{
    id: row.id,
    path: typeof row.path === 'string' ? row.path : '',
    time,
    ...(typeof row.finish === 'string' ? { finish: row.finish } : {}),
    ...pick({
      durationSeconds: row.duration_s,
      promptTokens: row.prompt_tokens,
      reusedTokens: row.reused,
      outputTokens: row.output_tokens,
      promptMs: row.prompt_ms,
      decodeTokensPerSecond: row.decode_tok_s,
      ttftSeconds: row.ttft_s,
      draftsOffered: row.drafts_offered,
      draftsAccepted: row.drafts_accepted,
      expertHitRate: row.hit_rate,
    }),
  }]
}

/** Live GPU readings joined with their static names by index. */
function gpus(live: unknown, fixed: unknown): BasaltGpu[] {
  if (!Array.isArray(live)) return []
  const names = new Map(
    (Array.isArray(fixed) ? fixed : []).flatMap((gpu) => {
      const row = object(gpu)
      return row && typeof row.name === 'string' ? [[row.index, row.name] as const] : []
    }),
  )
  return live.flatMap((value) => {
    const gpu = object(value)
    if (!gpu) return []
    const generation = number(gpu.pcie_gen)
    const width = number(gpu.pcie_width)
    return [{
      name: names.get(gpu.index) ?? `GPU ${String(gpu.index ?? '')}`.trim(),
      ...(generation !== undefined && width !== undefined
        ? { pcie: `PCIe ${generation}.0 x${width}` }
        : {}),
      ...pick({
        utilPercent: gpu.util,
        memUsedBytes: gpu.mem_used,
        memTotalBytes: gpu.mem_total,
        temperatureC: gpu.temp,
        powerW: gpu.power,
        powerLimitW: gpu.power_limit,
      }),
    }]
  })
}

function logLine(value: unknown): BasaltLogLine[] {
  const line = object(value)
  const time = seconds(line?.t)
  const id = number(line?.id)
  if (!line || time === undefined || id === undefined || typeof line.msg !== 'string') return []
  return [{
    id,
    time,
    level: typeof line.lvl === 'string' ? line.lvl : 'info',
    source: typeof line.src === 'string' ? line.src : '',
    message: line.msg,
  }]
}

/** Basalt reports Unix seconds; Livecraft uses milliseconds. */
function seconds(value: unknown): number | undefined {
  const number_ = number(value)
  return number_ === undefined ? undefined : Math.round(number_ * 1000)
}

function pick<K extends string>(values: Record<K, unknown>): { [P in K]?: number } {
  const result: { [P in K]?: number } = {}
  for (const key of Object.keys(values) as K[]) {
    const value = number(values[key])
    if (value !== undefined) result[key] = value
  }
  return result
}

function strings<K extends string>(values: Record<K, unknown>): { [P in K]?: string } {
  const result: { [P in K]?: string } = {}
  for (const key of Object.keys(values) as K[]) {
    const value = values[key]
    if (typeof value === 'string' && value) result[key] = value
  }
  return result
}

function number(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

function object(value: unknown): JsonObject | undefined {
  return isObject(value) ? value : undefined
}
