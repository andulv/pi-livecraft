import type {
  AnthropicQuotaCredits,
  AnthropicQuotaResetGrant,
  AnthropicQuotaResets,
  AnthropicQuotaWindow,
  CopilotQuotaWindow,
  GlmQuotaResets,
  GlmQuotaWindow,
  OpenAiQuotaResets,
  OpenAiQuotaWindow,
  OpenCodeGoQuotaWindow,
  OpenRouterQuotaReading,
  QuotaPlan,
  QuotaPlans,
  QwenQuotaWindow,
} from './types.ts'
import { isObject } from './is-object.ts'
import { fiveHourLimitLabel, weeklyLimitLabelFor } from './quota-window-labels.ts'

/** One redeemable banked reset from the rate-limit-reset-credits endpoint. */
export interface OpenAiResetCredit {
  id: string
  expiresAt?: number
}

/** Reads the banked-reset summary embedded in the usage response, when present. */
export function parseOpenAiResets(value: unknown): OpenAiQuotaResets | undefined {
  const summary = object(object(value)?.rate_limit_reset_credits)
  const count = summary && numberField(summary, 'available_count')
  if (count === undefined) return undefined
  return { availableCount: Math.max(0, Math.round(count)) }
}

/** Reads the ZCode reset-card status response, when the account has any cards. */
export function parseGlmResets(value: unknown): GlmQuotaResets | undefined {
  const data = object(object(value)?.data)
  if (data === undefined) return undefined
  const fiveHour = resetCardSummary(data.available_five_hour_resets)
  const week = resetCardSummary(data.available_week_resets)
  if (fiveHour === undefined && week === undefined) return undefined
  return {
    fiveHour: fiveHour ?? { availableCount: 0 },
    week: week ?? { availableCount: 0 },
  }
}

function resetCardSummary(
  value: unknown,
): { availableCount: number; nearestExpiry?: number } | undefined {
  if (!Array.isArray(value)) return undefined
  const expiries = value.flatMap((entry) => {
    const expiry = numberField(object(entry), 'expire_at')
    return expiry === undefined ? [] : [expiry]
  })
  const nearestExpiry = [...expiries].sort((left, right) => left - right)[0]
  return {
    availableCount: value.length,
    ...(nearestExpiry !== undefined ? { nearestExpiry } : {}),
  }
}

/** ZCode asks its account service for a reset opportunity and re-reads the cards when one is granted. */
export interface GlmResetOpportunity {
  granted: boolean
  /** The server's hint for when to ask again, in milliseconds; absent on a grant. */
  nextTryAt?: number
}

/** Business code Z.AI answers instead of `code` 0 when there is no opportunity right now. */
const glmOpportunityPendingCode = 3301
/** Mirrors ZCode's coordinator: the shortest wait after a refusal and the default wait otherwise. */
const glmOpportunityFloorMs = 5 * 60_000
const glmOpportunityDefaultMs = 10 * 60_000

/** Reads the reset-opportunity response; `undefined` when Z.AI answered anything else. */
export function parseGlmOpportunity(value: unknown): GlmResetOpportunity | undefined {
  const data = object(object(value)?.data)
  const code = numberField(value, 'code')
  if (code === 0 && data?.granted === true) return { granted: true }
  if (code === glmOpportunityPendingCode && data?.granted === false) {
    const nextTryAt = numberField(data, 'next_try_at')
    return { granted: false, ...(nextTryAt && nextTryAt > 0 ? { nextTryAt } : {}) }
  }
  return undefined
}

/**
 * When Livecraft may ask again, like ZCode's coordinator: ten minutes after a grant, otherwise
 * the server's `next_try_at` but never sooner than five minutes, or ten minutes without a hint.
 * A failed request also waits the default, so a broken endpoint is asked at most six times an hour.
 */
export function glmOpportunityRetryAt(
  outcome: GlmResetOpportunity | 'failed',
  now: number,
): number {
  if (outcome === 'failed' || outcome.granted) return now + glmOpportunityDefaultMs
  return outcome.nextTryAt && outcome.nextTryAt > 0
    ? Math.max(outcome.nextTryAt, now + glmOpportunityFloorMs)
    : now + glmOpportunityDefaultMs
}

/** Reads the ids and expiries of credits that can still be redeemed. */
export function parseOpenAiResetCredits(value: unknown): OpenAiResetCredit[] {
  const credits = object(value)?.credits
  if (!Array.isArray(credits)) return []
  return credits.flatMap((entry) => {
    const credit = object(entry)
    if (!credit || credit.status !== 'available' || typeof credit.id !== 'string' || !credit.id) {
      return []
    }
    const expiresAt = dateValue(credit.expires_at)
    return [{ id: credit.id, ...(expiresAt ? { expiresAt } : {}) }]
  })
}

/**
 * Summarizes the rate-limit-reset-credits response. The top-level count is
 * authoritative; the credit rows only supply the soonest expiry.
 */
export function parseOpenAiResetSummary(value: unknown): OpenAiQuotaResets | undefined {
  const root = object(value)
  if (root === undefined) return undefined
  const count = numberField(root, 'available_count')
  const credits = parseOpenAiResetCredits(root)
  if (count === undefined && credits.length === 0) return undefined
  const nearestExpiry = credits
    .map((credit) => credit.expiresAt)
    .filter((expiry): expiry is number => expiry !== undefined)
    .sort((left, right) => left - right)[0]
  return {
    availableCount: Math.max(0, Math.round(count ?? credits.length)),
    ...(nearestExpiry ? { nearestExpiry } : {}),
  }
}

/** Extracts rate-limit windows from OpenAI's opaque quota response. */
export function parseOpenAiUsage(value: unknown): OpenAiQuotaWindow[] {
  const root = object(value)
  const rateLimit = object(root?.rate_limit) ?? object(root?.rate_limits)
  if (!rateLimit) return []
  const candidates = [
    object(rateLimit.primary_window) ?? object(rateLimit.primary) ?? object(
      rateLimit.five_hour_limit,
    ) ?? object(rateLimit.five_hour),
    object(rateLimit.secondary_window) ?? object(rateLimit.secondary) ?? object(
      rateLimit.weekly_limit,
    ) ?? object(rateLimit.weekly),
  ]
  return candidates
    .flatMap((window, index): OpenAiQuotaWindow[] => {
      if (!window) return []
      const seconds = numberField(window, 'limit_window_seconds')
      const period: OpenAiQuotaWindow['period'] = seconds && seconds >= 6 * 24 * 60 * 60
        ? '7d'
        : index === 0
        ? '5h'
        : '7d'
      const used = numberField(window, 'used_percent') ?? percentUsedFromRemaining(window)
      if (used === undefined) return []
      const rawReset = window.reset_at !== undefined ? window.reset_at : window.reset_time_ms
      const resetsAt = dateValue(rawReset)
      return [{
        period,
        remainingPercent: clamp(100 - used),
        ...(resetsAt ? { resetsAt } : {}),
        ...(rawReset === null ? { started: false } : {}),
      }]
    })
    .filter((window, index, windows) =>
      windows.findIndex(({ period }) => period === window.period) === index
    )
}

/**
 * Extracts only the subscription windows actually returned by Anthropic. The
 * generic `limits` array is preferred because it carries model-scoped windows
 * (e.g. Fable) under stable kinds with their display names; the legacy
 * per-model keys remain a fallback for responses without it.
 */
export function parseAnthropicUsage(value: unknown): AnthropicQuotaWindow[] {
  const root = object(value)
  if (!root) return []
  const limits = Array.isArray(root.limits) ? root.limits : []
  const windows = limits.flatMap((entry, index): AnthropicQuotaWindow[] => {
    const limit = object(entry)
    const usedPercent = numberField(limit, 'percent')
    const kind = anthropicLimitKind(limit?.kind)
    if (!limit || usedPercent === undefined || !kind) return []
    const scope = object(limit.scope)
    const model = object(scope?.model)
    const qualifier = typeof model?.display_name === 'string' && model.display_name.trim() !== ''
      ? model.display_name.trim()
      : undefined
    const label = kind === 'five-hour'
      ? fiveHourLimitLabel
      : weeklyLimitLabelFor(qualifier ?? (kind === 'weekly' ? 'all models' : 'scoped models'))
    const resetsAt = dateValue(limit.resets_at)
    const allowance = anthropicScopedAllowance(root.weekly_scoped_shares, index)
    return [{
      kind,
      label,
      usedPercent: clamp(usedPercent),
      ...(resetsAt ? { resetsAt } : {}),
      ...(limit.resets_at === null ? { started: false } : {}),
      ...(allowance === undefined ? {} : { allowancePercentOfWeekly: clamp(allowance) }),
    }]
  })
  if (windows.length > 0) return windows
  const legacy: AnthropicQuotaWindow[] = []
  const addWindow = (
    key: string,
    kind: AnthropicQuotaWindow['kind'],
    label: string,
  ): void => {
    const window = object(root[key])
    const usedPercent = numberField(window, 'utilization')
    if (usedPercent === undefined) return
    const resetsAt = dateValue(window?.resets_at)
    legacy.push({
      kind,
      label,
      usedPercent: clamp(usedPercent),
      ...(resetsAt ? { resetsAt } : {}),
      ...(window?.resets_at === null ? { started: false } : {}),
    })
  }
  addWindow('five_hour', 'five-hour', fiveHourLimitLabel)
  addWindow('seven_day', 'weekly', weeklyLimitLabelFor('all models'))
  addWindow('seven_day_sonnet', 'weekly-model', weeklyLimitLabelFor('Sonnet'))
  addWindow('seven_day_opus', 'weekly-model', weeklyLimitLabelFor('Opus'))
  return legacy
}

/** Maps Anthropic's generic limit kinds onto the shared window kinds. */
function anthropicLimitKind(value: unknown): AnthropicQuotaWindow['kind'] | undefined {
  if (value === 'session') return 'five-hour'
  if (value === 'weekly_all') return 'weekly'
  if (value === 'weekly_scoped') return 'weekly-model'
  return undefined
}

/** Reads a scoped window's share of the weekly limit by its `limits` index. */
function anthropicScopedAllowance(shares: unknown, index: number): number | undefined {
  if (!Array.isArray(shares)) return undefined
  for (const entry of shares) {
    const share = object(entry)
    if (share && numberField(share, 'limit_index') === index) {
      return numberField(share, 'allowance_percent_of_weekly')
    }
  }
  return undefined
}

/**
 * Reads banked Claude limit-reset grants from the `cedar_ember` reset-credit
 * object. Grants are display-only; redemption stays on claude.ai.
 */
export function parseAnthropicResets(value: unknown): AnthropicQuotaResets | undefined {
  const root = object(value)
  if (!root || !Array.isArray(root.grants)) return undefined
  const grants: AnthropicQuotaResetGrant[] = []
  for (const entry of root.grants) {
    const grant = object(entry)
    if (!grant || numberField(grant, 'resets_left') === 0) continue
    const rawLabel = typeof grant.label === 'string' ? grant.label.trim() : ''
    const expiresAt = dateValue(grant.ends_at)
    grants.push({
      label: rawLabel === '' ? 'Limit reset' : rawLabel.slice(0, 80),
      ...(expiresAt ? { expiresAt } : {}),
    })
  }
  if (grants.length === 0) return undefined
  const nearestExpiry = grants.reduce<number | undefined>(
    (soonest, grant) =>
      grant.expiresAt === undefined
        ? soonest
        : soonest === undefined
        ? grant.expiresAt
        : Math.min(soonest, grant.expiresAt),
    undefined,
  )
  return {
    availableCount: grants.length,
    ...(nearestExpiry === undefined ? {} : { nearestExpiry }),
    grants,
  }
}

/** Reads usage-credit spend state; absent when Anthropic omits the spend object. */
export function parseAnthropicCredits(value: unknown): AnthropicQuotaCredits | undefined {
  const spend = object(value)
  const used = object(spend?.used)
  const amountMinor = numberField(used, 'amount_minor')
  const currency = typeof used?.currency === 'string' ? used.currency.trim() : ''
  if (!spend || amountMinor === undefined || currency === '') return undefined
  const exponent = numberField(used, 'exponent')
  const scale = exponent === undefined ? 2 : Math.min(6, Math.max(0, Math.round(exponent)))
  return {
    enabled: spend.enabled === true,
    used: amountMinor / 10 ** scale,
    currency: currency.slice(0, 8),
  }
}

/** Extracts monthly quota buckets from GitHub Copilot's opaque quota response. */
export function parseCopilotUsage(value: unknown): CopilotQuotaWindow[] {
  const root = object(value)
  const snapshots = object(root?.quota_snapshots)
  const resetsAt = dateValue(
    root?.quota_reset_date ?? root?.quota_reset_date_utc ?? root?.limited_user_reset_date,
  )
  if (snapshots) {
    const labels: [string, string][] = [['premium_interactions', 'Premium interactions'], [
      'chat',
      'Chat',
    ], ['completions', 'Completions']]
    return labels.flatMap(([key, name]) => {
      const quota = object(snapshots[key])
      if (!quota || quota.unlimited === true) return []
      const limit = numberField(quota, 'entitlement')
      if (limit === undefined || limit <= 0) return []
      // The integer remaining field can lose fractional usage.
      let remaining = numberField(quota, 'quota_remaining') ?? numberField(quota, 'remaining')
      if (remaining === undefined) {
        const percent = numberField(quota, 'percent_remaining')
        if (percent === undefined || percent < 0 || percent > 100) return []
        remaining = limit * (percent / 100)
      }
      return [{
        name,
        used: Math.max(0, limit - remaining),
        limit,
        ...(resetsAt ? { resetsAt } : {}),
      }]
    })
  }
  const limits = object(root?.monthly_quotas)
  const remaining = object(root?.limited_user_quotas)
  if (!limits || !remaining) return []
  return ([['chat', 'Chat'], ['completions', 'Completions']] as const).flatMap(([key, name]) => {
    const limit = numberField(limits, key)
    const left = numberField(remaining, key)
    return limit && left !== undefined
      ? [{ name, used: Math.max(0, limit - left), limit, ...(resetsAt ? { resetsAt } : {}) }]
      : []
  })
}

/**
 * Extracts Qwen Token Plan windows from the personal usage response. The API
 * reports each window as a `per<N><Unit>Percentage` fraction consumed plus a
 * `per<N><Unit>ResetTime` epoch-ms timestamp; windows are discovered from the
 * fields actually present so metering changes don't break parsing. Only the
 * periods shown by the subscription (5-hour, weekly, monthly) are kept.
 */
/** Qwen readings the extension cannot make itself; the backend answers both with the Bailian CLI. */
export const qwenSignInRequired = 'Qwen quota needs a one-time Bailian console sign-in.'
export const qwenConsoleSessionExpired = 'The Bailian console session expired.'

/** Reads the Qwen Token Plan windows the console gateway returns under `per<N><Unit><Percentage|ResetTime>`. */
export function parseQwenUsage(value: unknown): QwenQuotaWindow[] {
  const root = object(value)
  if (!root) return []
  const periods = new Map<
    QwenQuotaWindow['period'],
    { usedPercent?: number; resetsAt?: number; started?: boolean }
  >()
  for (const field of Object.keys(root)) {
    const match = QWEN_WINDOW_FIELD_PATTERN.exec(field)
    if (!match) continue
    const [, count, unit, kind] = match
    const period = qwenWindowPeriod(Number(count), unit)
    if (!period) continue
    const window = periods.get(period) ?? {}
    if (kind === 'Percentage') {
      const fraction = numberField(root, field)
      if (fraction !== undefined) window.usedPercent = clamp(fraction * 100)
    } else if (kind === 'ResetTime') {
      const reset = dateValue(root[field])
      if (reset !== undefined) window.resetsAt = reset
      else if (root[field] === null) window.started = false
    }
    periods.set(period, window)
  }
  return (['5h', '7d', 'monthly'] as const).flatMap((period) => {
    const window = periods.get(period)
    return window?.usedPercent === undefined
      ? []
      : [{
        period,
        usedPercent: window.usedPercent,
        ...(window.resetsAt ? { resetsAt: window.resetsAt } : {}),
        ...(window.started === false ? { started: false } : {}),
      }]
  })
}

/** Quota window fields look like per5HourPercentage / per1WeekResetTime / per1MonthPercentage. */
const QWEN_WINDOW_FIELD_PATTERN = /^per(\d+)(Hour|Day|Week|Month)(Percentage|ResetTime)$/

/** Maps the API's window spelling to the shared period, skipping unknown spans. */
function qwenWindowPeriod(count: number, unit: string): QwenQuotaWindow['period'] | undefined {
  if (count === 5 && unit === 'Hour') return '5h'
  if (count === 1 && unit === 'Week') return '7d'
  if (count === 1 && unit === 'Month') return 'monthly'
  return undefined
}

export function parseGlmUsage(value: unknown): GlmQuotaWindow[] {
  const limits = extractGlmLimits(object(value))
  if (!Array.isArray(limits) || limits.length === 0) return []
  const windows: GlmQuotaWindow[] = []

  const session = findGlmLimit(limits, 'TOKENS_LIMIT', 3)
  const sessionPercent = numberField(session, 'percentage')
  if (session && sessionPercent !== undefined) {
    const resetsAt = dateValue(object(session)?.nextResetTime)
    windows.push({
      kind: 'session',
      usedPercent: sessionPercent,
      ...(resetsAt ? { resetsAt } : {}),
      ...(session.nextResetTime === null ? { started: false } : {}),
    })
  }

  const weekly = findGlmLimit(limits, 'TOKENS_LIMIT', 6)
  const weeklyPercent = numberField(weekly, 'percentage')
  if (weekly && weeklyPercent !== undefined) {
    const resetsAt = dateValue(object(weekly)?.nextResetTime)
    windows.push({
      kind: 'weekly',
      usedPercent: weeklyPercent,
      ...(resetsAt ? { resetsAt } : {}),
      ...(weekly.nextResetTime === null ? { started: false } : {}),
    })
  }

  const searches = findGlmLimit(limits, 'TIME_LIMIT')
  const used = numberField(searches, 'currentValue')
  const limit = numberField(searches, 'usage')
  if (searches && used !== undefined && limit !== undefined && limit > 0) {
    // Monthly web-search windows omit a reset time when the limit rolls over at UTC month start.
    const resetsAt = dateValue(object(searches)?.nextResetTime) ?? nextUtcFirstOfMonthMs()
    windows.push({ kind: 'web-searches', used, limit, ...(resetsAt ? { resetsAt } : {}) })
  }

  return windows
}

/** Accepts both `{ data: { limits: [] } }` and a top-level `limits`/array shape. */
function extractGlmLimits(root: Record<string, unknown> | undefined): unknown {
  const container = root?.data ?? root
  if (Array.isArray(container)) return container
  return object(container)?.limits
}

/**
 * Matches a limit by `type || name`, then by `unit` when supplied. The first matching entry
 * whose `unit` is undefined is the fallback, mirroring Z.AI's Coding Plan limit layout where
 * the session (unit 3) and weekly (unit 6) windows share the `TOKENS_LIMIT` type.
 */
function findGlmLimit(
  limits: unknown[],
  type: string,
  unit?: number,
): Record<string, unknown> | undefined {
  let fallback: Record<string, unknown> | undefined
  for (const entry of limits) {
    const item = object(entry)
    if (!item) continue
    if (item.type === type || item.name === type) {
      if (unit === undefined) return item
      if (item.unit === unit) return item
      if (fallback === undefined && item.unit === undefined) fallback = item
    }
  }
  return fallback
}

function nextUtcFirstOfMonthMs(now: Date = new Date()): number {
  return Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1)
}

/**
 * Returns a message when Z.AI's response envelope reports a business failure (HTTP 200 with an
 * error code/success:false/error), otherwise undefined. Z.AI signals auth, rate-limit, and
 * permission failures this way rather than via the HTTP status, so they must be surfaced
 * explicitly instead of degrading to empty data.
 */
export function glmBusinessError(value: unknown): string | undefined {
  const root = object(value)
  if (!root) return undefined
  const code = root.code
  const failedByCode = code !== undefined && String(code) !== '200'
  const failedBySuccess = root.success === false
  const failedByError = root.error !== undefined && root.error !== null
  if (!failedByCode && !failedBySuccess && !failedByError) return undefined
  const detail = glmBusinessMessage(root) ?? (failedByCode ? `code ${code}` : undefined)
  return `Z.AI rejected the quota request${detail ? `: ${detail}` : ''}.`
}

function glmBusinessMessage(root: Record<string, unknown>): string | undefined {
  const raw = readString(object(root.error)?.message)
    ?? readString(root.msg)
    ?? readString(root.message)
    ?? (typeof root.error === 'string' && root.error ? root.error : undefined)
  return raw ? raw.slice(0, 180) : undefined
}

function readString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined
}

function percentUsedFromRemaining(value: Record<string, unknown>): number | undefined {
  const remaining = numberField(value, 'percent_left') ?? numberField(value, 'remaining_percent')
  return remaining === undefined ? undefined : 100 - remaining
}

function dateValue(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isFinite(value))
    return value < 10_000_000_000
      ? value * 1000
      : value
  if (typeof value !== 'string' || !value) return undefined
  const parsed = Date.parse(value)
  return Number.isNaN(parsed) ? undefined : parsed
}

function object(value: unknown): Record<string, unknown> | undefined {
  return isObject(value) ? value : undefined
}

function numberField(value: unknown, key: string): number | undefined {
  const raw = object(value)?.[key]
  if (raw === null || raw === '' || raw === undefined) return undefined
  const field = Number(raw)
  return Number.isFinite(field) ? field : undefined
}

function clamp(value: number): number {
  return Math.min(100, Math.max(0, value))
}

/** OpenCode Go meter names mapped to the shared periods, in display order. */
const OPENCODE_GO_METERS = [['rolling', '5h'], ['weekly', '7d'], ['monthly', 'monthly']] as const

/**
 * Reads OpenCode Go's documented usage response: `usage.rolling|weekly|monthly`, each with
 * `percent` (0–100 used), `status` (`ok` or `rate-limited`), and an ISO `resetsAt`. A meter
 * without a numeric percent is omitted rather than read as zero.
 */
export function parseOpenCodeGoUsage(value: unknown): OpenCodeGoQuotaWindow[] {
  const usage = object(object(value)?.usage)
  if (!usage) return []
  return OPENCODE_GO_METERS.flatMap(([meter, period]) => {
    const window = object(usage[meter])
    const percent = window && numberField(window, 'percent')
    if (percent === undefined) return []
    const resetsAt = dateValue(window?.resetsAt)
    return [{
      period,
      usedPercent: clamp(percent),
      ...(resetsAt ? { resetsAt } : {}),
      ...(window?.status === 'rate-limited' ? { limited: true } : {}),
    }]
  })
}

/**
 * Combines OpenRouter's `{ data: { total_credits, total_usage } }` credit response with the
 * optional `{ data: { usage_daily, usage_weekly, usage_monthly, limit, limit_remaining } }` key
 * response. Without both credit totals there is no reading; key fields are kept only when numeric.
 */
export function parseOpenRouterCredits(
  credits: unknown,
  key?: unknown,
): OpenRouterQuotaReading[] {
  const totals = object(object(credits)?.data)
  const totalCredits = numberField(totals, 'total_credits')
  const totalUsage = numberField(totals, 'total_usage')
  if (totalCredits === undefined || totalUsage === undefined) return []
  const keyData = object(object(key)?.data)
  const optional = (field: string) => {
    const value = numberField(keyData, field)
    return value === undefined ? undefined : Math.max(0, value)
  }
  const reading: OpenRouterQuotaReading = {
    totalCredits: Math.max(0, totalCredits),
    totalUsage: Math.max(0, totalUsage),
  }
  const fields = [
    ['usageDaily', 'usage_daily'],
    ['usageWeekly', 'usage_weekly'],
    ['usageMonthly', 'usage_monthly'],
    ['keyLimit', 'limit'],
    ['keyLimitRemaining', 'limit_remaining'],
  ] as const
  for (const [name, field] of fields) {
    const value = optional(field)
    if (value !== undefined) reading[name] = value
  }
  return [reading]
}

const planIdPattern = /^[A-Za-z0-9][\w.-]{0,59}$/

/** A provider plan identifier, accepted only as a short identifier-like string. */
export function parsePlanId(value: unknown): string | undefined {
  return typeof value === 'string' && planIdPattern.test(value) ? value : undefined
}

/** Builds a plan from a provider's identifier and optional second identifier. */
export function quotaPlan(id: unknown, detail?: unknown): QuotaPlan | undefined {
  const planId = parsePlanId(id)
  if (!planId) return undefined
  const planDetail = parsePlanId(detail)
  return planDetail ? { id: planId, detail: planDetail } : { id: planId }
}

/** Reads `plans` from a quota report, dropping unknown providers and malformed entries. */
export function parseQuotaPlans(value: unknown): QuotaPlans | undefined {
  const plans = object(value)
  if (!plans) return undefined
  const parsed: QuotaPlans = {}
  for (const provider of ['openai', 'anthropic', 'copilot', 'glm'] as const) {
    const plan = object(plans[provider])
    const read = plan && quotaPlan(plan.id, plan.detail)
    if (read) parsed[provider] = read
  }
  return Object.keys(parsed).length > 0 ? parsed : undefined
}
