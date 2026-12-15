import type { QuotaSnapshot } from '../../../../shared/types.ts'
import { fiveHourLimitLabel, weeklyLimitLabel } from '../../../../shared/quota-window-labels.ts'

export type QuotaProvider =
  | 'openai'
  | 'anthropic'
  | 'copilot'
  | 'glm'
  | 'qwen'
  | 'opencodeGo'
  | 'openrouter'

export interface RailQuota {
  label: string
  secondaryValue?: string
  stale: boolean
  value: string
}

export type QuotaUsagePace = 'on-track' | 'caution' | 'high'

/** Cumulative-usage limits that separate the green, yellow, and red bar segments. */
export interface QuotaUsagePaceBands {
  cautionLimit: number
  onTrackLimit: number
}

const periodDuration: Record<'5h' | '7d' | 'session' | 'weekly', number> = {
  '5h': 5 * 60 * 60 * 1000,
  '7d': 7 * 24 * 60 * 60 * 1000,
  session: 5 * 60 * 60 * 1000,
  weekly: 7 * 24 * 60 * 60 * 1000,
}

/** Returns how much of a known reset window has elapsed, when its reset is known. */
export function quotaPeriodProgress(
  kind: '5h' | '7d' | 'session' | 'weekly' | 'web-searches',
  resetsAt: number | undefined,
  now: number,
): number | undefined {
  if (kind === 'web-searches' || !resetsAt) return undefined
  const duration = periodDuration[kind]
  return Math.max(0, Math.min(100, (1 - (resetsAt - now) / duration) * 100))
}

/**
 * Returns elapsed progress through a rolling monthly quota period. Monthly
 * windows are anchored at their reset time: the period runs from one month
 * before the reset to the reset itself (subscription-cycle metering). A reset
 * that falls on the first of a month therefore measures that calendar month.
 */
export function monthlyPeriodProgress(
  resetsAt: number | undefined,
  now: number,
): number | undefined {
  if (!resetsAt) return undefined
  const start = new Date(resetsAt)
  start.setUTCMonth(start.getUTCMonth() - 1)
  const startsAt = start.getTime()
  const duration = resetsAt - startsAt
  if (!Number.isFinite(duration) || duration <= 0) return undefined
  return Math.max(0, Math.min(100, (now - startsAt) / duration * 100))
}

/** Elapsed progress through Copilot's calendar-month quota period. */
export function copilotPeriodProgress(
  resetsAt: number | undefined,
  now: number,
): number | undefined {
  return monthlyPeriodProgress(resetsAt, now)
}

const dayMs = 24 * 60 * 60 * 1000
const glmPeakUtcStartHour = 6
const glmPeakUtcHours = 4
const singaporeOffsetMs = 8 * 3_600_000

/** One peak-priced span of the local day, as fractions from 0 to 1. */
export interface GlmPeakSegment {
  end: number
  start: number
}

export interface GlmPeakDay {
  /** UTC timestamp of local midnight starting the displayed day. */
  dayStart: number
  /** Current time as a fraction of the local day (0 to 1). */
  nowFraction: number
  peakSegments: GlmPeakSegment[]
}

/** Peak pricing applies only Monday–Friday in Singapore time (UTC+8). */
function isSingaporeWeekday(peakStart: number): boolean {
  const weekday = new Date(peakStart + singaporeOffsetMs).getUTCDay()
  return weekday >= 1 && weekday <= 5
}

/**
 * Lays out Z.AI's peak-pricing window (weekdays 14:00-18:00 UTC+8, i.e.
 * 06:00-10:00 UTC) across the local day. `localOffsetMinutes` is minutes east
 * of UTC (the negated `Date#getTimezoneOffset`), so segments wrap local
 * midnight correctly.
 */
export function glmPeakDay(now: number, localOffsetMinutes: number): GlmPeakDay {
  const offsetMs = localOffsetMinutes * 60_000
  const localDayStart = now - (now + offsetMs) % dayMs
  const utcDay = Math.floor(localDayStart / dayMs) * dayMs
  const peakSegments: GlmPeakSegment[] = []
  for (const dayShift of [-1, 0, 1]) {
    const peakStart = utcDay + dayShift * dayMs + glmPeakUtcStartHour * 3_600_000
    if (!isSingaporeWeekday(peakStart)) continue
    const peakEnd = peakStart + glmPeakUtcHours * 3_600_000
    const from = Math.max(peakStart, localDayStart)
    const to = Math.min(peakEnd, localDayStart + dayMs)
    if (to > from) {
      peakSegments.push({
        start: (from - localDayStart) / dayMs,
        end: (to - localDayStart) / dayMs,
      })
    }
  }
  return { dayStart: localDayStart, nowFraction: (now - localDayStart) / dayMs, peakSegments }
}

/**
 * Returns pace bands for cumulative usage. The first 10% of a window has wider
 * limits because setup work often causes a short, non-representative usage burst.
 */
export function quotaUsagePaceBands(periodPercent: number): QuotaUsagePaceBands {
  const period = Math.max(0, Math.min(100, periodPercent))
  return period < 10
    ? { onTrackLimit: 15 - period, cautionLimit: 40 - period * 2 }
    : { onTrackLimit: period - 5, cautionLimit: period + 10 }
}

export function quotaUsagePace(usedPercent: number, periodPercent: number): QuotaUsagePace {
  const used = Math.max(0, Math.min(100, usedPercent))
  const { cautionLimit, onTrackLimit } = quotaUsagePaceBands(periodPercent)
  if (used <= onTrackLimit) return 'on-track'
  return used <= cautionLimit ? 'caution' : 'high'
}

export function quotaProviderForModel(provider: unknown): QuotaProvider | undefined {
  if (provider === 'openai-codex') return 'openai'
  if (provider === 'anthropic') return 'anthropic'
  if (provider === 'github-copilot') return 'copilot'
  if (provider === 'zai') return 'glm'
  if (
    provider === 'qwen-token-plan' || provider === 'qwen-token-plan-cn'
    || provider === 'qwen-token-plan-individual'
  ) return 'qwen'
  if (provider === 'opencode-go') return 'opencodeGo'
  if (provider === 'openrouter') return 'openrouter'
  return undefined
}

/** Summarizes the main window of the active provider for the compact rail. */
export function railQuota(
  quotas: QuotaSnapshot | null,
  provider: QuotaProvider | undefined,
): RailQuota | undefined {
  if (!quotas || !provider) return undefined
  if (provider === 'openai') {
    const window = quotas.openai.data.find(({ period }) => period === '5h') ?? quotas.openai.data[0]
    if (!window) return undefined
    const usedPercent = 100 - window.remainingPercent
    return {
      label: `OpenAI Codex quota: ${formatPercent(usedPercent)} used`,
      stale: quotas.openai.stale,
      value: `${Math.round(Math.max(0, Math.min(100, usedPercent)))}%`,
    }
  }

  if (provider === 'anthropic') {
    const window = quotas.anthropic.data.find(({ kind }) => kind === 'five-hour')
      ?? quotas.anthropic.data[0]
    if (!window) return undefined
    return {
      label: `Anthropic Claude quota: ${formatPercent(window.usedPercent)} used`,
      stale: quotas.anthropic.stale,
      value: `${Math.round(Math.max(0, Math.min(100, window.usedPercent)))}%`,
    }
  }

  if (provider === 'glm') {
    const session = quotas.glm.data.find(({ kind }) => kind === 'session')
    const weekly = quotas.glm.data.find(({ kind }) => kind === 'weekly')
    const window = session ?? weekly ?? quotas.glm.data[0]
    if (!window || window.usedPercent === undefined) return undefined
    const sessionValue = session && formatRailPercent(session.usedPercent)
    const weeklyValue = weekly && formatRailPercent(weekly.usedPercent)
    return {
      label: `GLM (Z.AI) quota: ${
        [
          session
          && sessionValue
          && `${fiveHourLimitLabel} ${formatPercent(session.usedPercent ?? 0)} used`,
          weekly && weeklyValue
          && `${weeklyLimitLabel} ${formatPercent(weekly.usedPercent ?? 0)} used`,
        ]
          .filter(Boolean)
          .join('; ')
      }`,
      secondaryValue: sessionValue && weeklyValue ? `7d ${weeklyValue}` : undefined,
      stale: quotas.glm.stale,
      value: sessionValue
        ? `5h ${sessionValue}`
        : weeklyValue
        ? `7d ${weeklyValue}`
        : formatRailPercent(window.usedPercent) ?? '%',
    }
  }

  if (provider === 'qwen') {
    const window = quotas.qwen.data.find(({ period }) => period === '5h') ?? quotas.qwen.data[0]
    if (!window) return undefined
    return {
      label: `Qwen Token Plan quota: ${formatPercent(window.usedPercent)} used`,
      stale: quotas.qwen.stale,
      value: `${Math.round(Math.max(0, Math.min(100, window.usedPercent)))}%`,
    }
  }

  if (provider === 'opencodeGo') {
    const window = quotas.opencodeGo.data.find(({ period }) => period === '5h')
      ?? quotas.opencodeGo.data[0]
    if (!window) return undefined
    return {
      label: `OpenCode Go quota: ${formatPercent(window.usedPercent)} used`,
      stale: quotas.opencodeGo.stale,
      value: `${Math.round(Math.max(0, Math.min(100, window.usedPercent)))}%`,
    }
  }

  if (provider === 'openrouter') {
    const reading = quotas.openrouter.data[0]
    if (!reading) return undefined
    const remaining = Math.max(0, reading.totalCredits - reading.totalUsage)
    const dollars = new Intl.NumberFormat(navigator.language, {
      style: 'currency',
      currency: 'USD',
      currencyDisplay: 'narrowSymbol',
    })
    return {
      label: `OpenRouter credit: ${dollars.format(remaining)} left of ${
        dollars.format(reading.totalCredits)
      }`,
      stale: quotas.openrouter.stale,
      // The rail cell is narrow, so whole dollars; the panel shows cents.
      value: `$${Math.floor(remaining)}`,
    }
  }

  const window = quotas.copilot.data[0]
  if (!window) return undefined
  const usedPercent = window.used / window.limit * 100
  return {
    label: `GitHub Copilot quota: ${formatPercent(usedPercent)} used`,
    stale: quotas.copilot.stale,
    value: `${Math.round(Math.max(0, Math.min(100, usedPercent)))}%`,
  }
}

function formatRailPercent(value: number | undefined): string | undefined {
  return value === undefined ? undefined : `${Math.round(Math.max(0, Math.min(100, value)))}%`
}

function formatPercent(value: number): string {
  return `${
    new Intl.NumberFormat(navigator.language, { maximumFractionDigits: 1 }).format(Math
      .max(0, Math.min(100, value)))
  } %`
}
