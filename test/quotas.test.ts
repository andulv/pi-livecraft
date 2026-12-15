import assert from 'node:assert/strict'
import { type spawn } from 'node:child_process'
import { EventEmitter } from 'node:events'
import test from 'node:test'
import {
  glmBusinessError,
  glmOpportunityRetryAt,
  parseAnthropicCredits,
  parseAnthropicResets,
  parseAnthropicUsage,
  parseCopilotUsage,
  parseGlmOpportunity,
  parseGlmResets,
  parseGlmUsage,
  parseOpenAiResetCredits,
  parseOpenAiResetSummary,
  parseOpenAiResets,
  parseOpenAiUsage,
  parseOpenCodeGoUsage,
  parseOpenRouterCredits,
  parseQuotaPlans,
  parseQwenUsage,
  qwenConsoleSessionExpired,
  qwenSignInRequired,
} from '../shared/quota-parsers.ts'
import { quotaRefreshAllowed } from '../shared/quota-refresh.ts'
import type { ManagerEvent } from '../shared/types.ts'
import { parseConsoleLoginUrl, QwenLoginService } from '../server/features/quotas/qwen-login.ts'
import { readQwenTokenPlanUsage, type QwenCliUsage } from '../server/features/quotas/qwen-cli.ts'
import { QuotaCache } from '../server/features/quotas/quota-cache.ts'
import { QuotaService } from '../server/features/quotas/quota-service.ts'
import type { ManagerClient } from '../server/manager-client.ts'
import {
  monthlyPeriodProgress,
  copilotPeriodProgress,
  glmPeakDay,
  quotaPeriodProgress,
  quotaProviderForModel,
  quotaUsagePace,
  quotaUsagePaceBands,
  railQuota,
} from '../src/features/providers/quota/quota-display.ts'

test('normalizes the Codex five-hour and weekly windows', () => {
  assert.deepEqual(
    parseOpenAiUsage({
      rate_limit: {
        primary_window: {
          used_percent: 24.5,
          reset_at: 1_800_000_000,
          limit_window_seconds: 18_000,
        },
        secondary_window: {
          percent_left: 31,
          reset_at: 1_900_000_000,
          limit_window_seconds: 604_800,
        },
      },
    }),
    [
      { period: '5h', remainingPercent: 75.5, resetsAt: 1_800_000_000_000 },
      { period: '7d', remainingPercent: 31, resetsAt: 1_900_000_000_000 },
    ],
  )
})

test('marks quota windows inactive only when reset time is explicitly null', () => {
  const openai = parseOpenAiUsage({
    rate_limit: { primary_window: { used_percent: 0, reset_at: null } },
  })
  const anthropic = parseAnthropicUsage({
    limits: [{ kind: 'session', percent: 0, resets_at: null }],
  })
  const qwen = parseQwenUsage({ per5HourPercentage: 0, per5HourResetTime: null })
  const glm = parseGlmUsage({
    limits: [{ type: 'TOKENS_LIMIT', unit: 3, percentage: 0, nextResetTime: null }],
  })
  assert.equal(openai[0]?.started, false)
  assert.equal(anthropic[0]?.started, false)
  assert.equal(qwen[0]?.started, false)
  assert.equal(glm[0]?.started, false)

  assert.equal(
    parseOpenAiUsage({
      rate_limit: { primary_window: { used_percent: 0 } },
    })[0]
      ?.started,
    undefined,
  )
})

test('reads banked Codex resets from the usage and credit responses', () => {
  assert.deepEqual(
    parseOpenAiResets({ rate_limit_reset_credits: { available_count: 2 } }),
    { availableCount: 2 },
  )
  assert.deepEqual(parseOpenAiResets({}), undefined)
  assert.deepEqual(
    parseOpenAiResetCredits({
      credits: [
        { id: 'a', status: 'redeemed' },
        {
          id: 'b',
          status: 'available',
          expires_at: '2030-01-01T00:00:00Z',
        },
        { id: 'c', status: 'available' },
        { status: 'available' },
      ],
    }),
    [
      { id: 'b', expiresAt: Date.parse('2030-01-01T00:00:00Z') },
      { id: 'c' },
    ],
  )
})

test('summarizes the reset-credits response with the authoritative count', () => {
  assert.deepEqual(
    parseOpenAiResetSummary({
      available_count: 2,
      credits: [{
        id: 'b',
        status: 'available',
        expires_at: '2030-01-01T00:00:00Z',
      }],
    }),
    { availableCount: 2, nearestExpiry: Date.parse('2030-01-01T00:00:00Z') },
  )
  // The top-level count wins when the credit rows are truncated or absent.
  assert.deepEqual(parseOpenAiResetSummary({ available_count: 0 }), { availableCount: 0 })
  assert.deepEqual(parseOpenAiResetSummary({ credits: [] }), undefined)
  assert.deepEqual(parseOpenAiResetSummary('nope'), undefined)
})

test('reads Z.AI reset cards from the ZCode status response', () => {
  assert.deepEqual(
    parseGlmResets({
      code: 0,
      data: {
        available_five_hour_resets: [],
        available_week_resets: [{ expire_at: 1_800_000_000_000 }, { expire_at: 1_700_000_000_000 }],
      },
    }),
    {
      fiveHour: { availableCount: 0 },
      week: { availableCount: 2, nearestExpiry: 1_700_000_000_000 },
    },
  )
  assert.deepEqual(parseGlmResets({ code: 0, data: {} }), undefined)
  assert.deepEqual(parseGlmResets('nope'), undefined)
})

test('reads the Z.AI reset-opportunity answer', () => {
  assert.deepEqual(parseGlmOpportunity({ code: 0, data: { granted: true } }), { granted: true })
  assert.deepEqual(
    parseGlmOpportunity({ code: 3301, data: { granted: false, next_try_at: 1_800_000_000_000 } }),
    { granted: false, nextTryAt: 1_800_000_000_000 },
  )
  assert.deepEqual(parseGlmOpportunity({ code: 3301, data: { granted: false, next_try_at: 0 } }), {
    granted: false,
  })
  assert.deepEqual(parseGlmOpportunity({ code: 2007, data: { granted: true } }), undefined)
  assert.deepEqual(parseGlmOpportunity({ code: 0, data: { granted: false } }), undefined)
  assert.deepEqual(parseGlmOpportunity(undefined), undefined)
})

test('spaces Z.AI reset-opportunity requests like the ZCode coordinator', () => {
  const now = 1_700_000_000_000
  const minutes = (count: number) => now + count * 60_000
  // A grant, a failure, and a refusal without a hint all wait ten minutes.
  assert.equal(glmOpportunityRetryAt({ granted: true }, now), minutes(10))
  assert.equal(glmOpportunityRetryAt('failed', now), minutes(10))
  assert.equal(glmOpportunityRetryAt({ granted: false }, now), minutes(10))
  // The server's hint wins, but never shortens the five-minute floor.
  assert.equal(glmOpportunityRetryAt({ granted: false, nextTryAt: minutes(40) }, now), minutes(40))
  assert.equal(glmOpportunityRetryAt({ granted: false, nextTryAt: minutes(1) }, now), minutes(5))
})

test('normalizes Claude subscription quota windows', () => {
  assert.deepEqual(
    parseAnthropicUsage({
      limits: [
        { kind: 'session', percent: 12.5, resets_at: '2030-01-01T05:00:00Z' },
        { kind: 'weekly_all', percent: 34, resets_at: '2030-01-07T00:00:00Z' },
        {
          kind: 'weekly_scoped',
          percent: 7,
          resets_at: '2030-01-07T00:00:00Z',
          scope: { model: { display_name: 'Fable' } },
        },
      ],
      weekly_scoped_shares: [
        { limit_index: 2, used_percent_of_weekly: 3, allowance_percent_of_weekly: 50 },
      ],
    }),
    [
      {
        kind: 'five-hour',
        label: '5-hour limit',
        usedPercent: 12.5,
        resetsAt: Date.parse('2030-01-01T05:00:00Z'),
      },
      {
        kind: 'weekly',
        label: 'Weekly limit · all models',
        usedPercent: 34,
        resetsAt: Date.parse('2030-01-07T00:00:00Z'),
      },
      {
        kind: 'weekly-model',
        label: 'Weekly limit · Fable',
        usedPercent: 7,
        resetsAt: Date.parse('2030-01-07T00:00:00Z'),
        allowancePercentOfWeekly: 50,
      },
    ],
  )
  // Responses without the generic limits array fall back to the legacy keys.
  assert.deepEqual(
    parseAnthropicUsage({
      five_hour: { utilization: 12.5, resets_at: '2030-01-01T05:00:00Z' },
      seven_day: { utilization: 34, resets_at: '2030-01-07T00:00:00Z' },
      seven_day_sonnet: { utilization: 7, resets_at: '2030-01-06T00:00:00Z' },
      seven_day_opus: null,
    }),
    [
      {
        kind: 'five-hour',
        label: '5-hour limit',
        usedPercent: 12.5,
        resetsAt: Date.parse('2030-01-01T05:00:00Z'),
      },
      {
        kind: 'weekly',
        label: 'Weekly limit · all models',
        usedPercent: 34,
        resetsAt: Date.parse('2030-01-07T00:00:00Z'),
      },
      {
        kind: 'weekly-model',
        label: 'Weekly limit · Sonnet',
        usedPercent: 7,
        resetsAt: Date.parse('2030-01-06T00:00:00Z'),
      },
    ],
  )
  assert.deepEqual(parseAnthropicUsage('nope'), [])
})

test('reads Claude banked limit resets and usage credits', () => {
  assert.deepEqual(
    parseAnthropicResets({
      eligible: false,
      grants: [
        { label: 'Full reset', ends_at: '2030-12-10T22:00:00Z', resets_left: 1 },
        { label: 'Fable reset', ends_at: '2030-11-17T07:59:00Z', resets_left: 1 },
        { label: 'Spent reset', resets_left: 0 },
      ],
    }),
    {
      availableCount: 2,
      nearestExpiry: Date.parse('2030-11-17T07:59:00Z'),
      grants: [
        { label: 'Full reset', expiresAt: Date.parse('2030-12-10T22:00:00Z') },
        { label: 'Fable reset', expiresAt: Date.parse('2030-11-17T07:59:00Z') },
      ],
    },
  )
  assert.deepEqual(parseAnthropicResets({ grants: [] }), undefined)
  assert.deepEqual(parseAnthropicResets('nope'), undefined)
  assert.deepEqual(
    parseAnthropicCredits({
      enabled: false,
      used: { amount_minor: 40_843, currency: 'USD', exponent: 2 },
    }),
    { enabled: false, used: 408.43, currency: 'USD' },
  )
  assert.deepEqual(parseAnthropicCredits({ used: { amount_minor: 0 } }), undefined)
  assert.deepEqual(parseAnthropicCredits('nope'), undefined)
})

test('keeps only finite monthly Copilot quotas', () => {
  assert.deepEqual(
    parseCopilotUsage({
      quota_reset_date: '2030-01-01T00:00:00Z',
      quota_snapshots: {
        premium_interactions: { entitlement: 300, remaining: 125, unlimited: false },
        chat: { entitlement: 0, remaining: 0, unlimited: true },
      },
    }),
    [{
      name: 'Premium interactions',
      used: 175,
      limit: 300,
      resetsAt: Date.parse('2030-01-01T00:00:00Z'),
    }],
  )
})

test('prefers the precise Copilot balance over the rounded remaining count', () => {
  assert.deepEqual(
    parseCopilotUsage({
      quota_snapshots: {
        premium_interactions: {
          entitlement: 300,
          percent_remaining: 31.17,
          quota_remaining: 93.5,
          remaining: 93,
        },
      },
    }),
    [{ name: 'Premium interactions', used: 206.5, limit: 300 }],
  )
})

test('accepts a Copilot percentage-only balance without inventing missing quota', () => {
  assert.deepEqual(
    parseCopilotUsage({
      quota_snapshots: {
        premium_interactions: { entitlement: 200, percent_remaining: 87.5 },
        chat: { entitlement: 100, percent_remaining: 101 },
        completions: { entitlement: 100 },
      },
    }),
    [{ name: 'Premium interactions', used: 25, limit: 200 }],
  )
})

test('extracts GLM Coding Plan session, weekly, and web-search windows', () => {
  assert.deepEqual(
    parseGlmUsage({
      code: 200,
      data: {
        limits: [
          { type: 'TOKENS_LIMIT', unit: 3, percentage: 42, nextResetTime: '2030-01-01T00:00:00Z' },
          { type: 'TOKENS_LIMIT', unit: 6, percentage: 17.5, nextResetTime: 1_900_000_000_000 },
          {
            type: 'TIME_LIMIT',
            currentValue: 12,
            usage: 50,
            nextResetTime: '2030-02-01T00:00:00Z',
          },
          { type: 'OTHER', unit: 9, percentage: 99 },
        ],
      },
    }),
    [
      { kind: 'session', usedPercent: 42, resetsAt: Date.parse('2030-01-01T00:00:00Z') },
      { kind: 'weekly', usedPercent: 17.5, resetsAt: 1_900_000_000_000 },
      { kind: 'web-searches', used: 12, limit: 50, resetsAt: Date.parse('2030-02-01T00:00:00Z') },
    ],
  )
})

test('glmBusinessError surfaces business failures and accepts success envelopes', () => {
  assert.equal(glmBusinessError({ code: 200, data: { limits: [] } }), undefined)
  assert.equal(glmBusinessError({ code: '200', data: {} }), undefined)
  assert.equal(
    glmBusinessError({ code: 401, msg: 'invalid api key' }),
    'Z.AI rejected the quota request: invalid api key.',
  )
  assert.equal(
    glmBusinessError({ success: false, message: 'no coding plan' }),
    'Z.AI rejected the quota request: no coding plan.',
  )
  assert.equal(
    glmBusinessError({ code: '1300', error: 'rate limited' }),
    'Z.AI rejected the quota request: rate limited.',
  )
})

test('throttles automatic quota refreshes for 30 seconds but never manual ones', () => {
  assert.equal(quotaRefreshAllowed(10_000, true, 39_999), false)
  assert.equal(quotaRefreshAllowed(10_000, true, 40_000), true)
  assert.equal(quotaRefreshAllowed(39_999, false, 40_000), true)
})

test('calculates elapsed quota periods from their reset times', () => {
  const now = Date.UTC(2030, 0, 1, 12)
  assert.equal(quotaPeriodProgress('5h', now + 2.5 * 60 * 60 * 1000, now), 50)
  assert.equal(quotaPeriodProgress('7d', now + 3.5 * 24 * 60 * 60 * 1000, now), 50)
  assert.equal(quotaPeriodProgress('session', now + 2.5 * 60 * 60 * 1000, now), 50)
  assert.equal(quotaPeriodProgress('weekly', now + 3.5 * 24 * 60 * 60 * 1000, now), 50)
  assert.equal(quotaPeriodProgress('session', now + 6 * 60 * 60 * 1000, now), 0)
  assert.equal(quotaPeriodProgress('weekly', now - 1, now), 100)
  assert.equal(quotaPeriodProgress('web-searches', now, now), undefined)
  assert.equal(quotaPeriodProgress('session', undefined, now), undefined)
})

test('rates quota usage against period progress with early-window grace', () => {
  assert.deepEqual(quotaUsagePaceBands(50), { onTrackLimit: 45, cautionLimit: 60 })
  assert.equal(quotaUsagePace(15, 0), 'on-track')
  assert.equal(quotaUsagePace(16, 0), 'caution')
  assert.equal(quotaUsagePace(41, 0), 'high')
  assert.equal(quotaUsagePace(45, 50), 'on-track')
  assert.equal(quotaUsagePace(55, 50), 'caution')
  assert.equal(quotaUsagePace(61, 50), 'high')
})

test('normalizes Qwen Token Plan windows from the personal usage response', () => {
  // Percentages arrive as fractions of 1.0 consumed; reset times are epoch ms.
  assert.deepEqual(
    parseQwenUsage({
      per5HourPercentage: 0.0105,
      per5HourResetTime: 1_784_479_200_000,
      per1WeekPercentage: 0.003,
      per1WeekResetTime: 1_785_066_000_000,
    }),
    [
      { period: '5h', usedPercent: 1.05, resetsAt: 1_784_479_200_000 },
      { period: '7d', usedPercent: 0.3, resetsAt: 1_785_066_000_000 },
    ],
  )
  // A monthly window and a missing percentage are handled without inventing data.
  assert.deepEqual(
    parseQwenUsage({ per1MonthPercentage: 1, per1MonthResetTime: 1_800_000_000_000 }),
    [{ period: 'monthly', usedPercent: 100, resetsAt: 1_800_000_000_000 }],
  )
  assert.deepEqual(parseQwenUsage({ per5HourResetTime: 1_800_000_000_000 }), [])
  assert.deepEqual(parseQwenUsage({ per2DayPercentage: 0.5 }), [])
  assert.deepEqual(parseQwenUsage('nope'), [])
})

test('calculates elapsed monthly periods from reset times', () => {
  // A reset on the first of a month measures that calendar month.
  const resetsAt = Date.UTC(2030, 1, 1)
  assert.equal(monthlyPeriodProgress(resetsAt, Date.UTC(2030, 0, 16, 12)), 50)
  assert.equal(monthlyPeriodProgress(resetsAt, Date.UTC(2030, 0, 1)), 0)
  assert.equal(monthlyPeriodProgress(resetsAt, resetsAt), 100)
  assert.equal(monthlyPeriodProgress(undefined, resetsAt), undefined)
  // A mid-month reset anchors the period one month back at the same date.
  const midMonth = Date.UTC(2030, 1, 15)
  assert.equal(monthlyPeriodProgress(midMonth, Date.UTC(2030, 0, 30, 12)), 50)
  assert.equal(monthlyPeriodProgress(midMonth, Date.UTC(2030, 0, 15)), 0)
  assert.equal(monthlyPeriodProgress(midMonth, midMonth), 100)
  assert.equal(copilotPeriodProgress(resetsAt, Date.UTC(2030, 0, 16, 12)), 50)
  assert.equal(copilotPeriodProgress(resetsAt, Date.UTC(2030, 0, 1)), 0)
  assert.equal(copilotPeriodProgress(resetsAt, resetsAt), 100)
  assert.equal(copilotPeriodProgress(undefined, resetsAt), undefined)
})

test('lays out Z.AI peak pricing across the local day', () => {
  // 2030-01-01 is a Tuesday, so every window below falls on Singapore weekdays.
  const now = Date.UTC(2030, 0, 1, 12)
  const utc = glmPeakDay(now, 0)
  assert.equal(utc.nowFraction, 0.5)
  assert.deepEqual(utc.peakSegments, [{ start: 6 / 24, end: 10 / 24 }])

  const cet = glmPeakDay(now, 60)
  assert.equal(cet.nowFraction, 13 / 24)
  assert.deepEqual(cet.peakSegments, [{ start: 7 / 24, end: 11 / 24 }])

  // UTC-7 places local midnight inside the UTC block, splitting it across the day edges.
  const split = glmPeakDay(Date.UTC(2030, 0, 1, 15), -420)
  assert.deepEqual(split.peakSegments, [{ start: 0, end: 3 / 24 }, { start: 23 / 24, end: 1 }])
})

test('omits Z.AI peak pricing on Singapore weekend days', () => {
  // 2030-01-06 is a Sunday; no block applies in any timezone.
  const sundayUtc = glmPeakDay(Date.UTC(2030, 0, 6, 12), 0)
  assert.deepEqual(sundayUtc.peakSegments, [])
  // Local Saturday in UTC-7 would touch both the Saturday and Sunday blocks.
  const saturdayUtc7 = glmPeakDay(Date.UTC(2030, 0, 5, 20), -420)
  assert.deepEqual(saturdayUtc7.peakSegments, [])
  // Local Sunday evening in UTC-7 reaches Monday's Singapore block.
  const sundayUtc7 = glmPeakDay(Date.UTC(2030, 0, 6, 20), -420)
  assert.deepEqual(sundayUtc7.peakSegments, [{ start: 23 / 24, end: 1 }])
})

test('confirms the primary quota for the provider selected by the model', () => {
  const quotas = {
    openai: {
      data: [{ period: '7d' as const, remainingPercent: 20 }, {
        period: '5h' as const,
        remainingPercent: 74.6,
      }],
      stale: false,
    },
    anthropic: {
      data: [{
        kind: 'five-hour' as const,
        label: '5-hour limit',
        usedPercent: 18.4,
      }],
      stale: false,
    },
    copilot: { data: [{ name: 'Premium interactions', used: 75, limit: 300 }], stale: true },
    glm: {
      data: [
        { kind: 'session' as const, usedPercent: 30 },
        { kind: 'weekly' as const, usedPercent: 45 },
      ],
      stale: false,
    },
    qwen: {
      data: [
        { period: '5h' as const, usedPercent: 12.5, resetsAt: 1_800_000_000_000 },
        { period: '7d' as const, usedPercent: 34 },
      ],
      stale: false,
    },
    opencodeGo: {
      data: [
        { period: '7d' as const, usedPercent: 50 },
        { period: '5h' as const, usedPercent: 30 },
      ],
      stale: false,
    },
    openrouter: { data: [{ totalCredits: 110, totalUsage: 9.74 }], stale: true },
    plans: {},
    refreshing: false,
    sessionRequired: false,
  }

  assert.equal(quotaProviderForModel('openai-codex'), 'openai')
  assert.equal(quotaProviderForModel('github-copilot'), 'copilot')
  assert.equal(quotaProviderForModel('zai'), 'glm')
  assert.equal(quotaProviderForModel('anthropic'), 'anthropic')
  assert.equal(quotaProviderForModel('qwen-token-plan'), 'qwen')
  assert.equal(quotaProviderForModel('qwen-token-plan-cn'), 'qwen')
  assert.equal(quotaProviderForModel('qwen-token-plan-individual'), 'qwen')
  assert.equal(quotaProviderForModel('opencode-go'), 'opencodeGo')
  assert.equal(quotaProviderForModel('openrouter'), 'openrouter')
  const formattedPercent = new Intl.NumberFormat(navigator.language, { maximumFractionDigits: 1 })
  assert.deepEqual(railQuota(quotas, 'openai'), {
    label: `OpenAI Codex quota: ${formattedPercent.format(25.4)} % used`,
    stale: false,
    value: '25%',
  })
  assert.deepEqual(railQuota(quotas, 'anthropic'), {
    label: `Anthropic Claude quota: ${formattedPercent.format(18.4)} % used`,
    stale: false,
    value: '18%',
  })
  assert.deepEqual(railQuota(quotas, 'copilot'), {
    label: `GitHub Copilot quota: ${formattedPercent.format(25)} % used`,
    stale: true,
    value: '25%',
  })
  assert.deepEqual(railQuota(quotas, 'glm'), {
    label: `GLM (Z.AI) quota: 5-hour limit ${formattedPercent.format(30)} % used; Weekly limit ${
      formattedPercent.format(45)
    } % used`,
    secondaryValue: '7d 45%',
    stale: false,
    value: '5h 30%',
  })
  assert.deepEqual(railQuota(quotas, 'qwen'), {
    label: `Qwen Token Plan quota: ${formattedPercent.format(12.5)} % used`,
    stale: false,
    value: '13%',
  })
  assert.deepEqual(railQuota(quotas, 'opencodeGo'), {
    label: `OpenCode Go quota: ${formattedPercent.format(30)} % used`,
    stale: false,
    value: '30%',
  })
  const dollars = new Intl.NumberFormat(navigator.language, {
    style: 'currency',
    currency: 'USD',
    currencyDisplay: 'narrowSymbol',
  })
  assert.deepEqual(railQuota(quotas, 'openrouter'), {
    label: `OpenRouter credit: ${dollars.format(100.26)} left of ${dollars.format(110)}`,
    stale: true,
    value: '$100',
  })
})

test('extracts the console login URL from the Bailian CLI stderr', () => {
  const stderr = 'Open this login URL in a browser on this machine:\n'
    + 'https://modelstudio.console.alibabacloud.com/console-login?notice=127.0.0.1:45891?state=abc&needapikey=true\n'
    + 'Waiting up to 15 minutes for credentials.\n'
  assert.equal(
    parseConsoleLoginUrl(stderr),
    'https://modelstudio.console.alibabacloud.com/console-login?notice=127.0.0.1:45891?state=abc&needapikey=true',
  )
  assert.equal(parseConsoleLoginUrl('no url yet'), undefined)
})

test('reports idle login state before any start', () => {
  assert.deepEqual(new QwenLoginService().status(), { state: 'idle' })
})

test('confirms a reset from the extension’s normal refreshed quota report', async () => {
  let service: QuotaService
  const manager = {
    request: async (request: { command?: { message?: unknown } }) => {
      assert.equal(request.command?.message, '/livecraft-quotas-reset')
      setTimeout(() => {
        service.receiveManagerEvent(statusEvent({
          protocol: 'pi-livecraft.quotas',
          version: 1,
          refreshedAt: 200,
          openai: { ok: true, data: [], resets: { availableCount: 1 } },
          copilot: { ok: true, data: [] },
        }))
      }, 0)
      return { type: 'response', command: 'prompt', success: true }
    },
  } as unknown as ManagerClient
  service = new QuotaService(manager)
  service.receiveManagerEvent(statusEvent({
    protocol: 'pi-livecraft.quotas',
    version: 1,
    refreshedAt: 100,
    openai: { ok: true, data: [], resets: { availableCount: 2 } },
    copilot: { ok: true, data: [] },
  }))

  assert.deepEqual(await service.reset('session-id', 'openai'), { ok: true })
})

test('sends one minimal isolated request for each inactive provider', async () => {
  let service: QuotaService
  const requests: Array<{ action: string; modelProvider?: string; prompt?: string }> = []
  const manager = {
    request: async (request: { action: string; modelProvider?: string; prompt?: string }) => {
      requests.push(request)
      if (request.action === 'list') return [{ id: 'session-id', status: 'idle' }]
      if (request.action === 'command') {
        setTimeout(() => {
          service.receiveManagerEvent(statusEvent({
            protocol: 'pi-livecraft.quotas',
            version: 1,
            refreshedAt: 200,
            openai: { ok: true, data: [] },
            anthropic: { ok: true, data: [] },
            copilot: { ok: true, data: [] },
          }))
        }, 0)
      }
      return { success: true }
    },
  } as unknown as ManagerClient
  service = new QuotaService(manager, {
    readAutostartSetting: async () => ({ enabled: true, available: true, overridden: false }),
    writeAutostartSetting: async () => undefined,
    now: () => 60_000_000,
  })
  service.receiveManagerEvent(statusEvent({
    protocol: 'pi-livecraft.quotas',
    version: 1,
    refreshedAt: 100,
    openai: {
      ok: true,
      data: [{ period: '5h', remainingPercent: 100, started: false }],
    },
    anthropic: {
      ok: true,
      data: [{ kind: 'five-hour', label: '5-hour limit', usedPercent: 0, started: false }],
    },
    copilot: { ok: true, data: [] },
  }))

  await service.autostartInactivePeriods()
  await new Promise((resolve) => setTimeout(resolve, 0))
  const prompts = requests.filter((request) => request.action === 'run_prompt')
  assert.deepEqual(prompts.map((request) => request.modelProvider), ['openai-codex', 'anthropic'])
  assert.ok(prompts.every((request) => request.prompt === 'Reply with OK.'))
})

test('retains a stale provider snapshot when its next refresh fails', () => {
  const cache = new QuotaCache()
  cache.receiveManagerEvent(statusEvent({
    protocol: 'pi-livecraft.quotas',
    version: 1,
    refreshedAt: 100,
    openai: {
      ok: true,
      data: [{ period: '5h', remainingPercent: 80 }],
      resets: { availableCount: 1, nearestExpiry: 1_900_000_000_000 },
    },
    copilot: { ok: true, data: [] },
  }))
  cache.receiveManagerEvent(statusEvent({
    protocol: 'pi-livecraft.quotas',
    version: 1,
    refreshedAt: 200,
    openai: { ok: false, error: 'OpenAI indisponible' },
    copilot: { ok: true, data: [] },
  }))

  assert.deepEqual(cache.snapshot(false).openai, {
    data: [{ period: '5h', remainingPercent: 80 }],
    updatedAt: 100,
    stale: true,
    error: 'OpenAI indisponible',
    // Banked resets survive a failed refresh alongside the stale windows.
    resets: { availableCount: 1, nearestExpiry: 1_900_000_000_000 },
  })
})

test('replaces banked resets on each successful OpenAI refresh', () => {
  const cache = new QuotaCache()
  cache.receiveManagerEvent(statusEvent({
    protocol: 'pi-livecraft.quotas',
    version: 1,
    refreshedAt: 100,
    openai: {
      ok: true,
      data: [],
      resets: { availableCount: 1, nearestExpiry: 1_900_000_000_000 },
    },
    copilot: { ok: true, data: [] },
  }))
  cache.receiveManagerEvent(statusEvent({
    protocol: 'pi-livecraft.quotas',
    version: 1,
    refreshedAt: 200,
    openai: { ok: true, data: [], resets: { availableCount: 0 } },
    copilot: { ok: true, data: [] },
  }))

  assert.deepEqual(cache.snapshot(false).openai.resets, { availableCount: 0 })
})

test('carries Claude subscription windows through the quota snapshot', () => {
  const cache = new QuotaCache()
  cache.receiveManagerEvent(statusEvent({
    protocol: 'pi-livecraft.quotas',
    version: 1,
    refreshedAt: 250,
    openai: { ok: true, data: [] },
    anthropic: {
      ok: true,
      data: [{
        kind: 'five-hour',
        label: '5-hour limit',
        usedPercent: 12.5,
        resetsAt: 1_800_000_000_000,
      }],
      resets: {
        availableCount: 2,
        nearestExpiry: 1_900_000_000_000,
        grants: [{ label: 'Full reset', expiresAt: 1_900_000_000_000 }],
      },
      credits: { enabled: false, used: 0, currency: 'USD' },
    },
    copilot: { ok: true, data: [] },
  }))

  assert.deepEqual(cache.snapshot(false).anthropic, {
    data: [{
      kind: 'five-hour',
      label: '5-hour limit',
      usedPercent: 12.5,
      resetsAt: 1_800_000_000_000,
    }],
    resets: {
      availableCount: 2,
      nearestExpiry: 1_900_000_000_000,
      grants: [{ label: 'Full reset', expiresAt: 1_900_000_000_000 }],
    },
    credits: { enabled: false, used: 0, currency: 'USD' },
    updatedAt: 250,
    stale: false,
  })
})

test('carries Z.AI reset cards through the GLM snapshot', () => {
  const cache = new QuotaCache()
  cache.receiveManagerEvent(statusEvent({
    protocol: 'pi-livecraft.quotas',
    version: 1,
    refreshedAt: 100,
    openai: { ok: true, data: [] },
    copilot: { ok: true, data: [] },
    glm: {
      ok: true,
      data: [{ kind: 'weekly', usedPercent: 42 }],
      resets: { fiveHour: { availableCount: 0 }, week: { availableCount: 1 } },
    },
  }))
  // A failing GLM refresh keeps the cards alongside the stale windows.
  cache.receiveManagerEvent(statusEvent({
    protocol: 'pi-livecraft.quotas',
    version: 1,
    refreshedAt: 200,
    openai: { ok: true, data: [] },
    copilot: { ok: true, data: [] },
    glm: { ok: false, error: 'Z.AI indisponible' },
  }))

  assert.deepEqual(cache.snapshot(false).glm.resets, {
    fiveHour: { availableCount: 0 },
    week: { availableCount: 1 },
  })
})

test('shows why Z.AI reset cards could not be read beside valid windows', () => {
  const cache = new QuotaCache()
  cache.receiveManagerEvent(statusEvent({
    protocol: 'pi-livecraft.quotas',
    version: 1,
    refreshedAt: 100,
    openai: { ok: true, data: [] },
    copilot: { ok: true, data: [] },
    glm: {
      ok: true,
      data: [{ kind: 'weekly', usedPercent: 42 }],
      resetsError: 'The OS keyring holding the ZCode sign-in key is unavailable to Pi.',
    },
  }))
  assert.equal(cache.snapshot(false).glm.error, undefined)
  assert.match(cache.snapshot(false).glm.resetsError ?? '', /OS keyring/)

  // A failing GLM refresh keeps the explanation with the stale windows.
  cache.receiveManagerEvent(statusEvent({
    protocol: 'pi-livecraft.quotas',
    version: 1,
    refreshedAt: 200,
    openai: { ok: true, data: [] },
    copilot: { ok: true, data: [] },
    glm: { ok: false, error: 'Z.AI indisponible' },
  }))
  assert.match(cache.snapshot(false).glm.resetsError ?? '', /OS keyring/)

  // The next reading that succeeds without a complaint clears it.
  cache.receiveManagerEvent(statusEvent({
    protocol: 'pi-livecraft.quotas',
    version: 1,
    refreshedAt: 300,
    openai: { ok: true, data: [] },
    copilot: { ok: true, data: [] },
    glm: { ok: true, data: [{ kind: 'weekly', usedPercent: 42 }] },
  }))
  assert.equal(cache.snapshot(false).glm.resetsError, undefined)
  // Non-string noise is dropped rather than shown.
  cache.receiveManagerEvent(statusEvent({
    protocol: 'pi-livecraft.quotas',
    version: 1,
    refreshedAt: 400,
    openai: { ok: true, data: [] },
    copilot: { ok: true, data: [] },
    glm: { ok: true, data: [{ kind: 'weekly', usedPercent: 42 }], resetsError: 7 },
  }))
  assert.equal(cache.snapshot(false).glm.resetsError, undefined)
})

test('parses the GLM quota report alongside OpenAI and Copilot', () => {
  const cache = new QuotaCache()
  cache.receiveManagerEvent(statusEvent({
    protocol: 'pi-livecraft.quotas',
    version: 1,
    refreshedAt: 300,
    openai: { ok: true, data: [] },
    copilot: { ok: true, data: [] },
    glm: {
      ok: true,
      data: [
        { kind: 'session', usedPercent: 30, resetsAt: 1_800_000_000_000 },
        { kind: 'web-searches', used: 5, limit: 50 },
      ],
    },
  }))

  assert.deepEqual(cache.snapshot(false).glm, {
    data: [
      { kind: 'session', usedPercent: 30, resetsAt: 1_800_000_000_000 },
      { kind: 'web-searches', used: 5, limit: 50 },
    ],
    updatedAt: 300,
    stale: false,
  })
})

test('parses the Qwen quota report alongside OpenAI and Copilot', () => {
  const cache = new QuotaCache()
  cache.receiveManagerEvent(statusEvent({
    protocol: 'pi-livecraft.quotas',
    version: 1,
    refreshedAt: 400,
    openai: { ok: true, data: [] },
    copilot: { ok: true, data: [] },
    qwen: {
      ok: true,
      data: [
        { period: '5h', usedPercent: 1.05, resetsAt: 1_784_479_200_000 },
        { period: '7d', usedPercent: 0.3 },
      ],
    },
  }))

  assert.deepEqual(cache.snapshot(false).qwen, {
    data: [
      { period: '5h', usedPercent: 1.05, resetsAt: 1_784_479_200_000 },
      { period: '7d', usedPercent: 0.3 },
    ],
    updatedAt: 400,
    stale: false,
  })

  // A failed refresh keeps the last valid Qwen reading but marks it stale.
  cache.receiveManagerEvent(statusEvent({
    protocol: 'pi-livecraft.quotas',
    version: 1,
    refreshedAt: 500,
    openai: { ok: true, data: [] },
    copilot: { ok: true, data: [] },
    qwen: { ok: false, error: 'Qwen gateway timed out.' },
  }))
  assert.deepEqual(cache.snapshot(false).qwen, {
    data: [{ period: '5h', usedPercent: 1.05, resetsAt: 1_784_479_200_000 }, {
      period: '7d',
      usedPercent: 0.3,
    }],
    updatedAt: 400,
    stale: true,
    error: 'Qwen gateway timed out.',
  })
})

test('reads the documented OpenCode Go usage meters', () => {
  assert.deepEqual(
    parseOpenCodeGoUsage({
      usage: {
        rolling: { status: 'ok', percent: 30, resetsAt: '2026-11-21T15:00:00.000Z' },
        weekly: { status: 'rate-limited', percent: 100, resetsAt: '2026-11-23T00:00:00.000Z' },
        monthly: { status: 'ok', percent: 50, resetsAt: '2026-12-01T00:00:00.000Z' },
      },
    }),
    [
      { period: '5h', usedPercent: 30, resetsAt: Date.parse('2026-11-21T15:00:00.000Z') },
      {
        period: '7d',
        usedPercent: 100,
        resetsAt: Date.parse('2026-11-23T00:00:00.000Z'),
        limited: true,
      },
      { period: 'monthly', usedPercent: 50, resetsAt: Date.parse('2026-12-01T00:00:00.000Z') },
    ],
  )
  // A meter without a numeric percent is left out rather than read as zero.
  assert.deepEqual(parseOpenCodeGoUsage({ usage: { rolling: { status: 'ok' } } }), [])
  assert.deepEqual(parseOpenCodeGoUsage({ error: { type: 'AuthError' } }), [])
})

test('reads OpenRouter credit totals and the key spend periods', () => {
  assert.deepEqual(
    parseOpenRouterCredits(
      { data: { total_credits: 110, total_usage: 9.735970684 } },
      {
        data: {
          usage_daily: 0,
          usage_weekly: 0.5,
          usage_monthly: 1.645e-05,
          limit: null,
          limit_remaining: null,
        },
      },
    ),
    [{
      totalCredits: 110,
      totalUsage: 9.735970684,
      usageDaily: 0,
      usageWeekly: 0.5,
      usageMonthly: 1.645e-05,
    }],
  )
  // Without the key read the credit totals still stand; without totals there is no reading.
  assert.deepEqual(parseOpenRouterCredits({ data: { total_credits: 5, total_usage: 1 } }), [
    { totalCredits: 5, totalUsage: 1 },
  ])
  assert.deepEqual(parseOpenRouterCredits({ data: { total_credits: 5 } }), [])
  assert.deepEqual(parseOpenRouterCredits({ error: { code: 401 } }), [])
})

test('reads provider plans and keeps a known plan when a later read omits it', () => {
  assert.deepEqual(
    parseQuotaPlans({
      openai: { id: 'plus' },
      anthropic: { id: 'claude_pro', detail: 'active' },
      copilot: { id: 'individual_pro', detail: 'plus_yearly_subscriber_quota' },
      glm: { id: 'pro', detail: '<b>' },
      other: { id: 'x' },
    }),
    {
      openai: { id: 'plus' },
      anthropic: { id: 'claude_pro', detail: 'active' },
      copilot: { id: 'individual_pro', detail: 'plus_yearly_subscriber_quota' },
      glm: { id: 'pro' },
    },
  )
  assert.equal(parseQuotaPlans({ openai: { id: 'has space' } }), undefined)

  const cache = new QuotaCache()
  const report = (refreshedAt: number, plans?: unknown) =>
    statusEvent({
      protocol: 'pi-livecraft.quotas',
      version: 1,
      refreshedAt,
      openai: { ok: true, data: [] },
      copilot: { ok: true, data: [] },
      ...(plans ? { plans } : {}),
    })
  cache.receiveManagerEvent(report(1, { openai: { id: 'plus' }, glm: { id: 'pro' } }))
  cache.receiveManagerEvent(report(2, { glm: { id: 'max' } }))
  cache.receiveManagerEvent(report(3))
  assert.deepEqual(cache.snapshot(false).plans, { openai: { id: 'plus' }, glm: { id: 'max' } })
})

test('carries OpenCode Go meters through the quota snapshot and keeps them when stale', () => {
  const cache = new QuotaCache()
  const report = (refreshedAt: number, opencodeGo: unknown) =>
    statusEvent({
      protocol: 'pi-livecraft.quotas',
      version: 1,
      refreshedAt,
      openai: { ok: true, data: [] },
      copilot: { ok: true, data: [] },
      opencodeGo,
    })
  cache.receiveManagerEvent(report(400, {
    ok: true,
    data: [{ period: '5h', usedPercent: 130, resetsAt: 1_784_479_200_000, limited: true }],
  }))
  assert.deepEqual(cache.snapshot(false).opencodeGo, {
    data: [{ period: '5h', usedPercent: 100, resetsAt: 1_784_479_200_000, limited: true }],
    updatedAt: 400,
    stale: false,
  })
  cache.receiveManagerEvent(report(500, { ok: false, error: 'Unable to fetch OpenCode Go usage.' }))
  assert.equal(cache.snapshot(false).opencodeGo.stale, true)
  assert.equal(cache.snapshot(false).opencodeGo.data.length, 1)
})

test('keeps older reports that omit Anthropic and GLM sections', () => {
  const cache = new QuotaCache()
  cache.receiveManagerEvent(statusEvent({
    protocol: 'pi-livecraft.quotas',
    version: 1,
    refreshedAt: 100,
    openai: { ok: true, data: [{ period: '5h', remainingPercent: 80 }] },
    copilot: { ok: true, data: [] },
  }))

  assert.deepEqual(cache.snapshot(false).anthropic, { data: [], stale: false })
  assert.deepEqual(cache.snapshot(false).glm, { data: [], stale: false })
  assert.equal(cache.snapshot(false).openai.data[0].remainingPercent, 80)
})

/** A `bl` process that answers with fixed output; records the command it was asked to run. */
function fakeBailianCli(outcome: {
  stdout?: string
  stderr?: string
  code?: number | null
  error?: NodeJS.ErrnoException
}): { calls: string[][]; spawnCli: typeof spawn } {
  const calls: string[][] = []
  const spawnCli = ((command: string, args: string[]) => {
    calls.push([command, ...args])
    const child = Object.assign(new EventEmitter(), {
      stdout: new EventEmitter(),
      stderr: new EventEmitter(),
      kill: () => undefined,
    })
    queueMicrotask(() => {
      if (outcome.error) return void child.emit('error', outcome.error)
      if (outcome.stdout) child.stdout.emit('data', Buffer.from(outcome.stdout))
      if (outcome.stderr) child.stderr.emit('data', Buffer.from(outcome.stderr))
      child.emit('close', outcome.code ?? 0)
    })
    return child
  }) as unknown as typeof spawn
  return { calls, spawnCli }
}

test('reads Token Plan usage through the Bailian CLI and classifies its outcome', async () => {
  const usage = fakeBailianCli({
    stdout: JSON.stringify({
      per5HourPercentage: 0.0105,
      per5HourResetTime: 1_784_479_200_000,
      hasQuotaData: true,
    }),
  })
  assert.deepEqual(await readQwenTokenPlanUsage(usage.spawnCli), {
    kind: 'usage',
    data: [{ period: '5h', usedPercent: 1.05, resetsAt: 1_784_479_200_000 }],
  })
  assert.deepEqual(usage.calls, [['bl', 'usage', 'token-plan', '--output', 'json']])

  // A session the CLI cannot renew, and a missing CLI, both keep the widget's sign-in prompt.
  assert.deepEqual(
    await readQwenTokenPlanUsage(
      fakeBailianCli({
        stderr: '{"error":{"code":3,"message":"Console session is not logged in or has expired."}}',
        code: 3,
      })
        .spawnCli,
    ),
    { kind: 'sign-in' },
  )
  assert.deepEqual(
    await readQwenTokenPlanUsage(
      fakeBailianCli({
        error: Object.assign(new Error('spawn bl ENOENT'), { code: 'ENOENT' }),
      })
        .spawnCli,
    ),
    { kind: 'sign-in' },
  )

  // Other failures carry the CLI's own message, and an empty reading is not passed off as usage.
  assert.deepEqual(
    await readQwenTokenPlanUsage(
      fakeBailianCli({
        stdout: '{"error":{"code":1,"message":"Console CLI gateway failed: HTTP 500"}}',
        code: 1,
      })
        .spawnCli,
    ),
    {
      kind: 'error',
      error:
        'The Bailian CLI could not read Token Plan usage: Console CLI gateway failed: HTTP 500',
    },
  )
  assert.deepEqual(
    await readQwenTokenPlanUsage(fakeBailianCli({ stdout: '{"hasQuotaData":false}' }).spawnCli),
    { kind: 'error', error: 'The Bailian CLI returned no Token Plan usage.' },
  )
})

test('renews an expired Qwen console session through the Bailian CLI', async () => {
  let now = 1_000_000
  const answers: QwenCliUsage[] = []
  let runs = 0
  const manager = {
    request: async (request: { action: string }) =>
      request.action === 'list' ? [] : { success: true },
  } as unknown as ManagerClient
  const service = new QuotaService(manager, {
    readAutostartSetting: async () => ({ enabled: false, available: false, overridden: false }),
    readQwenCliUsage: async () => {
      runs += 1
      return answers.shift() ?? { kind: 'sign-in' }
    },
    now: () => now,
  })
  const expiredReport = () =>
    statusEvent({
      protocol: 'pi-livecraft.quotas',
      version: 1,
      refreshedAt: now,
      openai: { ok: true, data: [] },
      copilot: { ok: true, data: [] },
      qwen: { ok: false, error: qwenConsoleSessionExpired },
    })
  const settle = () => new Promise((resolve) => setTimeout(resolve, 0))

  answers.push({
    kind: 'usage',
    data: [{ period: '5h', usedPercent: 1.05, resetsAt: 1_784_479_200_000 }],
  })
  service.receiveManagerEvent(expiredReport())
  await settle()
  assert.equal(runs, 1)
  assert.deepEqual((await service.snapshot()).qwen, {
    data: [{ period: '5h', usedPercent: 1.05, resetsAt: 1_784_479_200_000 }],
    updatedAt: now,
    stale: false,
  })

  // The extension keeps reporting the lapsed session: the CLI answer stays and no run repeats.
  now += 30_000
  service.receiveManagerEvent(expiredReport())
  await settle()
  assert.equal(runs, 1)
  assert.equal((await service.snapshot()).qwen.error, undefined)
  assert.equal((await service.snapshot()).qwen.updatedAt, 1_000_000)

  // Five minutes later the CLI reads again; a failure replaces the reading with its message.
  answers.push({
    kind: 'error',
    error: 'The Bailian CLI timed out while reading Token Plan usage.',
  })
  now += 5 * 60_000
  service.receiveManagerEvent(expiredReport())
  await settle()
  assert.equal(runs, 2)
  assert.equal(
    (await service.snapshot()).qwen.error,
    'The Bailian CLI timed out while reading Token Plan usage.',
  )
  now += 30_000
  service.receiveManagerEvent(expiredReport())
  await settle()
  assert.equal(
    (await service.snapshot()).qwen.error,
    'The Bailian CLI timed out while reading Token Plan usage.',
  )

  // Without a renewable profile the CLI cannot help and the extension's prompt stays.
  answers.push({ kind: 'sign-in' })
  now += 5 * 60_000
  service.receiveManagerEvent(expiredReport())
  await settle()
  assert.equal(runs, 3)
  assert.equal((await service.snapshot()).qwen.error, qwenConsoleSessionExpired)
})

test('leaves the Qwen card alone unless the extension reports a sign-in problem', async () => {
  let runs = 0
  const manager = {
    request: async (request: { action: string }) =>
      request.action === 'list' ? [] : { success: true },
  } as unknown as ManagerClient
  const service = new QuotaService(manager, {
    readAutostartSetting: async () => ({ enabled: false, available: false, overridden: false }),
    readQwenCliUsage: async () => {
      runs += 1
      return { kind: 'sign-in' }
    },
  })
  const settle = () => new Promise((resolve) => setTimeout(resolve, 0))
  // A missing session counts as a sign-in problem the CLI may be able to solve.
  service.receiveManagerEvent(statusEvent({
    protocol: 'pi-livecraft.quotas',
    version: 1,
    refreshedAt: 1,
    openai: { ok: true, data: [] },
    copilot: { ok: true, data: [] },
    qwen: { ok: false, error: qwenSignInRequired },
  }))
  await settle()
  assert.equal(runs, 1)
  // Any other Qwen failure is the extension's to report.
  service.receiveManagerEvent(statusEvent({
    protocol: 'pi-livecraft.quotas',
    version: 1,
    refreshedAt: 2,
    openai: { ok: true, data: [] },
    copilot: { ok: true, data: [] },
    qwen: { ok: false, error: 'Unable to fetch Qwen Token Plan quotas. (HTTP 500)' },
  }))
  await settle()
  assert.equal(runs, 1)
  assert.equal(
    (await service.snapshot()).qwen.error,
    'Unable to fetch Qwen Token Plan quotas. (HTTP 500)',
  )
})

function statusEvent(report: unknown): ManagerEvent {
  return {
    kind: 'event',
    event: 'pi',
    sessionId: '',
    data: {
      type: 'extension_ui_request',
      method: 'setStatus',
      statusKey: 'pi-livecraft.quotas',
      statusText: JSON.stringify(report),
    },
  }
}
