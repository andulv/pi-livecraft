import type { ManagerEvent, QuotaAutostartSnapshot, QuotaSnapshot } from '../../../shared/types.ts'
import { isObject } from '../../../shared/is-object.ts'
import { qwenConsoleSessionExpired, qwenSignInRequired } from '../../../shared/quota-parsers.ts'
import {
  quotaAutostartEnvironment,
  quotaAutostartGroupName,
  quotaAutostartSettingId,
  QUOTA_SETTINGS,
} from '../../../shared/quota-autostart.ts'
import type { ManagerClient } from '../../manager-client.ts'
import {
  readExtensionSettings,
  updateExtensionSetting,
} from '../extension-settings/extension-settings.ts'
import { QuotaCache } from './quota-cache.ts'
import { readQwenTokenPlanUsage, type QwenCliUsage } from './qwen-cli.ts'

const resetRefreshGracePeriodMs = 5_000
const autostartRetryDelayMs = 10 * 60_000
const qwenCliRetryDelayMs = 5 * 60_000

interface AutostartSetting {
  enabled: boolean
  available: boolean
  overridden: boolean
}

interface QuotaServiceOptions {
  readAutostartSetting?: () => Promise<AutostartSetting>
  writeAutostartSetting?: (enabled: boolean) => Promise<void>
  readQwenCliUsage?: () => Promise<QwenCliUsage>
  now?: () => number
}

interface AutostartTarget {
  provider: 'openai' | 'anthropic' | 'glm' | 'qwen'
  modelProvider: string
}

/** Coordinates quota snapshots, refreshes, and server-wide inactive-period starts. */
export class QuotaService {
  readonly #cache = new QuotaCache()
  readonly #manager: ManagerClient
  readonly #readAutostartSetting: () => Promise<AutostartSetting>
  readonly #writeAutostartSetting: (enabled: boolean) => Promise<void>
  readonly #now: () => number
  readonly #readQwenCliUsage: () => Promise<QwenCliUsage>
  #refresh: Promise<QuotaSnapshot> | undefined
  #autostart: Promise<void> | undefined
  #qwenCli: Promise<void> | undefined
  #lastQwenCli: { result: QwenCliUsage; at: number } | undefined
  #autostartRunning = false
  #autostartError: string | undefined
  #lastAutostartAt = new Map<AutostartTarget['provider'], number>()

  constructor(manager: ManagerClient, options: QuotaServiceOptions = {}) {
    this.#manager = manager
    this.#readAutostartSetting = options.readAutostartSetting ?? readQuotaAutostartSetting
    this.#writeAutostartSetting = options.writeAutostartSetting
      ?? ((enabled) => writeQuotaAutostartSetting(enabled))
    this.#now = options.now ?? Date.now
    this.#readQwenCliUsage = options.readQwenCliUsage ?? readQwenTokenPlanUsage
  }

  receiveManagerEvent(event: ManagerEvent): void {
    if (!this.#cache.receiveManagerEvent(event)) return
    void this.autostartInactivePeriods().catch((error) => {
      this.#autostartError = errorMessage(error)
    })
    void this.#renewQwenSession()
  }

  /** Reports cached quotas, setting state, and whether a Pi session is required. */
  async snapshot(): Promise<QuotaSnapshot> {
    const [sessions, setting] = await Promise.all([
      this.#manager.request({ action: 'list' }),
      this.#readAutostartSetting().catch((): AutostartSetting => ({
        enabled: false,
        available: false,
        overridden: false,
      })),
    ])
    return this.#snapshot(
      !Array.isArray(sessions) || sessions.length === 0,
      setting,
    )
  }

  /** Stores the shared setting and immediately attempts any inactive periods. */
  async setAutostart(enabled: boolean): Promise<QuotaSnapshot> {
    await this.#writeAutostartSetting(enabled)
    if (enabled)
      void this.autostartInactivePeriods().catch((error) => {
        this.#autostartError = errorMessage(error)
      })
    return this.snapshot()
  }

  /** Deduplicates concurrent requests and lets the extension apply its automatic delay. */
  refresh(sessionId: string, automatic = false): Promise<QuotaSnapshot> {
    this.#refresh ??= (async () => {
      this.#cache.setRefreshing(true)
      try {
        await this.#manager.request({
          action: 'command',
          sessionId,
          command: { type: 'prompt', message: `/livecraft-quotas${automatic ? ' auto' : ''}` },
        }, 60_000)
      } finally {
        this.#cache.setRefreshing(false)
      }
      return this.snapshot()
    })()
      .finally(() => {
        this.#refresh = undefined
      })
    return this.#refresh
  }

  /** Restores the cache after a backend restart without interrupting an active session. */
  async restoreFromIdleSession(): Promise<void> {
    try {
      const sessions = await this.#manager.request({ action: 'list' })
      if (!Array.isArray(sessions)) return
      const idleSession = sessions.find((session) =>
        isObject(session) && session.status === 'idle' && typeof session.id === 'string'
      )
      if (isObject(idleSession) && typeof idleSession.id === 'string')
        await this.refresh(idleSession.id, true)
    } catch {
      // A manual refresh remains possible once the manager is available.
    }
  }

  /**
   * Starts every provider with an explicitly inactive period. One promise protects all tabs and
   * event sources, while a per-provider cooldown prevents a verification report from looping.
   */
  autostartInactivePeriods(): Promise<void> {
    this.#autostart ??= this
      .#runAutostart()
      .finally(() => {
        this.#autostart = undefined
      })
    return this.#autostart
  }

  async #runAutostart(): Promise<void> {
    const setting = await this.#readAutostartSetting()
    if (!setting.enabled) return
    const snapshot = this.#cache.snapshot(false)
    const targets = inactiveQuotaProviders(snapshot).filter((target) =>
      this.#now() - (this.#lastAutostartAt.get(target.provider) ?? 0)
        >= autostartRetryDelayMs
    )
    if (targets.length === 0) return

    const sessions = await this.#manager.request({ action: 'list' })
    const session = Array.isArray(sessions)
      ? sessions.find((candidate) =>
        isObject(candidate) && candidate.status === 'idle'
        && typeof candidate.id === 'string'
      )
        ?? sessions.find((candidate) => isObject(candidate) && typeof candidate.id === 'string')
      : undefined
    if (!isObject(session) || typeof session.id !== 'string') return

    this.#autostartRunning = true
    this.#autostartError = undefined
    const failures: string[] = []
    let started = 0
    try {
      for (const target of targets) {
        this.#lastAutostartAt.set(target.provider, this.#now())
        try {
          await this.#manager.request({
            action: 'run_prompt',
            sessionId: session.id,
            prompt: 'Reply with OK.',
            systemPrompt: 'Reply only with OK. Do not call tools.',
            thinkingLevel: 'off',
            modelProvider: target.modelProvider,
            tools: [],
            extensions: [],
            includeContextFiles: false,
          }, 120_000)
          started += 1
        } catch (error) {
          failures.push(`${target.provider}: ${errorMessage(error)}`)
        }
      }
      if (started > 0) await this.refresh(session.id, false)
      if (failures.length > 0) this.#autostartError = failures.join('; ')
    } finally {
      this.#autostartRunning = false
    }
  }

  #snapshot(sessionRequired: boolean, setting: AutostartSetting): QuotaSnapshot {
    const snapshot = this.#cache.snapshot(sessionRequired)
    const autostart: QuotaAutostartSnapshot = {
      ...setting,
      running: this.#autostartRunning,
      ...(this.#autostartError ? { error: this.#autostartError } : {}),
    }
    return { ...snapshot, autostart }
  }

  /**
   * When the extension cannot read the Bailian console session, lets the official CLI renew it
   * (AccessKey or OAuth profiles) and reads Token Plan usage through it. One run at a time and
   * five minutes apart, because only the user can change whether a session is renewable; an
   * unrenewable session leaves the sign-in prompt as it is. Until the next run, the card keeps
   * showing the CLI's last answer instead of flipping back to the extension's error on every
   * report.
   */
  #renewQwenSession(): Promise<void> {
    const error = this.#cache.snapshot(false).qwen.error
    if (error !== qwenConsoleSessionExpired && error !== qwenSignInRequired)
      return Promise.resolve()
    const last = this.#lastQwenCli
    if (last && last.result.kind !== 'sign-in') this.#applyQwenCli(last.result, last.at)
    if (this.#qwenCli) return this.#qwenCli
    const now = this.#now()
    if (last && now - last.at < qwenCliRetryDelayMs) return Promise.resolve()
    this.#qwenCli = this
      .#readQwenCliUsage()
      .then((result) => {
        this.#lastQwenCli = { result, at: now }
        if (result.kind === 'sign-in') this.#cache.mergeQwen({ ok: false, error }, now)
        else this.#applyQwenCli(result, now)
      })
      .catch((cause: unknown) => {
        this.#lastQwenCli = undefined
        this.#cache.mergeQwen({ ok: false, error: errorMessage(cause) }, now)
      })
      .finally(() => {
        this.#qwenCli = undefined
      })
    return this.#qwenCli
  }

  /** A CLI reading or failure replaces the Qwen card's state; `sign-in` keeps the prompt. */
  #applyQwenCli(result: QwenCliUsage, at: number): void {
    if (result.kind === 'usage') this.#cache.mergeQwen({ ok: true, data: result.data }, at)
    else if (result.kind === 'error') this.#cache.mergeQwen({ ok: false, error: result.error }, at)
  }

  /**
   * Redeems one banked reset, then verifies it from the normal quota report the
   * extension already publishes after every redemption.
   */
  async reset(
    sessionId: string,
    target: 'openai' | 'glm-five-hour' | 'glm-week',
  ): Promise<{ ok: boolean; error?: string }> {
    const before = resetCount(this.#cache.snapshot(false), target)
    const report = this.#cache.waitForNextReport()
    const args = target === 'openai'
      ? ''
      : target === 'glm-week'
      ? 'glm week'
      : 'glm five-hour'
    try {
      await this.#manager.request({
        action: 'command',
        sessionId,
        command: { type: 'prompt', message: `/livecraft-quotas-reset${args ? ` ${args}` : ''}` },
      }, 60_000)
      await waitForQuotaReport(report.promise)
      const after = resetCount(this.#cache.snapshot(false), target)
      if (before !== undefined && after !== undefined && after < before) return { ok: true }
      return {
        ok: false,
        error: 'The reset result could not be confirmed from the refreshed quota data.',
      }
    } finally {
      report.cancel()
    }
  }
}

/** Reads the shared extension setting document without requiring a browser preference. */
async function readQuotaAutostartSetting(): Promise<AutostartSetting> {
  const snapshot = await readExtensionSettings()
  const group = snapshot.groups.find((candidate) => candidate.name === quotaAutostartGroupName)
  const definition = group?.settings.find((candidate) => candidate.id === quotaAutostartSettingId)
  const override = snapshot.overrides.find((candidate) =>
    candidate.extension === quotaAutostartGroupName && candidate.id === quotaAutostartSettingId
  )
  const stored = snapshot.values[quotaAutostartGroupName]?.[quotaAutostartSettingId]
  const overrideValue = process.env[quotaAutostartEnvironment]?.trim().toLowerCase()
  return {
    enabled: overrideValue
      ? ['1', 'true', 'on', 'yes'].includes(overrideValue)
      : stored === undefined
      ? QUOTA_SETTINGS.settings[0]?.defaultValue === true
      : stored === true,
    available: definition !== undefined,
    overridden: override !== undefined,
  }
}

async function writeQuotaAutostartSetting(enabled: boolean): Promise<void> {
  await updateExtensionSetting(quotaAutostartGroupName, quotaAutostartSettingId, enabled)
}

/** Maps normalized inactive windows to a single cheap model request per provider. */
function inactiveQuotaProviders(snapshot: QuotaSnapshot): AutostartTarget[] {
  const targets: AutostartTarget[] = []
  if (snapshot.openai.data.some((window) => window.started === false))
    targets.push({ provider: 'openai', modelProvider: 'openai-codex' })
  if (
    snapshot.anthropic.data.some((window) =>
      window.started === false && window.kind !== 'weekly-model'
    )
  ) targets.push({ provider: 'anthropic', modelProvider: 'anthropic' })
  if (
    snapshot.glm.data.some((window) => window.kind !== 'web-searches' && window.started === false)
  ) targets.push({ provider: 'glm', modelProvider: 'zai' })
  if (snapshot.qwen.data.some((window) => window.period !== 'monthly' && window.started === false))
    targets.push({ provider: 'qwen', modelProvider: 'qwen' })
  return targets
}

function resetCount(
  snapshot: QuotaSnapshot,
  target: 'openai' | 'glm-five-hour' | 'glm-week',
): number | undefined {
  if (target === 'openai') return snapshot.openai.resets?.availableCount
  return target === 'glm-five-hour'
    ? snapshot.glm.resets?.fiveHour.availableCount
    : snapshot.glm.resets?.week.availableCount
}

/** Avoids hanging the reset button if Pi fails to publish its normal report. */
function waitForQuotaReport(report: Promise<void>): Promise<void> {
  return new Promise((resolve) => {
    const timeout = setTimeout(resolve, resetRefreshGracePeriodMs)
    void report.then(() => {
      clearTimeout(timeout)
      resolve()
    })
  })
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
