import { isObject } from '../../../shared/is-object.ts'
import type {
  AnthropicQuotaCredits,
  AnthropicQuotaReport,
  AnthropicQuotaResetGrant,
  AnthropicQuotaResets,
  AnthropicQuotaSnapshot,
  AnthropicQuotaWindow,
  BasaltQuotaReport,
  BasaltQuotaSnapshot,
  BasaltServerModel,
  BasaltServerStatus,
  CopilotQuotaWindow,
  GlmQuotaReport,
  GlmQuotaResets,
  GlmQuotaSnapshot,
  GlmQuotaWindow,
  JsonObject,
  OpenAiQuotaReport,
  OpenAiQuotaResets,
  OpenAiQuotaSnapshot,
  OpenAiQuotaWindow,
  QuotaProviderReport,
  QuotaProviderSnapshot,
  QuotaReport,
  QuotaSnapshot,
  QwenQuotaWindow,
} from '../../../shared/types.ts'

const emptyProvider = <T>(): QuotaProviderSnapshot<T> => ({ data: [], stale: false })

/** Keeps each provider's last valid snapshot when the next one fails. */
export class QuotaCache {
  #openai: OpenAiQuotaSnapshot = emptyProvider<OpenAiQuotaWindow>()
  #anthropic: AnthropicQuotaSnapshot = emptyProvider<AnthropicQuotaWindow>()
  #copilot = emptyProvider<CopilotQuotaWindow>()
  #glm: GlmQuotaSnapshot = emptyProvider<GlmQuotaWindow>()
  #qwen = emptyProvider<QwenQuotaWindow>()
  #basalt: BasaltQuotaSnapshot | undefined
  #refreshing = false
  #reportWaiters = new Set<() => void>()

  snapshot(sessionRequired: boolean): QuotaSnapshot {
    return {
      openai: this.#openai,
      anthropic: this.#anthropic,
      copilot: this.#copilot,
      glm: this.#glm,
      qwen: this.#qwen,
      ...(this.#basalt ? { basalt: this.#basalt } : {}),
      refreshing: this.#refreshing,
      sessionRequired,
    }
  }

  setRefreshing(refreshing: boolean): void {
    this.#refreshing = refreshing
  }

  /** Waits for the next valid quota report already emitted by the extension. */
  waitForNextReport(): { promise: Promise<void>; cancel: () => void } {
    let resolve: () => void = () => undefined
    const promise = new Promise<void>((done) => {
      resolve = done
    })
    const settle = () => {
      if (!this.#reportWaiters.delete(settle)) return
      resolve()
    }
    this.#reportWaiters.add(settle)
    return { promise, cancel: settle }
  }

  /** Accepts only the private, versioned status emitted by the quota extension. */
  receiveManagerEvent(event: unknown): boolean {
    const data = object(object(event)?.data)
    if (
      object(event)?.event !== 'pi' || data?.type !== 'extension_ui_request' || data
          .method !== 'setStatus'
      || data.statusKey !== 'pi-livecraft.quotas' || typeof data.statusText !== 'string'
    ) return false
    let parsed: unknown
    try {
      parsed = JSON.parse(data.statusText)
    } catch {
      return false
    }
    const report = parseQuotaReport(parsed)
    if (!report) return false
    this.#openai = mergeOpenAi(this.#openai, report.openai, report.refreshedAt)
    if (report.anthropic)
      this.#anthropic = mergeAnthropic(this.#anthropic, report.anthropic, report.refreshedAt)
    this.#copilot = mergeProvider(this.#copilot, report.copilot, report.refreshedAt)
    if (report.glm) this.#glm = mergeGlm(this.#glm, report.glm, report.refreshedAt)
    if (report.qwen) this.#qwen = mergeProvider(this.#qwen, report.qwen, report.refreshedAt)
    if (report.basalt) this.#basalt = mergeBasalt(this.#basalt, report.basalt, report.refreshedAt)
    this.#refreshing = false
    for (const settle of [...this.#reportWaiters]) settle()
    return true
  }

  /** Applies a Qwen reading the backend produced itself, with the same retention rules. */
  mergeQwen(report: QuotaProviderReport<QwenQuotaWindow>, updatedAt: number): void {
    this.#qwen = mergeProvider(this.#qwen, report, updatedAt)
  }
}

/** Like `mergeProvider`, but a fresh report also replaces the banked resets. */
function mergeOpenAi(
  current: OpenAiQuotaSnapshot,
  report: OpenAiQuotaReport,
  updatedAt: number,
): OpenAiQuotaSnapshot {
  if (report.ok) {
    const base = { data: report.data, updatedAt, stale: false }
    return report.resets ? { ...base, resets: report.resets } : base
  }
  return { ...current, stale: current.updatedAt !== undefined, error: report.error }
}

/** Like `mergeOpenAi`, but a fresh report also replaces resets and credits. */
function mergeAnthropic(
  current: AnthropicQuotaSnapshot,
  report: AnthropicQuotaReport,
  updatedAt: number,
): AnthropicQuotaSnapshot {
  if (report.ok) {
    const base = { data: report.data, updatedAt, stale: false }
    return {
      ...base,
      ...(report.resets ? { resets: report.resets } : {}),
      ...(report.credits ? { credits: report.credits } : {}),
    }
  }
  return { ...current, stale: current.updatedAt !== undefined, error: report.error }
}

/** Same retention rules for Z.AI reset cards and the error that kept them from being read. */
function mergeGlm(
  current: GlmQuotaSnapshot,
  report: GlmQuotaReport,
  updatedAt: number,
): GlmQuotaSnapshot {
  if (report.ok) {
    const base = { data: report.data, updatedAt, stale: false }
    return {
      ...base,
      ...(report.resets ? { resets: report.resets } : {}),
      ...(report.resetsError ? { resetsError: report.resetsError } : {}),
    }
  }
  return { ...current, stale: current.updatedAt !== undefined, error: report.error }
}

/** Same retention as other providers; the status link always comes from the newest report. */
function mergeBasalt(
  current: BasaltQuotaSnapshot | undefined,
  report: BasaltQuotaReport,
  updatedAt: number,
): BasaltQuotaSnapshot {
  const merged = mergeProvider(current ?? emptyProvider<BasaltServerStatus>(), report, updatedAt)
  return { ...merged, statusUrl: report.statusUrl }
}

function mergeProvider<T>(
  current: QuotaProviderSnapshot<T>,
  report: QuotaProviderReport<T>,
  updatedAt: number,
): QuotaProviderSnapshot<T> {
  if (report.ok) return { data: report.data, updatedAt, stale: false }
  return { ...current, stale: current.updatedAt !== undefined, error: report.error }
}

function parseQuotaReport(value: unknown): QuotaReport | undefined {
  const report = object(value)
  if (
    report?.protocol !== 'pi-livecraft.quotas' || report.version !== 1
    || !finiteNumber(report.refreshedAt)
  ) return undefined
  const openai = parseOpenAiReport(report.openai)
  const anthropic = parseAnthropicReport(report.anthropic)
  const copilot = parseProvider(report.copilot, parseCopilotWindow)
  if (!openai || !copilot) return undefined
  const glm = parseGlmReport(report.glm)
  const qwen = parseProvider(report.qwen, parseQwenWindow)
  const basalt = parseBasaltReport(report.basalt)
  return {
    protocol: 'pi-livecraft.quotas',
    version: 1,
    refreshedAt: report.refreshedAt,
    openai,
    copilot,
    ...(anthropic ? { anthropic } : {}),
    ...(glm ? { glm } : {}),
    ...(qwen ? { qwen } : {}),
    ...(basalt ? { basalt } : {}),
  }
}

/** The status link is rendered as an anchor, so only http(s) URLs are accepted. */
function parseBasaltReport(value: unknown): BasaltQuotaReport | undefined {
  const statusUrl = object(value)?.statusUrl
  if (typeof statusUrl !== 'string' || !/^https?:\/\//i.test(statusUrl) || statusUrl.length > 500) {
    return undefined
  }
  const provider = parseProvider(value, parseBasaltStatus)
  return provider ? { ...provider, statusUrl } : undefined
}

function parseBasaltStatus(value: unknown): BasaltServerStatus | undefined {
  const status = object(value)
  if (
    !status || !basaltStates.has(status.state as BasaltServerStatus['state'])
    || !finiteNumber(status.running) || !finiteNumber(status.queued)
    || !finiteNumber(status.requests) || !Array.isArray(status.models)
  ) return undefined
  const models = status.models.map(parseBasaltModel)
  if (models.some((model) => model === undefined)) return undefined
  const swap = object(status.swap)
  const gpu = object(status.gpu)
  return {
    state: status.state as BasaltServerStatus['state'],
    ...(typeof status.model === 'string' ? { model: status.model.slice(0, 160) } : {}),
    ...optionalNumber('loadPercent', status.loadPercent),
    ...(swap && typeof swap.to === 'string' && finiteNumber(swap.waiting)
      ? {
        swap: {
          ...(typeof swap.from === 'string' ? { from: swap.from.slice(0, 160) } : {}),
          to: swap.to.slice(0, 160),
          waiting: Math.max(0, swap.waiting),
        },
      }
      : {}),
    running: Math.max(0, status.running),
    queued: Math.max(0, status.queued),
    requests: Math.max(0, status.requests),
    ...optionalNumber('lastRequestAt', status.lastRequestAt),
    ...optionalNumber('decodeTokensPerSecond', status.decodeTokensPerSecond),
    ...optionalNumber('promptTokensPerSecond', status.promptTokensPerSecond),
    ...optionalNumber('uptimeSeconds', status.uptimeSeconds),
    ...(gpu && typeof gpu.name === 'string' && finiteNumber(gpu.usedMib)
        && finiteNumber(gpu.totalMib)
      ? {
        gpu: {
          name: gpu.name.slice(0, 80),
          usedMib: gpu.usedMib,
          totalMib: gpu.totalMib,
          ...optionalNumber('utilPercent', gpu.utilPercent),
          ...optionalNumber('temperatureC', gpu.temperatureC),
        },
      }
      : {}),
    ...parseSamplingDefaults(status.samplingDefaults),
    models: models as BasaltServerModel[],
  }
}

const basaltStates = new Set<BasaltServerStatus['state']>([
  'ready',
  'loading',
  'asleep',
  'unloaded',
])
const basaltModelStates = new Set<BasaltServerModel['status']>([
  'loading',
  'loaded',
  'unloaded',
  'failed',
  'unknown',
])

function parseSamplingDefaults(value: unknown): Pick<BasaltServerStatus, 'samplingDefaults'> {
  const defaults = object(value)
  if (!defaults) return {}
  const samplingDefaults = {
    ...optionalNumber('temperature', defaults.temperature),
    ...optionalNumber('top_p', defaults.top_p),
    ...optionalNumber('top_k', defaults.top_k),
    ...optionalNumber('min_p', defaults.min_p),
  }
  return Object.keys(samplingDefaults).length ? { samplingDefaults } : {}
}

function parseBasaltModel(value: unknown): BasaltServerModel | undefined {
  const model = object(value)
  if (
    !model || typeof model.id !== 'string' || !model.id
    || !basaltModelStates.has(model.status as BasaltServerModel['status'])
  ) return undefined
  return {
    id: model.id.slice(0, 160),
    status: model.status as BasaltServerModel['status'],
    asleep: model.asleep === true,
  }
}

function optionalNumber<K extends string>(key: K, value: unknown): { [P in K]?: number } {
  return (finiteNumber(value) ? { [key]: value } : {}) as { [P in K]?: number }
}

function parseProvider<T>(
  value: unknown,
  parseItem: (value: unknown) => T | undefined,
): QuotaProviderReport<T> | undefined {
  const provider = object(value)
  if (provider?.ok === false && typeof provider.error === 'string')
    return {
      ok: false,
      error: provider.error.slice(0, 300),
    }
  if (provider?.ok !== true || !Array.isArray(provider.data)) return undefined
  const data = provider.data.map(parseItem)
  return data.every((item): item is T => item !== undefined) ? { ok: true, data } : undefined
}

function parseOpenAiReport(value: unknown): OpenAiQuotaReport | undefined {
  const provider = parseProvider(value, parseOpenAiWindow)
  if (!provider || provider.ok === false) return provider
  const resets = parseResets(object(value)?.resets)
  return resets ? { ...provider, resets } : provider
}

function parseAnthropicReport(value: unknown): AnthropicQuotaReport | undefined {
  const provider = parseProvider(value, parseAnthropicWindow)
  if (!provider || provider.ok === false) return provider
  const source = object(value)
  const resets = parseAnthropicResetsPayload(source?.resets)
  const credits = parseAnthropicCreditsPayload(source?.credits)
  return {
    ...provider,
    ...(resets ? { resets } : {}),
    ...(credits ? { credits } : {}),
  }
}

function parseGlmReport(value: unknown): GlmQuotaReport | undefined {
  const provider = parseProvider(value, parseGlmWindow)
  if (!provider || provider.ok === false) return provider
  const source = object(value)
  const resets = parseGlmResets(source?.resets)
  const resetsError = source?.resetsError
  return {
    ...provider,
    ...(resets ? { resets } : {}),
    ...(typeof resetsError === 'string' && resetsError
      ? { resetsError: resetsError.slice(0, 300) }
      : {}),
  }
}

/** Parses the nested Z.AI reset-card summary already normalized by the extension. */
function parseGlmResets(value: unknown): GlmQuotaResets | undefined {
  const resets = object(value)
  const fiveHour = resets && parseResetSummary(resets.fiveHour)
  const week = resets && parseResetSummary(resets.week)
  if (fiveHour === undefined && week === undefined) return undefined
  return {
    fiveHour: fiveHour ?? { availableCount: 0 },
    week: week ?? { availableCount: 0 },
  }
}

function parseResetSummary(
  value: unknown,
): { availableCount: number; nearestExpiry?: number } | undefined {
  const summary = object(value)
  if (summary === undefined || !finiteNumber(summary.availableCount)) return undefined
  const count = Math.max(0, Math.round(summary.availableCount))
  const nearestExpiry = finiteNumber(summary.nearestExpiry) ? summary.nearestExpiry : undefined
  return { availableCount: count, ...(nearestExpiry ? { nearestExpiry } : {}) }
}

function parseResets(value: unknown): OpenAiQuotaResets | undefined {
  const resets = object(value)
  if (resets === undefined || !finiteNumber(resets.availableCount)) return undefined
  const count = Math.max(0, Math.round(resets.availableCount))
  const nearestExpiry = finiteNumber(resets.nearestExpiry) ? resets.nearestExpiry : undefined
  return { availableCount: count, ...(nearestExpiry ? { nearestExpiry } : {}) }
}

function parseOpenAiWindow(value: unknown): OpenAiQuotaWindow | undefined {
  const window = object(value)
  if (
    (window?.period !== '5h' && window?.period !== '7d') || !finiteNumber(window.remainingPercent)
  ) return undefined
  const resetsAt = finiteNumber(window.resetsAt) ? window.resetsAt : undefined
  return {
    period: window.period,
    remainingPercent: Math.min(100, Math.max(0, window.remainingPercent)),
    ...(resetsAt ? { resetsAt } : {}),
    ...(window.started === false ? { started: false } : {}),
  }
}

function parseAnthropicWindow(value: unknown): AnthropicQuotaWindow | undefined {
  const window = object(value)
  if (
    !window || (window.kind !== 'five-hour' && window.kind !== 'weekly'
      && window.kind !== 'weekly-model')
    || typeof window.label !== 'string' || !finiteNumber(window.usedPercent)
  ) return undefined
  const resetsAt = finiteNumber(window.resetsAt) ? window.resetsAt : undefined
  const allowance = finiteNumber(window.allowancePercentOfWeekly)
    ? Math.min(100, Math.max(0, window.allowancePercentOfWeekly))
    : undefined
  return {
    kind: window.kind,
    label: window.label.slice(0, 80),
    usedPercent: Math.min(100, Math.max(0, window.usedPercent)),
    ...(resetsAt ? { resetsAt } : {}),
    ...(window.started === false ? { started: false } : {}),
    ...(allowance === undefined ? {} : { allowancePercentOfWeekly: allowance }),
  }
}

/** Validates the banked-reset summary already normalized by the extension. */
function parseAnthropicResetsPayload(value: unknown): AnthropicQuotaResets | undefined {
  const resets = object(value)
  if (
    resets === undefined || !finiteNumber(resets.availableCount) || !Array.isArray(resets.grants)
  ) return undefined
  const grants = resets.grants.map(parseAnthropicGrant)
  if (grants.some((grant) => grant === undefined)) return undefined
  const count = Math.max(0, Math.round(resets.availableCount))
  const nearestExpiry = finiteNumber(resets.nearestExpiry) ? resets.nearestExpiry : undefined
  return {
    availableCount: count,
    ...(nearestExpiry === undefined ? {} : { nearestExpiry }),
    grants: grants as AnthropicQuotaResetGrant[],
  }
}

function parseAnthropicGrant(value: unknown): AnthropicQuotaResetGrant | undefined {
  const grant = object(value)
  if (grant === undefined || typeof grant.label !== 'string' || grant.label === '') return undefined
  const expiresAt = finiteNumber(grant.expiresAt) ? grant.expiresAt : undefined
  return {
    label: grant.label.slice(0, 80),
    ...(expiresAt === undefined ? {} : { expiresAt }),
  }
}

/** Validates the usage-credit state already normalized by the extension. */
function parseAnthropicCreditsPayload(value: unknown): AnthropicQuotaCredits | undefined {
  const credits = object(value)
  if (
    credits === undefined || typeof credits.enabled !== 'boolean' || !finiteNumber(credits.used)
    || typeof credits.currency !== 'string' || credits.currency === ''
  ) return undefined
  return {
    enabled: credits.enabled,
    used: Math.max(0, credits.used),
    currency: credits.currency.slice(0, 8),
  }
}

function parseCopilotWindow(value: unknown): CopilotQuotaWindow | undefined {
  const window = object(value)
  if (
    typeof window?.name !== 'string' || !finiteNumber(window.used) || !finiteNumber(window.limit)
    || window.limit <= 0
  ) return undefined
  const resetsAt = finiteNumber(window.resetsAt) ? window.resetsAt : undefined
  return {
    name: window.name.slice(0, 80),
    used: Math.max(0, window.used),
    limit: window.limit,
    ...(resetsAt ? { resetsAt } : {}),
  }
}

function parseGlmWindow(value: unknown): GlmQuotaWindow | undefined {
  const window = object(value)
  if (!window || typeof window.kind !== 'string') return undefined
  if (window.kind !== 'session' && window.kind !== 'weekly' && window.kind !== 'web-searches') {
    return undefined
  }
  const resetsAt = finiteNumber(window.resetsAt) ? window.resetsAt : undefined
  if (window.kind === 'web-searches') {
    if (!finiteNumber(window.used) || !finiteNumber(window.limit) || window.limit <= 0) {
      return undefined
    }
    return {
      kind: 'web-searches',
      used: Math.max(0, window.used),
      limit: window.limit,
      ...(resetsAt ? { resetsAt } : {}),
    }
  }
  if (!finiteNumber(window.usedPercent)) return undefined
  return {
    kind: window.kind,
    usedPercent: Math.min(100, Math.max(0, window.usedPercent)),
    ...(resetsAt ? { resetsAt } : {}),
    ...(window.started === false ? { started: false } : {}),
  }
}

function parseQwenWindow(value: unknown): QwenQuotaWindow | undefined {
  const window = object(value)
  if (
    !window || (window.period !== '5h' && window.period !== '7d' && window.period !== 'monthly')
    || !finiteNumber(window.usedPercent)
  ) return undefined
  const resetsAt = finiteNumber(window.resetsAt) ? window.resetsAt : undefined
  return {
    period: window.period,
    usedPercent: Math.min(100, Math.max(0, window.usedPercent)),
    ...(resetsAt ? { resetsAt } : {}),
    ...(window.started === false ? { started: false } : {}),
  }
}

function object(value: unknown): JsonObject | undefined {
  return isObject(value) ? value : undefined
}

function finiteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value)
}
