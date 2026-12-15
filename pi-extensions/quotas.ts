import type { ExtensionAPI, ExtensionContext } from '@earendil-works/pi-coding-agent'
import { readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { isObject } from '../shared/is-object.ts'
import { QUOTA_SETTINGS } from '../shared/quota-autostart.ts'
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
  parseQwenUsage,
  quotaPlan,
  qwenConsoleSessionExpired,
  qwenSignInRequired,
} from '../shared/quota-parsers.ts'
import { quotaRefreshAllowed } from '../shared/quota-refresh.ts'
import type {
  AnthropicQuotaReport,
  BasaltQuotaReport,
  BasaltSamplingDefaults,
  BasaltServerStatus,
  CopilotQuotaWindow,
  GlmQuotaReport,
  GlmQuotaResets,
  OpenAiQuotaReport,
  OpenCodeGoQuotaWindow,
  OpenRouterQuotaReading,
  QuotaPlan,
  QuotaPlans,
  QuotaProviderReport,
  QuotaReport,
  QwenQuotaWindow,
} from '../shared/types.ts'
import {
  basaltRequest,
  connectionFromContext,
  parseSamplingDefaults,
  parseServerStatus,
  type BasaltConnection,
} from './basalt/client.ts'
import { publishExtensionSettings } from './extension-settings-store.ts'
import { readZcodeCredential, type ZcodeCredential } from './zcode-credential-store.ts'

const statusKey = 'pi-livecraft.quotas'
const timeoutMs = 15_000

/** Registers a silent RPC command that publishes only normalized quotas to Pi Livecraft. */
export default function registerQuotas(pi: ExtensionAPI): void {
  let lastRefreshAt = 0
  let lastReport: QuotaReport | undefined
  let pendingRefresh: Promise<void> | undefined

  /** Deduplicates requests and spaces automatic snapshots without limiting manual clicks. */
  function refresh(ctx: ExtensionContext, automatic: boolean): Promise<void> {
    const now = Date.now()
    if (!quotaRefreshAllowed(lastRefreshAt, automatic, now)) {
      if (lastReport) ctx.ui.setStatus(statusKey, JSON.stringify(lastReport))
      return Promise.resolve()
    }
    lastRefreshAt = now
    pendingRefresh ??= publishQuotaReport(ctx)
      .then((report) => {
        lastReport = report
      })
      .finally(() => {
        pendingRefresh = undefined
      })
    return pendingRefresh
  }

  pi.on('session_start', async (_event, ctx) => {
    await publishExtensionSettings({
      ...QUOTA_SETTINGS,
      sourcePath: fileURLToPath(import.meta.url),
    })
    void refresh(ctx, true)
  })
  pi.registerCommand('livecraft-quotas', {
    description: 'Refresh Pi Livecraft quotas',
    handler: async (args, ctx) => refresh(ctx, args.trim() === 'auto'),
  })
  pi.registerCommand('livecraft-quotas-reset', {
    description: 'Redeem one banked OpenAI Codex or Z.AI reset card',
    handler: async (args, ctx) => {
      const result = args.trim() === ''
        ? await consumeOpenAiReset(ctx)
        : await consumeGlmReset(args.trim())
      lastRefreshAt = 0
      await refresh(ctx, false)
      return result
    },
  })
}

async function publishQuotaReport(ctx: ExtensionContext): Promise<QuotaReport> {
  // Readers add the plan found in a response they already fetch; Anthropic adds one profile read.
  const plans: QuotaPlans = {}
  const [openai, anthropic, copilot, glm, qwen, opencodeGo, openrouter, basalt] = await Promise
    .all([
      fetchOpenAiQuotas(ctx, plans),
      fetchAnthropicQuotas(ctx, plans),
      fetchCopilotQuotas(ctx, plans),
      fetchGlmQuotas(ctx, plans),
      fetchQwenQuotas(),
      fetchOpenCodeGoQuotas(ctx),
      fetchOpenRouterCredits(ctx),
      fetchBasaltStatus(ctx),
    ])
  const report: QuotaReport = {
    protocol: 'pi-livecraft.quotas',
    version: 1,
    refreshedAt: Date.now(),
    openai,
    anthropic,
    copilot,
    glm,
    qwen,
    opencodeGo,
    openrouter,
    ...(Object.keys(plans).length > 0 ? { plans } : {}),
    ...(basalt ? { basalt } : {}),
  }
  ctx.ui.setStatus(statusKey, JSON.stringify(report))
  return report
}

/** Resolves OAuth through Pi before calling the Codex usage endpoint. */
async function fetchOpenAiQuotas(
  ctx: ExtensionContext,
  plans: QuotaPlans,
): Promise<OpenAiQuotaReport> {
  try {
    const credential = await openAiCredential(ctx)
    if (!credential) return failure('OpenAI Codex connection is unavailable in Pi.')
    const data = await fetchJson('https://chatgpt.com/backend-api/wham/usage', credential.headers)
    const plan = quotaPlan(isObject(data) ? data.plan_type : undefined)
    if (plan) plans.openai = plan
    // The credits endpoint is the authoritative reset source; the usage summary
    // field is not returned for every client, so it only serves as a fallback.
    const detail = await fetchJson(
      'https://chatgpt.com/backend-api/wham/rate-limit-reset-credits',
      credential.headers,
    )
      .catch(() => undefined)
    const resets = parseOpenAiResetSummary(detail) ?? parseOpenAiResets(data)
    return {
      ok: true,
      data: parseOpenAiUsage(data),
      ...(resets ? { resets } : {}),
    }
  } catch (error) {
    return failure(fetchError(error, 'Unable to fetch OpenAI quotas.'))
  }
}

/** Last sampling defaults per Basalt model: `/props` refuses the read while that model loads. */
const basaltSamplingDefaults = new Map<string, BasaltSamplingDefaults>()

/**
 * Sampling defaults for every model the server knows, keyed by id. `/props` answers for
 * unloaded models too, so the report stays system-wide: callers pick the model they need.
 * A failed read keeps that model's last known values, e.g. while it loads.
 */
async function readSamplingDefaults(
  server: BasaltConnection,
  models: readonly string[],
): Promise<Record<string, BasaltSamplingDefaults> | undefined> {
  const entries = await Promise.all(models.map(async (id) => {
    const defaults = await basaltRequest(server, `/props?model=${encodeURIComponent(id)}`)
      .then((props) => {
        const parsed = parseSamplingDefaults(props)
        if (parsed) basaltSamplingDefaults.set(id, parsed)
        return parsed
      })
      .catch(() => basaltSamplingDefaults.get(id))
    return defaults ? ([id, defaults] as const) : undefined
  }))
  const byModel = Object.fromEntries(
    entries.filter((entry) => entry !== undefined) as [string, BasaltSamplingDefaults][],
  )
  return Object.keys(byModel).length ? byModel : undefined
}

/** Models worth reading sampling defaults for: every configured one, plus a swap target. */
function samplingDefaultModels(status: BasaltServerStatus): string[] {
  const ids = new Set(status.models.map((model) => model.id))
  if (status.model) ids.add(status.model)
  if (status.swap?.to) ids.add(status.swap.to)
  return [...ids]
}

/** Reads the self-hosted Basalt server's state; undefined when no Basalt provider is configured. */
async function fetchBasaltStatus(ctx: ExtensionContext): Promise<BasaltQuotaReport | undefined> {
  const server = await connectionFromContext(ctx)
  if (!server) return undefined
  try {
    const status = parseServerStatus(await basaltRequest(server, '/v1/status'))
    const samplingDefaultsByModel = status
      ? await readSamplingDefaults(server, samplingDefaultModels(status))
      : undefined
    return status
      ? {
        ok: true,
        data: [{
          ...status,
          ...(samplingDefaultsByModel ? { samplingDefaultsByModel } : {}),
        }],
        statusUrl: server.statusUrl,
      }
      : { ok: false, error: 'The server did not answer as Basalt.', statusUrl: server.statusUrl }
  } catch (error) {
    const message = error instanceof Error && error.name === 'TimeoutError'
      ? 'The Basalt server did not answer in time.'
      : `The Basalt server is unreachable${error instanceof Error ? ` (${error.message})` : ''}.`
    return { ok: false, error: message.slice(0, 300), statusUrl: server.statusUrl }
  }
}

interface OpenAiCredential {
  accountId: string
  headers: Record<string, string>
}

/** Resolves the ChatGPT OAuth pair used by every Codex WHAM endpoint. */
async function openAiCredential(ctx: ExtensionContext): Promise<OpenAiCredential | undefined> {
  const auth = await ctx.modelRegistry.getProviderAuth('openai-codex')
  const credential = await readCredential(ctx, 'openai-codex')
  const token = auth?.auth.apiKey
  const accountId = stringField(credential, 'accountId')
  if (!token || !accountId) return undefined
  return {
    accountId,
    headers: {
      Authorization: `Bearer ${token}`,
      'ChatGPT-Account-Id': accountId,
      Accept: 'application/json',
      Origin: 'https://chatgpt.com',
      Referer: 'https://chatgpt.com/',
    },
  }
}

/**
 * Redeems the soonest-expiring available banked reset. The consume endpoint is
 * undocumented and irreversible, so one request is made with a fresh idempotency
 * key and no automatic retry; the caller refreshes afterwards either way.
 */
async function consumeOpenAiReset(ctx: ExtensionContext): Promise<string> {
  try {
    const credential = await openAiCredential(ctx)
    if (!credential) return 'error: OpenAI Codex connection is unavailable in Pi.'
    const detail = await fetchJson(
      'https://chatgpt.com/backend-api/wham/rate-limit-reset-credits',
      credential.headers,
    )
    const credits = parseOpenAiResetCredits(detail).sort(
      (left, right) => (left.expiresAt ?? Infinity) - (right.expiresAt ?? Infinity),
    )
    const credit = credits[0]
    if (!credit) return 'no_credit'
    const response = await fetchJson(
      'https://chatgpt.com/backend-api/wham/rate-limit-reset-credits/consume',
      {
        ...credential.headers,
        'Content-Type': 'application/json',
      },
      {
        method: 'POST',
        body: JSON.stringify({ credit_id: credit.id, redeem_request_id: crypto.randomUUID() }),
      },
    )
    const code = stringField(response, 'code')
    if (code === 'reset' || code === 'already_redeemed') return 'ok'
    if (code === 'no_credit') return 'no_credit'
    if (code === 'nothing_to_reset') return 'nothing_to_reset'
    return `error: Unexpected response from the reset endpoint${code ? ` (${code})` : ''}.`
  } catch (error) {
    return `error: ${fetchError(error, 'Unable to redeem the banked reset.')}`
  }
}

/**
 * Reads Claude subscription windows, banked limit resets, and usage credits with
 * Pi's resolved Anthropic OAuth token. The `cedar_ember` flag opts into the
 * reset-credit object and the model-scoped entries of the generic limits array.
 * The reset-credit object is additionally gated on a Claude Code-style
 * User-Agent at or above a minimum version: with a plain or older client UA the
 * service answers `ineligible_reason: "cli_version"` and hides every grant,
 * while 2.2.0 is the lowest version observed to return them. The UA therefore
 * states that floor, not the installed CLI version.
 */
async function fetchAnthropicQuotas(
  ctx: ExtensionContext,
  plans: QuotaPlans,
): Promise<AnthropicQuotaReport> {
  try {
    const auth = await ctx.modelRegistry.getProviderAuth('anthropic')
    const token = auth?.auth.apiKey
    if (!token) return failure('Claude Pro connection is unavailable in Pi.')
    const plan = await readAnthropicPlan(token)
    if (plan) plans.anthropic = plan
    const data = await fetchJson('https://api.anthropic.com/api/oauth/usage?cedar_ember=1', {
      Authorization: `Bearer ${token}`,
      Accept: 'application/json',
      'anthropic-version': '2023-06-01',
      'anthropic-beta': 'oauth-2025-04-20',
      'User-Agent': 'claude-cli/2.2.0 (external, cli)',
    })
    const payload = isObject(data) ? data : undefined
    const resets = parseAnthropicResets(payload?.cedar_ember)
    const credits = parseAnthropicCredits(payload?.spend)
    return {
      ok: true,
      data: parseAnthropicUsage(data),
      ...(resets ? { resets } : {}),
      ...(credits ? { credits } : {}),
    }
  } catch (error) {
    return failure(fetchError(error, 'Unable to fetch Claude Pro quotas.'))
  }
}

/**
 * Reads OpenCode Go's documented usage meters with the Go API key Pi resolves for the
 * `opencode-go` provider. Without that key no request is made.
 */
async function fetchOpenCodeGoQuotas(
  ctx: ExtensionContext,
): Promise<QuotaProviderReport<OpenCodeGoQuotaWindow>> {
  try {
    const apiKey = await ctx.modelRegistry.getApiKeyForProvider('opencode-go')
    if (!apiKey) return failure('OpenCode Go connection is unavailable in Pi.')
    const data = await fetchJson('https://opencode.ai/inference/go/v1/usage', {
      Authorization: `Bearer ${apiKey}`,
      Accept: 'application/json',
    })
    return { ok: true, data: parseOpenCodeGoUsage(data) }
  } catch (error) {
    if (error instanceof Error && error.message === 'HTTP 403')
      return failure('This OpenCode key has no OpenCode Go subscription.')
    return failure(fetchError(error, 'Unable to fetch OpenCode Go usage.'))
  }
}

/**
 * Reads OpenRouter's account-wide prepaid credit and the spend of the key Pi holds for
 * `openrouter`. The credit read decides success; the key read only adds spend periods.
 */
async function fetchOpenRouterCredits(
  ctx: ExtensionContext,
): Promise<QuotaProviderReport<OpenRouterQuotaReading>> {
  try {
    const apiKey = await ctx.modelRegistry.getApiKeyForProvider('openrouter')
    if (!apiKey) return failure('OpenRouter connection is unavailable in Pi.')
    const headers = { Authorization: `Bearer ${apiKey}`, Accept: 'application/json' }
    const [credits, key] = await Promise.all([
      fetchJson('https://openrouter.ai/api/v1/credits', headers),
      fetchJson('https://openrouter.ai/api/v1/key', headers).catch(() => undefined),
    ])
    const data = parseOpenRouterCredits(credits, key)
    return data.length > 0
      ? { ok: true, data }
      : failure('OpenRouter returned no credit balance.')
  } catch (error) {
    return failure(fetchError(error, 'Unable to fetch OpenRouter credits.'))
  }
}

/** The Claude plan changes rarely, so the profile is read at most once an hour per process. */
const anthropicPlanTtlMs = 60 * 60_000
let anthropicPlan: { plan: QuotaPlan; token: string; at: number } | undefined

/**
 * Reads the Claude plan from the OAuth profile (`organization.organization_type`, such as
 * `claude_pro`, with `subscription_status` as detail). A failed read only omits the plan.
 */
async function readAnthropicPlan(token: string): Promise<QuotaPlan | undefined> {
  if (
    anthropicPlan && anthropicPlan.token === token
    && Date.now() - anthropicPlan.at < anthropicPlanTtlMs
  ) return anthropicPlan.plan
  try {
    const profile = await fetchJson('https://api.anthropic.com/api/oauth/profile', {
      Authorization: `Bearer ${token}`,
      Accept: 'application/json',
      'anthropic-beta': 'oauth-2025-04-20',
    })
    const organization = isObject(profile) && isObject(profile.organization)
      ? profile.organization
      : undefined
    const plan = quotaPlan(organization?.organization_type, organization?.subscription_status)
    anthropicPlan = plan ? { plan, token, at: Date.now() } : undefined
    return plan
  } catch {
    return anthropicPlan?.token === token ? anthropicPlan.plan : undefined
  }
}

/** Uses the GitHub OAuth token held by Pi, not the Copilot proxy token. */
async function fetchCopilotQuotas(
  ctx: ExtensionContext,
  plans: QuotaPlans,
): Promise<QuotaProviderReport<CopilotQuotaWindow>> {
  try {
    await ctx.modelRegistry.getProviderAuth('github-copilot')
    const credential = await readCredential(ctx, 'github-copilot')
    const token = stringField(credential, 'refresh')
    if (!token) return failure('GitHub Copilot connection is unavailable in Pi.')
    const data = await fetchJson('https://api.github.com/copilot_internal/user', {
      Authorization: `Bearer ${token}`,
      Accept: 'application/json',
      'User-Agent': 'GitHubCopilotChat/0.35.0',
      'Editor-Version': 'vscode/1.107.0',
      'Editor-Plugin-Version': 'copilot-chat/0.35.0',
      'Copilot-Integration-Id': 'vscode-chat',
    })
    const plan = isObject(data) ? quotaPlan(data.copilot_plan, data.access_type_sku) : undefined
    if (plan) plans.copilot = plan
    return { ok: true, data: parseCopilotUsage(data) }
  } catch (error) {
    return failure(fetchError(error, 'Unable to fetch Copilot quotas.'))
  }
}

/**
 * Reads the Z.AI (GLM) provider key and base URL, derives the usage host and Authorization scheme
 * from the base URL, then calls the Coding Plan `usage/quota/limit` endpoint. The base URL is
 * static provider config, so it comes from `getProvider`; the key is resolved via
 * `getApiKeyForProvider`, falling back to the stored credential when resolved auth is unavailable.
 * The China (open.bigmodel.cn) station authenticates with the raw key; z.ai uses `Bearer {key}`.
 */
async function fetchGlmQuotas(ctx: ExtensionContext, plans: QuotaPlans): Promise<GlmQuotaReport> {
  try {
    let apiKey = await ctx.modelRegistry.getApiKeyForProvider('zai')
    // env-key providers hold the usable key on the credential itself; read it directly when the
    // resolved auth is unavailable so a transient registry gap does not blank the reading.
    if (!apiKey) apiKey = stringField(await readCredential(ctx, 'zai'), 'key')
    const baseUrl = ctx.modelRegistry.getProvider('zai')?.baseUrl
    if (!apiKey) return failure('Z.AI (GLM) API key is unavailable in Pi.')
    if (!baseUrl) return failure('Z.AI (GLM) endpoint is unavailable in Pi.')
    const origin = new URL(baseUrl).origin
    const authorization = origin.includes('bigmodel.cn') ? apiKey : `Bearer ${apiKey}`
    const data = await fetchJson(`${origin}/api/monitor/usage/quota/limit`, {
      Authorization: authorization,
      Accept: 'application/json',
    })
    const businessError = glmBusinessError(data)
    if (businessError) return failure(businessError)
    const level = isObject(data) && isObject(data.data) ? data.data.level : undefined
    const plan = quotaPlan(level)
    if (plan) plans.glm = plan
    // Reset cards live in the ZCode account service behind its own credentials.
    const { resets, resetsError } = await readGlmResets()
    return {
      ok: true,
      data: parseGlmUsage(data),
      ...(resets ? { resets } : {}),
      ...(resetsError ? { resetsError } : {}),
    }
  } catch (error) {
    return failure(fetchError(error, 'Unable to fetch GLM quotas.'))
  }
}

const zcodeResetBase = 'https://zcode.z.ai/api/v1/coding-plan/reset'

/** Personal-plan usage API reached through the Bailian console gateway. */
const qwenUsageApi = 'zeldaHttp.apikeyMgr./tokenplan/personal/api/v2/usage'

const BAILIAN_GATEWAYS: Record<string, { csGateway: string; action: string }> = {
  'cn-beijing:domestic': {
    csGateway: 'bailian-cs.console.aliyun.com',
    action: 'BroadScopeAspnGateway',
  },
  'cn-beijing:international': {
    csGateway: 'bailian-cs.console.alibabacloud.com',
    action: 'BroadScopeAspnGateway',
  },
  'ap-southeast-1:domestic': {
    csGateway: 'modelstudio-cs.console.aliyun.com',
    action: 'IntlBroadScopeAspnGateway',
  },
  'ap-southeast-1:international': {
    csGateway: 'bailian-singapore-cs.alibabacloud.com',
    action: 'IntlBroadScopeAspnGateway',
  },
}

/**
 * Reads Qwen Token Plan usage windows. Quota data has no API-key endpoint, so
 * the reading uses the Bailian console session the official `bl` CLI stores in
 * `~/.bailian/config.json` and calls the same console gateway the CLI uses.
 */
async function fetchQwenQuotas(): Promise<QuotaProviderReport<QwenQuotaWindow>> {
  try {
    const credential = await readBailianConsoleCredential()
    if (!credential) {
      return failure(qwenSignInRequired)
    }
    if (!credential.region || !credential.site) {
      return failure('The stored Bailian console session is incomplete. Sign in again.')
    }
    const gateway = BAILIAN_GATEWAYS[`${credential.region}:${credential.site}`]
    if (!gateway) {
      return failure(`Unsupported Bailian console region "${credential.region}".`)
    }
    const params = JSON.stringify({
      Api: qwenUsageApi,
      V: '1.0',
      Data: {
        cornerstoneParam: {
          protocol: 'V2',
          console: 'ONE_CONSOLE',
          productCode: 'p_efm',
          switchUserType: 3,
          consoleSite: 'BAILIAN_ALIYUN',
        },
      },
    })
    const data = await fetchJson(
      `https://${gateway.csGateway}/cli/api.json?action=${gateway.action}`
        + `&product=sfm_bailian&api=${encodeURIComponent(qwenUsageApi)}`,
      {
        Accept: '*/*',
        Authorization: `Bearer ${credential.accessToken}`,
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      {
        method: 'POST',
        body: new URLSearchParams({ params, region: credential.region }).toString(),
      },
    )
    const error = qwenBusinessError(data)
    if (error) return failure(error)
    return { ok: true, data: parseQwenUsage(unwrapQwenUsage(data)) }
  } catch (error) {
    return failure(fetchError(error, 'Unable to fetch Qwen Token Plan quotas.'))
  }
}

interface BailianConsoleCredential {
  accessToken: string
  region?: string
  site?: string
}

/**
 * Reads the console token the Bailian CLI persists after `bl auth login
 * --console`, honoring its active config profile. All fields are stored in
 * plaintext by the CLI itself; tokens are never logged here.
 */
async function readBailianConsoleCredential(): Promise<BailianConsoleCredential | undefined> {
  const configDir = process.env.BAILIAN_CONFIG_DIR ?? join(homedir(), '.bailian')
  let stored: unknown
  try {
    stored = JSON.parse(await readFile(join(configDir, 'config.json'), 'utf-8'))
  } catch {
    return undefined
  }
  const config = object(stored)
  if (!config) return undefined
  const activeName = typeof config.active_config === 'string' ? config.active_config : undefined
  const profile = activeName ? object(config[activeName]) : undefined
  const root = profile ?? config
  const accessToken = stringField(root, 'access_token')
  if (!accessToken) return undefined
  return {
    accessToken,
    region: stringField(root, 'console_region'),
    site: stringField(root, 'console_site'),
  }
}

/**
 * Unwraps the DataV2 double-envelope the console gateway returns, mirroring the
 * Bailian CLI's `unwrapResponse` so payload shape stays in one place.
 */
function unwrapQwenUsage(result: unknown): unknown {
  const data = object(object(result)?.data)
  if (!data) return result
  const dataV2 = object(data.DataV2)
  if (dataV2) {
    const inner = object(dataV2.data)
    return object(inner?.data) ?? inner ?? dataV2
  }
  return object(data.data) ?? data
}

/** Surfaces gateway business failures, which arrive with an HTTP 200 envelope. */
function qwenBusinessError(value: unknown): string | undefined {
  const inner = object(object(value)?.data)
  if (!inner || inner.success !== false) return undefined
  const rawCode = inner.errorCode
  const code = rawCode === undefined || rawCode === null
    ? undefined
    : String(rawCode).trim() || undefined
  if (code?.includes('NotLogined')) return qwenConsoleSessionExpired
  return `The Qwen console gateway rejected the quota request${code ? `: ${code}` : ''}.`
}

/**
 * Reads the account's reset cards; both are absent when ZCode is not signed in on this machine.
 * Mirrors ZCode's refresh: after reading the cards, ask for a reset opportunity at most as often
 * as Z.AI allows and read the cards again when one is granted. An unreadable sign-in or a failed
 * request reports `resetsError` beside the windows instead of hiding the cards silently.
 */
async function readGlmResets(): Promise<{ resets?: GlmQuotaResets; resetsError?: string }> {
  let credential: ZcodeCredential | undefined
  try {
    credential = await readZcodeCredential()
  } catch (error) {
    return { resetsError: error instanceof Error ? error.message : String(error) }
  }
  if (!credential) return {}
  const readStatus = async () =>
    fetchJson(`${zcodeResetBase}/status`, { ...credential.headers, Accept: 'application/json' })
  try {
    let status = await readStatus()
    if (await requestGlmResetOpportunity(credential)) status = await readStatus()
    return { resets: parseGlmResets(status) }
  } catch (error) {
    return { resetsError: fetchError(error, 'Unable to read Z.AI reset cards.') }
  }
}

let glmOpportunityNextCheckAt = 0

/** Asks the account service to grant a reset card, as ZCode does on each of its refreshes. */
async function requestGlmResetOpportunity(credential: ZcodeCredential): Promise<boolean> {
  const now = Date.now()
  if (now < glmOpportunityNextCheckAt) return false
  try {
    const response = await fetchJson(`${zcodeResetBase}/opportunity`, {
      ...credential.headers,
      'Content-Type': 'application/json',
    }, {
      method: 'POST',
      body: JSON.stringify({ idempotency_key: crypto.randomUUID() }),
    })
    const outcome = parseGlmOpportunity(response)
    glmOpportunityNextCheckAt = glmOpportunityRetryAt(outcome ?? 'failed', now)
    return outcome?.granted === true
  } catch {
    glmOpportunityNextCheckAt = glmOpportunityRetryAt('failed', now)
    return false
  }
}

/**
 * Redeems one Z.AI reset card. Like the Codex path, one request is made with a
 * fresh idempotency key and no automatic retry; the caller refreshes after.
 */
async function consumeGlmReset(resetType: string): Promise<string> {
  try {
    if (resetType !== 'glm five-hour' && resetType !== 'glm week') {
      return 'error: Unknown reset target.'
    }
    const credential = await readZcodeCredential()
    if (!credential) return 'error: Sign in to ZCode to use Z.AI reset cards.'
    const response = await fetchJson(`${zcodeResetBase}/use`, {
      ...credential.headers,
      'Content-Type': 'application/json',
    }, {
      method: 'POST',
      body: JSON.stringify({
        idempotency_key: crypto.randomUUID(),
        reset_type: resetType === 'glm week' ? 'WEEK' : 'FIVE_HOUR',
      }),
    })
    const code = numberField(response, 'code')
    if (code === 0) return 'ok'
    const message = stringField(response, 'msg')
    return `error: Z.AI rejected the reset${message ? `: ${message}` : ''}.`
  } catch (error) {
    return `error: ${fetchError(error, 'Unable to redeem the Z.AI reset card.')}`
  }
}

async function fetchJson(
  url: string,
  headers: Record<string, string>,
  init?: RequestInit,
): Promise<unknown> {
  const response = await fetch(url, {
    ...init,
    headers,
    signal: AbortSignal.timeout(timeoutMs),
  })
  if (!response.ok) throw new Error(`HTTP ${response.status}`)
  return response.json()
}

/** Reads the credential held by the Pi runtime without accessing its storage file. */
async function readCredential(ctx: ExtensionContext, provider: string): Promise<unknown> {
  const registry = ctx.modelRegistry as unknown as {
    runtime?: { credentials?: { read?: (providerId: string) => Promise<unknown> } }
  }
  const read = registry.runtime?.credentials?.read
  return read ? read.call(registry.runtime?.credentials, provider) : undefined
}

function object(value: unknown): Record<string, unknown> | undefined {
  return isObject(value) ? value : undefined
}

function stringField(value: unknown, key: string): string | undefined {
  const field = object(value)?.[key]
  return typeof field === 'string' && field ? field : undefined
}

function numberField(value: unknown, key: string): number | undefined {
  const field = object(value)?.[key]
  return typeof field === 'number' && Number.isFinite(field) ? field : undefined
}

function failure<T>(error: string): QuotaProviderReport<T> {
  return { ok: false, error }
}

function fetchError(error: unknown, fallback: string): string {
  if (error instanceof Error && error.name === 'TimeoutError') return 'The quota request timed out.'
  if (error instanceof Error && /^HTTP \d{3}$/.test(error.message))
    return `${fallback} (${error.message})`
  return fallback
}
