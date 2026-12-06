import { useEffect, useRef, useState } from 'react'
import { Tooltip } from '../../components/Tooltip.tsx'
import { quotaAutostartEnvironment } from '../../../shared/quota-autostart.ts'
import {
  getQwenLoginState,
  startQwenLogin,
  type QwenLoginState,
  type QuotaResetTarget,
} from '../../api.ts'
import { BasaltDetailsDialog, type BasaltDetailsTab } from './basalt/BasaltDetailsDialog.tsx'
import { liveSummary } from './basalt/basalt-format.ts'
import { type BasaltDetailsReader, useBasaltDetails } from './basalt/useBasaltDetails.ts'
import {
  fiveHourLimitLabel,
  monthlyLimitLabel,
  monthlyWebSearchesLabel,
  weeklyLimitLabel,
} from '../../../shared/quota-window-labels.ts'
import {
  monthlyPeriodProgress,
  copilotPeriodProgress,
  glmPeakDay,
  quotaPeriodProgress,
  quotaUsagePace,
  quotaUsagePaceBands,
  type QuotaUsagePace,
  type QuotaUsagePaceBands,
} from './quota-display.ts'
import type {
  AnthropicQuotaCredits,
  BasaltQuotaSnapshot,
  BasaltSamplingDefaults,
  BasaltServerStatus,
  QuotaProviderSnapshot,
  QuotaSnapshot,
} from '../../../shared/types.ts'

/** Displays normalized quota readings without deducing absent quota from provider responses. */
export function QuotaWidget(
  { onAutostartChange, onBasaltDetails, onReset, onRefresh, quotas }: {
    onAutostartChange: (enabled: boolean) => Promise<void>
    /** Reads Basalt details through the selected session; absent without one. */
    onBasaltDetails?: BasaltDetailsReader
    onReset: (target: QuotaResetTarget) => Promise<{ ok: boolean; error?: string }>
    onRefresh: () => Promise<void>
    quotas: QuotaSnapshot | null
  },
) {
  const [refreshing, setRefreshing] = useState(false)
  const [savingAutostart, setSavingAutostart] = useState(false)
  const [usingReset, setUsingReset] = useState<QuotaResetTarget | null>(null)
  const [resetError, setResetError] = useState('')
  const now = useCurrentTime()
  const resets = quotas?.openai.resets
  const glmResets = quotas?.glm.resets
  const anthropicResets = quotas?.anthropic.resets
  const anthropicCredits = quotas?.anthropic.credits
  const autostart = quotas?.autostart
  const updatedAt = Math.max(
    quotas?.openai.updatedAt ?? 0,
    quotas?.anthropic.updatedAt ?? 0,
    quotas?.copilot.updatedAt ?? 0,
    quotas?.glm.updatedAt ?? 0,
    quotas?.qwen.updatedAt ?? 0,
    quotas?.basalt?.updatedAt ?? 0,
  )

  async function changeAutostart(enabled: boolean): Promise<void> {
    setSavingAutostart(true)
    try {
      await onAutostartChange(enabled)
    } finally {
      setSavingAutostart(false)
    }
  }

  /** Keeps the button disabled until the manual refresh completes, whether success or error. */
  async function refresh(): Promise<void> {
    setRefreshing(true)
    try {
      await onRefresh()
    } finally {
      setRefreshing(false)
    }
  }

  /** Redemption is irreversible, so it always requires explicit confirmation. */
  async function redeemReset(
    target: QuotaResetTarget,
    label: string,
    count: number,
  ): Promise<void> {
    const confirmed = window.confirm(
      `Redeem one ${label} now? The affected usage window returns to 100%${
        count > 1 ? ` and ${count - 1} reset${count - 1 > 1 ? 's' : ''} stay banked` : ''
      }. It cannot be undone.`,
    )
    if (!confirmed) return
    setUsingReset(target)
    setResetError('')
    try {
      const result = await onReset(target)
      if (!result.ok && result.error) setResetError(result.error)
    } finally {
      setUsingReset(null)
    }
  }

  return (
    <>
      <header className='widget-header quota-header'>
        <div>
          <strong>Quotas</strong>
          <span>{updatedAt ? `Updated ${formatRelativeDate(updatedAt)}` : 'No reading'}</span>
        </div>
        <Tooltip label='Refresh'>
          <button
            aria-label='Refresh quotas'
            className='git-refresh'
            disabled={refreshing || quotas?.refreshing || quotas?.sessionRequired}
            onClick={() => void refresh()}
            type='button'
          >
            ↻
          </button>
        </Tooltip>
      </header>
      <div className='widget-content quota-content' aria-busy={refreshing || quotas?.refreshing}>
        {!quotas ? <QuotaSkeleton /> : (
          <>
            <label className='quota-autostart'>
              <input
                checked={autostart?.enabled ?? false}
                disabled={savingAutostart || !autostart?.available || autostart.overridden}
                onChange={(event) => void changeAutostart(event.currentTarget.checked)}
                type='checkbox'
              />
              <span>
                <strong>Autostart unused period limits</strong>
                <small>
                  {autostart?.overridden
                    ? `Controlled by ${quotaAutostartEnvironment}`
                    : !autostart?.available
                    ? 'Open a Pi session once to make this setting available.'
                    : autostart.running
                    ? 'Starting one inactive provider period…'
                    : 'Uses one minimal request per inactive 5-hour or weekly plan.'}
                </small>
              </span>
            </label>
            {autostart?.error && (
              <p className='quota-autostart-error' role='status'>
                {autostart.error}
              </p>
            )}
            <div className='quota-legend' aria-label='Quota chart legend'>
              <span>
                <i className='quota-legend-usage' />Usage
              </span>
              <span>
                <i className='quota-legend-period' />Period elapsed
              </span>
            </div>
            {quotas.sessionRequired && (
              <p className='quota-empty'>Open a Pi session to read quotas.</p>
            )}
            <ProviderSection
              icon={<OpenAiIcon />}
              name='OpenAI Codex'
              provider={quotas.openai}
              tone='openai'
            >
              {quotas.openai.data.map((window) => {
                const periodProgress = quotaPeriodProgress(window.period, window.resetsAt, now)
                const usedPercent = 100 - window.remainingPercent
                const paceBands = periodProgress === undefined
                  ? undefined
                  : quotaUsagePaceBands(periodProgress)
                const pace = paceBands === undefined
                  ? undefined
                  : quotaUsagePace(usedPercent, periodProgress ?? 0)
                return (
                  <div className='quota-row' key={window.period}>
                    <div className='quota-row-copy'>
                      <strong>
                        {window.period === '5h' ? fiveHourLimitLabel : weeklyLimitLabel}
                      </strong>
                      <b className={pace ? `quota-value-${pace}` : undefined}>
                        {formatQuotaUsage(usedPercent, periodProgress, window.period)}
                      </b>
                    </div>
                    <QuotaBar
                      label={`${formatPercent(usedPercent)} used`}
                      pace={pace}
                      paceBands={paceBands}
                      periodProgress={periodProgress}
                      value={usedPercent}
                    />
                    {window.resetsAt && <small>Reset {formatReset(window.resetsAt)}</small>}
                  </div>
                )
              })}
              {resets && resets.availableCount > 0 && (
                <ResetRow
                  count={resets.availableCount}
                  disabled={quotas.sessionRequired}
                  expiry={resets.nearestExpiry}
                  label='reset'
                  onUse={() => redeemReset('openai', 'banked Codex reset', resets.availableCount)}
                  using={usingReset === 'openai'}
                />
              )}
              {resetError && <p className='quota-error' role='status'>{resetError}</p>}
            </ProviderSection>
            <ProviderSection
              icon={<AnthropicIcon />}
              name='Anthropic Claude'
              provider={quotas.anthropic}
              tone='anthropic'
            >
              {quotas.anthropic.data.map((window) => {
                const period = window.kind === 'five-hour' ? '5h' : '7d'
                const periodProgress = quotaPeriodProgress(period, window.resetsAt, now)
                const paceBands = periodProgress === undefined
                  ? undefined
                  : quotaUsagePaceBands(periodProgress)
                const pace = paceBands === undefined
                  ? undefined
                  : quotaUsagePace(window.usedPercent, periodProgress ?? 0)
                return (
                  <div className='quota-row' key={`${window.kind}:${window.label}`}>
                    <div className='quota-row-copy'>
                      <strong>{window.label}</strong>
                      <b className={pace ? `quota-value-${pace}` : undefined}>
                        {formatQuotaUsage(window.usedPercent, periodProgress, period)}
                      </b>
                    </div>
                    <QuotaBar
                      label={`${formatPercent(window.usedPercent)} used`}
                      pace={pace}
                      paceBands={paceBands}
                      periodProgress={periodProgress}
                      value={window.usedPercent}
                    />
                    {window.allowancePercentOfWeekly !== undefined && (
                      <small className='quota-row-note'>
                        Up to {formatNumber(window.allowancePercentOfWeekly)}% of your weekly limit
                      </small>
                    )}
                    {window.resetsAt && <small>Reset {formatReset(window.resetsAt)}</small>}
                  </div>
                )
              })}
              {anthropicResets && (
                <div className='quota-resets quota-resets-grants'>
                  <span>
                    {anthropicResets.availableCount} limit reset
                    {anthropicResets.availableCount === 1 ? '' : 's'} available
                    {anthropicResets.grants.map((grant) => (
                      <em key={grant.label}>
                        {grant.label}
                        {grant.expiresAt && ` - expires ${formatReset(grant.expiresAt)}`}
                      </em>
                    ))}
                  </span>
                </div>
              )}
              {anthropicCredits && (
                <div className='quota-resets'>
                  <span>Usage credits{anthropicCredits.enabled ? '' : ' (off)'}</span>
                  <b>{formatCredits(anthropicCredits)} used</b>
                </div>
              )}
            </ProviderSection>
            <ProviderSection
              icon={<CopilotIcon />}
              name='GitHub Copilot'
              provider={quotas.copilot}
              tone='copilot'
            >
              {quotas.copilot.data.map((window) => {
                const periodProgress = copilotPeriodProgress(window.resetsAt, now)
                const usedPercent = window.used / window.limit * 100
                const paceBands = periodProgress === undefined
                  ? undefined
                  : quotaUsagePaceBands(periodProgress)
                const pace = paceBands === undefined
                  ? undefined
                  : quotaUsagePace(usedPercent, periodProgress ?? 0)
                return (
                  <div className='quota-row' key={window.name}>
                    <div className='quota-row-copy'>
                      <strong>{window.name}</strong>
                      <b className={pace ? `quota-value-${pace}` : undefined}>
                        {formatNumber(window.used)} / {formatNumber(window.limit)}
                      </b>
                    </div>
                    <QuotaBar
                      label={`${formatNumber(window.used)} used of ${formatNumber(window.limit)}`}
                      pace={pace}
                      paceBands={paceBands}
                      periodProgress={periodProgress}
                      value={usedPercent}
                    />
                    {window
                      .resetsAt && <small>Reset {formatReset(window.resetsAt)}</small>}
                  </div>
                )
              })}
            </ProviderSection>
            <ProviderSection
              icon={<ZaiIcon />}
              name='GLM (Z.AI)'
              provider={quotas.glm}
              tone='glm'
            >
              {quotas.glm.data.map((window) => {
                const isPercent = window.kind === 'session' || window.kind === 'weekly'
                const periodProgress = quotaPeriodProgress(window.kind, window.resetsAt, now)
                const paceBands = isPercent && periodProgress !== undefined
                  ? quotaUsagePaceBands(periodProgress)
                  : undefined
                const pace = paceBands === undefined
                  ? undefined
                  : quotaUsagePace(window.usedPercent ?? 0, periodProgress ?? 0)
                return (
                  <div
                    className='quota-row'
                    key={window.kind}
                  >
                    <div className='quota-row-copy'>
                      <strong>{glmLabel(window.kind)}</strong>
                      <b className={pace ? `quota-value-${pace}` : undefined}>
                        {isPercent
                          ? formatQuotaUsage(
                            window.usedPercent ?? 0,
                            periodProgress,
                            window.kind === 'session' ? 'session' : 'weekly',
                          )
                          : `${formatNumber(window.used ?? 0)} / ${
                            formatNumber(window.limit ?? 0)
                          }`}
                      </b>
                    </div>
                    <QuotaBar
                      label={isPercent
                        ? `${formatPercent(window.usedPercent ?? 0)} used`
                        : `${formatNumber(window.used ?? 0)} used of ${
                          formatNumber(window.limit ?? 0)
                        }`}
                      pace={pace}
                      paceBands={paceBands}
                      periodProgress={periodProgress}
                      value={isPercent
                        ? window.usedPercent ?? 0
                        : window.limit
                        ? (window.used ?? 0) / window.limit * 100
                        : 0}
                    />
                    {window.resetsAt && <small>Reset {formatReset(window.resetsAt)}</small>}
                    {window.kind === 'session' && glmResets && glmResets.fiveHour.availableCount > 0
                      && (
                        <ResetRow
                          compact
                          count={glmResets.fiveHour.availableCount}
                          disabled={quotas.sessionRequired}
                          expiry={glmResets.fiveHour.nearestExpiry}
                          label='5-hour reset'
                          onUse={() =>
                            redeemReset(
                              'glm-five-hour',
                              'Z.AI 5-hour reset card',
                              glmResets.fiveHour.availableCount,
                            )}
                          using={usingReset === 'glm-five-hour'}
                        />
                      )}
                    {window.kind === 'weekly' && glmResets && glmResets.week.availableCount > 0 && (
                      <ResetRow
                        compact
                        count={glmResets.week.availableCount}
                        disabled={quotas.sessionRequired}
                        expiry={glmResets.week.nearestExpiry}
                        label='weekly reset'
                        onUse={() =>
                          redeemReset(
                            'glm-week',
                            'Z.AI weekly reset card',
                            glmResets.week.availableCount,
                          )}
                        using={usingReset === 'glm-week'}
                      />
                    )}
                  </div>
                )
              })}
              {quotas.glm.data.length > 0 && <GlmPeakHoursBar now={now} />}
              {quotas.glm.resetsError && (
                <p className='quota-error' role='status'>{quotas.glm.resetsError}</p>
              )}
            </ProviderSection>
            <ProviderSection
              icon={<QwenIcon />}
              name='Qwen Token Plan'
              provider={quotas.qwen}
              tone='qwen'
              hideError={!!quotas.qwen.error}
            >
              {quotas.qwen.data.map((window) => {
                const periodProgress = window.period === 'monthly'
                  ? monthlyPeriodProgress(window.resetsAt, now)
                  : quotaPeriodProgress(window.period, window.resetsAt, now)
                const paceBands = periodProgress === undefined
                  ? undefined
                  : quotaUsagePaceBands(periodProgress)
                const pace = paceBands === undefined
                  ? undefined
                  : quotaUsagePace(window.usedPercent, periodProgress ?? 0)
                return (
                  <div className='quota-row' key={window.period}>
                    <div className='quota-row-copy'>
                      <strong>{qwenWindowLabel(window.period)}</strong>
                      <b className={pace ? `quota-value-${pace}` : undefined}>
                        {window.period === 'monthly'
                          ? formatMonthUsage(window.usedPercent, periodProgress, window.resetsAt)
                          : formatQuotaUsage(window.usedPercent, periodProgress, window.period)}
                      </b>
                    </div>
                    <QuotaBar
                      label={`${formatPercent(window.usedPercent)} used`}
                      pace={pace}
                      paceBands={paceBands}
                      periodProgress={periodProgress}
                      value={window.usedPercent}
                    />
                    {window.resetsAt && <small>Reset {formatReset(window.resetsAt)}</small>}
                  </div>
                )
              })}
              {quotas.qwen.error && (
                <QwenSignIn
                  error={quotas.qwen.error}
                  onSignedIn={() => void refresh()}
                />
              )}
            </ProviderSection>
            {quotas.basalt && (
              <BasaltSection provider={quotas.basalt} readDetails={onBasaltDetails} />
            )}
            <p className='quota-now'>Now {formatNowDate(now)} · {formatNow(now)}</p>
          </>
        )}
      </div>
    </>
  )
}

function ResetRow(
  { compact, count, disabled, expiry, label, onUse, using }: {
    compact?: boolean
    count: number
    disabled: boolean
    expiry?: number
    label: string
    onUse: () => Promise<void>
    using: boolean
  },
) {
  return (
    <div className={`quota-resets${compact ? ' quota-resets-compact' : ''}`}>
      <span>
        {count} {label}
        {count > 1 ? 's' : ''} available
        {expiry && ` - expires ${formatReset(expiry)}`}
      </span>
      <Tooltip label={`Redeem one ${label} now`}>
        <button
          className='quota-reset-button'
          disabled={disabled || using}
          onClick={() => void onUse()}
          type='button'
        >
          {using ? 'Redeeming…' : 'Use reset'}
        </button>
      </Tooltip>
    </div>
  )
}

function ProviderSection(
  { children, hideError, icon, name, provider, tone }: {
    children: React.ReactNode
    /** Replaces the generic error line when the section renders its own action. */
    hideError?: boolean
    icon: React.ReactNode
    name: string
    provider: QuotaProviderSnapshot<unknown>
    tone: 'anthropic' | 'basalt' | 'copilot' | 'glm' | 'openai' | 'qwen'
  },
) {
  return (
    <section className={`quota-provider quota-provider-${tone}`} aria-label={name}>
      <div className='quota-provider-heading'>
        <h2>
          <span aria-hidden='true' className='quota-provider-icon'>{icon}</span>
          {name}
        </h2>
        {provider.stale && <span>Stale reading</span>}
      </div>
      {children}
      {provider.data.length === 0 && !provider.error && (
        <p className='quota-provider-empty'>No quota data available.</p>
      )}
      {provider.error && !hideError && <p className='quota-error' role='status'>{provider.error}
      </p>}
    </section>
  )
}

/**
 * Qwen sign-in action: the backend runs the Bailian CLI's console login, this
 * opens the returned URL in a new tab, and polling reports progress. A
 * completed sign-in refreshes the quota snapshot through the normal path.
 */
function QwenSignIn({ error, onSignedIn }: { error: string; onSignedIn: () => void }) {
  const [login, setLogin] = useState<QwenLoginState | null>(null)
  const [busy, setBusy] = useState(false)
  // Keep the refresh callback out of the polling effect's identity.
  const signedInRef = useRef(onSignedIn)
  signedInRef.current = onSignedIn
  // The tab opened during the click, held until the CLI reports its login URL.
  const tabRef = useRef<Window | null>(null)

  /** Points the held tab at the login URL, closing it when no sign-in is running. */
  function settleTab(next: QwenLoginState): void {
    const tab = tabRef.current
    if (next.state === 'waiting') {
      if (tab) {
        tab.location = next.loginUrl
        tabRef.current = null
      }
      return
    }
    if (next.state === 'done' || next.state === 'failed') {
      // A blank tab from an attempt that never produced a URL must not linger.
      if (tab && tab.location.href === 'about:blank') tab.close()
      tabRef.current = null
    }
  }

  // Poll the backend while a sign-in is starting or waiting on the callback.
  useEffect(() => {
    if (login?.state !== 'starting' && login?.state !== 'waiting') return
    const interval = window.setInterval(() => {
      void getQwenLoginState()
        .then((next) => {
          settleTab(next)
          setLogin(next)
          if (next.state === 'done') signedInRef.current()
        })
        .catch(() => undefined)
    }, 2000)
    return () => window.clearInterval(interval)
  }, [login?.state])

  /** Restarts when the previous attempt ended or the user abandoned its tab. */
  async function signIn(): Promise<void> {
    setBusy(true)
    // The tab must open inside the click gesture; popup blockers reject later opens.
    // No `noopener` here: that flag makes window.open return null, losing the handle.
    tabRef.current?.close()
    tabRef.current = window.open('', '_blank')
    try {
      const restart = login?.state === 'done' || login?.state === 'failed'
        || login?.state === 'waiting'
      const next = await startQwenLogin(restart)
      setLogin(next)
      settleTab(next)
    } catch {
      tabRef.current?.close()
      tabRef.current = null
      setLogin({ state: 'failed', error: 'The sign-in request failed.' })
    } finally {
      setBusy(false)
    }
  }

  const waiting = login?.state === 'waiting'
  const failed = login?.state === 'failed' ? login.error : undefined
  return (
    <div className='quota-signin'>
      <p className='quota-error' role='status'>
        {login?.state === 'done'
          ? 'Signed in. Reloading quotas…'
          : login?.state === 'starting'
          ? 'Starting the Bailian sign-in…'
          : login?.state === 'waiting'
          ? 'Complete the sign-in in the opened browser tab…'
          : failed ?? error}
      </p>
      {login?.state === 'waiting' && (
        <a
          className='quota-signin-link'
          href={login.loginUrl}
          rel='noopener'
          target='_blank'
        >
          Open login page
        </a>
      )}
      <Tooltip
        label={waiting
          ? 'Start a new sign-in, abandoning the waiting one'
          : 'Sign in to the Qwen console'}
      >
        <button
          className='quota-reset-button'
          disabled={busy || login?.state === 'starting'}
          onClick={() => void signIn()}
          type='button'
        >
          {login?.state === 'starting'
            ? 'Starting…'
            : waiting
            ? 'Restart sign-in'
            : login?.state === 'done'
            ? 'Sign in again'
            : 'Sign in'}
        </button>
      </Tooltip>
    </div>
  )
}

/** OpenAI blossom mark, the provider's current brand symbol. */
function OpenAiIcon() {
  return (
    <svg aria-hidden='true' fill='currentColor' height='13' viewBox='0 0 20 20' width='13'>
      <path d='M11.248 18.25q-.825 0-1.568-.314a4.3 4.3 0 0 1-1.32-.874 4 4 0 0 1-1.304.214 4 4 0 0 1-2.046-.544 4.27 4.27 0 0 1-1.518-1.485 4 4 0 0 1-.56-2.095q0-.48.131-1.04A4.4 4.4 0 0 1 2.04 10.71a4.07 4.07 0 0 1 .017-3.4 4.2 4.2 0 0 1 1.056-1.418 3.8 3.8 0 0 1 1.6-.842 3.9 3.9 0 0 1 .76-1.683q.593-.759 1.451-1.188a4.04 4.04 0 0 1 1.832-.429q.825 0 1.567.313.742.314 1.32.875a4 4 0 0 1 1.304-.215q1.106 0 2.046.545a4.14 4.14 0 0 1 1.501 1.485q.578.941.578 2.095 0 .48-.132 1.04.66.61 1.023 1.419.363.792.363 1.666 0 .892-.38 1.717a4.3 4.3 0 0 1-1.072 1.435 3.8 3.8 0 0 1-1.584.825 3.8 3.8 0 0 1-.775 1.683 4.06 4.06 0 0 1-1.436 1.188 4.04 4.04 0 0 1-1.832.429m-4.076-2.062q.825 0 1.435-.347l3.103-1.782a.36.36 0 0 0 .164-.313v-1.42L7.881 14.62a.67.67 0 0 1-.726 0l-3.118-1.798a.5.5 0 0 1-.017.115v.198q0 .841.396 1.551.413.693 1.139 1.089a3.2 3.2 0 0 0 1.617.412m.165-2.69a.4.4 0 0 0 .181.05q.083 0 .165-.05l1.238-.71-3.977-2.31a.7.7 0 0 1-.363-.643v-3.58q-.825.362-1.32 1.122a2.9 2.9 0 0 0-.495 1.65q0 .809.413 1.55.412.743 1.072 1.123zm3.91 3.663q.875 0 1.585-.396a2.96 2.96 0 0 0 1.534-2.64v-3.564a.32.32 0 0 0-.165-.297l-1.254-.726v4.604a.7.7 0 0 1-.363.643l-3.119 1.799a3 3 0 0 0 1.783.577m.627-6.039V8.878L10.01 7.822 8.129 8.878v2.244l1.881 1.056zM7.057 5.859a.7.7 0 0 1 .363-.644l3.119-1.798a3 3 0 0 0-1.782-.578q-.874 0-1.584.396A2.96 2.96 0 0 0 6.05 4.324a3.07 3.07 0 0 0-.396 1.551v3.547q0 .199.165.314l1.237.726zm8.383 7.887q.825-.364 1.303-1.123.495-.758.495-1.65a3.15 3.15 0 0 0-.412-1.55q-.413-.743-1.073-1.123l-3.086-1.782q-.099-.065-.181-.049a.3.3 0 0 0-.165.05l-1.238.692 3.993 2.327a.6.6 0 0 1 .264.264.64.64 0 0 1 .1.363zm-3.317-8.382a.63.63 0 0 1 .726 0l3.135 1.831v-.297q0-.792-.396-1.501a2.86 2.86 0 0 0-1.105-1.155q-.71-.43-1.65-.43-.825 0-1.436.347L8.294 5.941a.36.36 0 0 0-.165.314v1.418z' />
    </svg>
  )
}

/** Anthropic's current geometric A mark. */
function AnthropicIcon() {
  return (
    <svg aria-hidden='true' fill='currentColor' height='13' viewBox='0 0 24 24' width='13'>
      <path d='M17.3041 3.541h-3.6718l6.696 16.918H24Zm-10.6082 0L0 20.459h3.7442l1.3693-3.5527h7.0052l1.3693 3.5528h3.7442L10.5363 3.5409Zm-.3712 10.2232 2.2914-5.9456 2.2914 5.9456Z' />
    </svg>
  )
}

/** GitHub Copilot mark from the provider's brand set. */
function CopilotIcon() {
  return (
    <svg aria-hidden='true' fill='currentColor' height='13' viewBox='0 0 24 24' width='13'>
      <path d='M23.922 16.997C23.061 18.492 18.063 22.02 12 22.02 5.937 22.02.939 18.492.078 16.997A.641.641 0 0 1 0 16.741v-2.869a.883.883 0 0 1 .053-.22c.372-.935 1.347-2.292 2.605-2.656.167-.429.414-1.055.644-1.517a10.098 10.098 0 0 1-.052-1.086c0-1.331.282-2.499 1.132-3.368.397-.406.89-.717 1.474-.952C7.255 2.937 9.248 1.98 11.978 1.98c2.731 0 4.767.957 6.166 2.093.584.235 1.077.546 1.474.952.85.869 1.132 2.037 1.132 3.368 0 .368-.014.733-.052 1.086.23.462.477 1.088.644 1.517 1.258.364 2.233 1.721 2.605 2.656a.841.841 0 0 1 .053.22v2.869a.641.641 0 0 1-.078.256Zm-11.75-5.992h-.344a4.359 4.359 0 0 1-.355.508c-.77.947-1.918 1.492-3.508 1.492-1.725 0-2.989-.359-3.782-1.259a2.137 2.137 0 0 1-.085-.104L4 11.746v6.585c1.435.779 4.514 2.179 8 2.179 3.486 0 6.565-1.4 8-2.179v-6.585l-.098-.104s-.033.045-.085.104c-.793.9-2.057 1.259-3.782 1.259-1.59 0-2.738-.545-3.508-1.492a4.359 4.359 0 0 1-.355-.508Zm2.328 3.25c.549 0 1 .451 1 1v2c0 .549-.451 1-1 1-.549 0-1-.451-1-1v-2c0-.549.451-1 1-1Zm-5 0c.549 0 1 .451 1 1v2c0 .549-.451 1-1 1-.549 0-1-.451-1-1v-2c0-.549.451-1 1-1Zm3.313-6.185c.136 1.057.403 1.913.878 2.497.442.544 1.134.938 2.344.938 1.573 0 2.292-.337 2.657-.751.384-.435.558-1.15.558-2.361 0-1.14-.243-1.847-.705-2.319-.477-.488-1.319-.862-2.824-1.025-1.487-.161-2.192.138-2.533.529-.269.307-.437.808-.438 1.578v.021c0 .265.021.562.063.893Zm-1.626 0c.042-.331.063-.628.063-.894v-.02c-.001-.77-.169-1.271-.438-1.578-.341-.391-1.046-.69-2.533-.529-1.505.163-2.347.537-2.824 1.025-.462.472-.705 1.179-.705 2.319 0 1.211.175 1.926.558 2.361.365.414 1.084.751 2.657.751 1.21 0 1.902-.394 2.344-.938.475-.584.742-1.44.878-2.497Z' />
    </svg>
  )
}

/** Z.AI bolt mark from the provider's brand set. */
function ZaiIcon() {
  return (
    <svg aria-hidden='true' fill='currentColor' height='13' viewBox='0 0 24 24' width='13'>
      <path d='M12.606 1.806l-1.677 2.388c-0.258 0.374-0.697 0.606-1.161 0.606h-9.162V1.794C0.594 1.806 12.606 1.806 12.606 1.806zM24 1.806L9.6 22.206 0 22.206 14.4 1.806zM11.394 22.206l1.69-2.4c0.258-0.374 0.697-0.606 1.161-0.606h9.149v3.006H11.394z' />
    </svg>
  )
}

/**
 * Self-hosted Basalt server: its state and model, GPU memory, and request load. It has no
 * usage limits, so the bars show load progress and memory rather than quota use.
 */
function BasaltSection(
  { provider, readDetails }: { provider: BasaltQuotaSnapshot; readDetails?: BasaltDetailsReader },
) {
  const [dialogTab, setDialogTab] = useState<BasaltDetailsTab | null>(null)
  // The card reads live details once per quota report, then every 5 s while Basalt is busy.
  const { report } = useBasaltDetails(readDetails, {
    enabled: Boolean(readDetails) && dialogTab === null,
    intervalMs: 5000,
    whileBusyOnly: true,
    trigger: provider.updatedAt,
    cause: 'basalt:card-live',
  })
  const reported = provider.data[0]
  const fresh = report?.details && report.fetchedAt > (provider.updatedAt ?? 0)
    ? report.details
    : undefined
  const status = fresh
    ? {
      ...fresh.status,
      ...(reported?.samplingDefaults ? { samplingDefaults: reported.samplingDefaults } : {}),
    }
    : reported
  const live = liveSummary(fresh?.live)
  const others = status?.models.filter((model) => model.id !== status.model) ?? []
  return (
    <ProviderSection icon={<BasaltIcon />} name='Basalt' provider={provider} tone='basalt'>
      {status && (
        <>
          <div className='quota-row'>
            <div className='quota-row-copy'>
              <strong title={status.model}>{status.swap?.to ?? status.model ?? 'No model'}</strong>
              <b className={basaltStateClass(status.state)}>{basaltStateLabel(status)}</b>
            </div>
            {status.samplingDefaults && (
              <small
                className='quota-row-note'
                title='Sampling defaults for requests that set none'
              >
                {formatSamplingDefaults(status.samplingDefaults)}
              </small>
            )}
            {live && <small className='quota-row-note quota-basalt-live'>{live}</small>}
            {status.state === 'loading' && status.loadPercent !== undefined && (
              <QuotaBar
                label={`${formatPercent(status.loadPercent)} loaded`}
                value={status.loadPercent}
              />
            )}
            {status.swap && (
              <small className='quota-row-note'>
                {status.swap.from ? `Swapping from ${status.swap.from}` : 'Loading'}
                {status.swap.waiting > 0 && ` · ${status.swap.waiting} waiting`}
              </small>
            )}
          </div>
          {status.gpu && status.gpu.totalMib > 0 && (
            <div className='quota-row'>
              <div className='quota-row-copy'>
                <strong>GPU memory</strong>
                <b>{formatGib(status.gpu.usedMib)} / {formatGib(status.gpu.totalMib)} GiB</b>
              </div>
              <QuotaBar
                label={`${formatGib(status.gpu.usedMib)} of ${
                  formatGib(status.gpu.totalMib)
                } GiB used`}
                value={(status.gpu.usedMib / status.gpu.totalMib) * 100}
              />
              <small className='quota-row-note'>
                {[
                  status.gpu.name,
                  status.gpu.utilPercent === undefined
                    ? undefined
                    : `${status.gpu.utilPercent} % busy`,
                  status.gpu.temperatureC === undefined
                    ? undefined
                    : `${status.gpu.temperatureC} °C`,
                ]
                  .filter(Boolean)
                  .join(' · ')}
              </small>
            </div>
          )}
          <div className='quota-row'>
            <div className='quota-row-copy'>
              <strong>Requests</strong>
              <b>{status.running} running · {status.queued} queued</b>
            </div>
            <small className='quota-row-note'>
              {[
                `${status.requests} served`,
                status.decodeTokensPerSecond === undefined
                  ? undefined
                  : `last ${Math.round(status.decodeTokensPerSecond)} tok/s`,
                status.lastRequestAt === undefined
                  ? undefined
                  : `at ${formatNow(status.lastRequestAt)}`,
              ]
                .filter(Boolean)
                .join(' · ')}
            </small>
          </div>
          {others.length > 0 && (
            <p className='quota-basalt-models'>
              {others.map((model) => `${model.id} (${basaltModelLabel(model.status)})`).join(', ')}
            </p>
          )}
        </>
      )}
      <nav aria-label='Basalt details' className='quota-basalt-links'>
        {readDetails && basaltDetailLinks.map((link) => (
          <button
            key={link.tab}
            onClick={() => setDialogTab(link.tab)}
            type='button'
          >
            {link.label}
          </button>
        ))}
        <a href={provider.statusUrl} rel='noopener' target='_blank'>Status page</a>
      </nav>
      {dialogTab && readDetails && (
        <BasaltDetailsDialog
          initialTab={dialogTab}
          onClose={() => setDialogTab(null)}
          read={readDetails}
          statusUrl={provider.statusUrl}
        />
      )}
    </ProviderSection>
  )
}

const basaltDetailLinks: { tab: BasaltDetailsTab; label: string }[] = [
  { tab: 'requests', label: 'Requests' },
  { tab: 'performance', label: 'Performance' },
  { tab: 'hardware', label: 'Hardware' },
  { tab: 'log', label: 'Log' },
]

function basaltStateLabel(status: BasaltServerStatus): string {
  if (status.state === 'loading') {
    return status.loadPercent === undefined
      ? 'Loading'
      : `Loading ${formatPercent(status.loadPercent)}`
  }
  if (status.state === 'ready') return 'Ready'
  if (status.state === 'asleep') return 'Asleep'
  return 'Unloaded'
}

function basaltStateClass(state: BasaltServerStatus['state']): string | undefined {
  if (state === 'ready') return 'quota-value-on-track'
  if (state === 'loading') return 'quota-value-caution'
  return undefined
}

function basaltModelLabel(status: BasaltServerStatus['models'][number]['status']): string {
  return status === 'unknown' ? 'status unknown' : status
}

function formatSamplingDefaults(defaults: BasaltSamplingDefaults): string {
  return (['temperature', 'top_p', 'top_k', 'min_p'] as const)
    .flatMap((name) =>
      defaults[name] === undefined
        ? []
        : [`${name === 'temperature' ? 'temp' : name} ${defaults[name]}`]
    )
    .join(' · ')
}

function formatGib(mib: number): string {
  return new Intl.NumberFormat(navigator.language, { maximumFractionDigits: 1 })
    .format(mib / 1024)
}

function BasaltIcon() {
  return (
    <svg aria-hidden='true' fill='currentColor' height='13' viewBox='0 0 24 24' width='13'>
      <path d='M4 4h16v6H4zm2 2v2h2V6zM4 14h16v6H4zm2 2v2h2v-2z' />
    </svg>
  )
}

/** Rounded Q monogram for the Qwen brand. */
function QwenIcon() {
  return (
    <svg aria-hidden='true' fill='currentColor' height='13' viewBox='0 0 24 24' width='13'>
      <path d='M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20M12 5.5a6.5 6.5 0 1 1 0 13 6.5 6.5 0 0 1 0-13M17 15.3l4.7 4.7-0.7 0.7L16.3 16z' />
    </svg>
  )
}

function glmLabel(kind: string): string {
  if (kind === 'session') return fiveHourLimitLabel
  if (kind === 'weekly') return weeklyLimitLabel
  if (kind === 'web-searches') return monthlyWebSearchesLabel
  return kind
}

function qwenWindowLabel(period: '5h' | '7d' | 'monthly'): string {
  if (period === '5h') return fiveHourLimitLabel
  if (period === '7d') return weeklyLimitLabel
  return monthlyLimitLabel
}

/**
 * Monthly windows are subscription-cycle anchored at their reset time: the
 * period runs from one month before the reset to the reset itself, so the
 * elapsed text uses the actual days of that span.
 */
function formatMonthUsage(
  usedPercent: number,
  periodProgress: number | undefined,
  resetsAt: number | undefined,
): string {
  const usage = `${formatPercent(usedPercent)} used`
  if (periodProgress === undefined || !resetsAt) return usage
  const start = new Date(resetsAt)
  start.setUTCMonth(start.getUTCMonth() - 1)
  const days = Math.max(1, Math.round((resetsAt - start.getTime()) / dayMs))
  const elapsed = days * Math.max(0, Math.min(100, periodProgress)) / 100
  return `${formatPeriodNumber(elapsed)} of ${days} days - ${usage}`
}

function QuotaBar(
  {
    label,
    pace,
    paceBands,
    periodProgress,
    value,
  }: {
    label: string
    pace?: QuotaUsagePace
    paceBands?: QuotaUsagePaceBands
    periodProgress?: number
    value: number
  },
) {
  const bounded = Math.min(100, Math.max(0, value))
  const period = periodProgress === undefined
    ? undefined
    : Math.min(100, Math.max(0, periodProgress))
  const fillStyle = usageFillStyle(bounded, paceBands)
  return (
    <div className='quota-bar-row'>
      <div
        aria-label={period === undefined
          ? (pace ? `${label}; ${paceLabel(pace)}` : label)
          : `${label}; ${formatPercent(period)} of the period elapsed${
            pace ? `; ${paceLabel(pace)}` : ''
          }`}
        aria-valuemax={100}
        aria-valuemin={0}
        aria-valuenow={Math.round(bounded)}
        className='quota-bar'
        role='progressbar'
      >
        {period !== undefined && (
          <span
            aria-hidden='true'
            className='quota-bar-period'
            style={{ width: `${Math.max(1, period)}%` }}
          />
        )}
        <span className='quota-bar-usage' style={fillStyle} />
      </div>
    </div>
  )
}

/** Updates elapsed-period bars even when quota data is not refreshed. */
function useCurrentTime(): number {
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    const interval = window.setInterval(() => setNow(Date.now()), 60_000)
    return () => window.clearInterval(interval)
  }, [])
  return now
}

const dayMs = 86_400_000

/** Shows when Z.AI's ×3 peak pricing applies across the local day. */
function GlmPeakHoursBar({ now }: { now: number }) {
  const { dayStart, nowFraction, peakSegments } = glmPeakDay(
    now,
    -new Date(now).getTimezoneOffset(),
  )
  const windowLabel = peakSegments
    .map((segment) =>
      `${formatHour(dayStart + segment.start * dayMs)}–${
        formatHour(dayStart + segment.end * dayMs)
      }`
    )
    .join(' + ')
  const inPeak = peakSegments.some((s) => nowFraction >= s.start && nowFraction < s.end)
  const markers = hourMarkers(dayStart, peakSegments)
  return (
    <div className='quota-peak'>
      <h3>Pricing</h3>
      <div aria-hidden='true' className='quota-peak-labels'>
        {markers.map((marker) => (
          <span
            className={`quota-peak-hour${marker.edge ? ` quota-peak-hour-${marker.edge}` : ''}`}
            key={marker.fraction}
            style={{ left: `${marker.fraction * 100}%` }}
          >
            {marker.label}
          </span>
        ))}
      </div>
      <div
        aria-label={`Z.AI peak pricing ×3 on Singapore weekdays between ${windowLabel} local time; currently ${
          inPeak ? 'in peak hours' : 'off-peak'
        }`}
        className='quota-peak-track'
        role='img'
      >
        {[0.25, 0.5, 0.75].map((tick) => (
          <span className='quota-peak-tick' key={tick} style={{ left: `${tick * 100}%` }} />
        ))}
        {peakSegments.map((segment) => (
          <span
            className={`quota-peak-block${
              nowFraction >= segment.start && nowFraction < segment.end ? ' active' : ''
            }`}
            key={`${segment.start}-${segment.end}`}
            style={{
              left: `${segment.start * 100}%`,
              width: `${(segment.end - segment.start) * 100}%`,
            }}
          />
        ))}
        <span className='quota-peak-now' style={{ left: `${nowFraction * 100}%` }} />
      </div>
      <div aria-hidden='true' className='quota-peak-labels'>
        {peakSegments.map((segment) => (
          <span
            className='quota-peak-word'
            key={`${segment.start}-${segment.end}`}
            style={{ left: `${(segment.start + segment.end) / 2 * 100}%` }}
          >
            peak
          </span>
        ))}
      </div>
      <small className='quota-peak-note'>{peakNote(windowLabel)}</small>
    </div>
  )
}

/**
 * The weekday peak window in the user's zone. The panel footer states the
 * timezone once, so the note only needs the local times.
 */
function peakNote(windowLabel: string): string {
  return `Peak hours: Mon-Fri, ${windowLabel}.`
}

const fixedMarkerHours = [0, 4, 8, 12, 16, 20, 24]
// A fixed hour closer to a peak boundary than this would collide with its label
// in the narrowest panel the sidebar allows.
const crowdedMarkerHours = 2

interface PeakHourMarker {
  edge: 'end' | 'start' | undefined
  fraction: number
  label: string
}

/** Hour labels every four hours, plus peak boundaries that fall between them. */
function hourMarkers(
  dayStart: number,
  peakSegments: ReadonlyArray<{ end: number; start: number }>,
): PeakHourMarker[] {
  const boundaries = peakSegments.flatMap((segment) => [segment.start, segment.end])
  const byFraction = new Map<number, PeakHourMarker>()
  for (const hour of fixedMarkerHours) {
    const fraction = hour / 24
    if (boundaries.some((boundary) => Math.abs(boundary - fraction) * 24 < crowdedMarkerHours)) {
      continue
    }
    byFraction.set(fraction, {
      fraction,
      label: hour === 24 ? '24' : formatHourShort(dayStart + hour * 3_600_000),
      edge: hour === 0 ? 'start' : hour === 24 ? 'end' : undefined,
    })
  }
  for (const segment of peakSegments) {
    for (const fraction of [segment.start, segment.end]) {
      if (!byFraction.has(fraction)) {
        byFraction.set(fraction, {
          fraction,
          label: formatHourShort(dayStart + fraction * dayMs),
          edge: fraction <= 0 ? 'start' : fraction >= 1 ? 'end' : undefined,
        })
      }
    }
  }
  return [...byFraction.values()].sort((left, right) => left.fraction - right.fraction)
}

function usageFillStyle(
  value: number,
  paceBands: QuotaUsagePaceBands | undefined,
): { background?: string; width: string } {
  if (!paceBands || value === 0) return { width: `${value}%` }
  const onTrackStop = Math.min(100, paceBands.onTrackLimit / value * 100)
  const cautionStop = Math.min(100, paceBands.cautionLimit / value * 100)
  return {
    width: `${value}%`,
    background:
      `linear-gradient(to right, var(--success) 0 ${onTrackStop}%, var(--warning) ${onTrackStop}% ${cautionStop}%, var(--danger) ${cautionStop}% 100%)`,
  }
}

function paceLabel(pace: QuotaUsagePace): string {
  if (pace === 'on-track') return 'comfortably within the period pace'
  if (pace === 'caution') return 'near or slightly ahead of the period pace'
  return 'well ahead of the period pace'
}

function QuotaSkeleton() {
  return (
    <div aria-label='Loading quotas' className='quota-skeleton' role='status'>
      <span />
      <span />
      <span />
    </div>
  )
}

function formatRelativeDate(timestamp: number): string {
  const elapsedMinutes = Math.max(0, Math.round((Date.now() - timestamp) / 60_000))
  if (elapsedMinutes < 1) return 'just now'
  if (elapsedMinutes < 60) return `${elapsedMinutes}m ago`
  return new Intl.DateTimeFormat(navigator.language, { dateStyle: 'short', timeStyle: 'short' })
    .format(timestamp)
}

function formatReset(timestamp: number): string {
  // The panel footer names the timezone once, so per-row times omit it.
  return new Intl.DateTimeFormat(navigator.language, {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
  })
    .format(timestamp)
}

function formatNow(timestamp: number): string {
  return new Intl.DateTimeFormat(navigator.language, {
    hour: '2-digit',
    minute: '2-digit',
    timeZoneName: 'short',
  })
    .format(timestamp)
}

function formatNowDate(timestamp: number): string {
  return new Intl.DateTimeFormat(navigator.language, {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  })
    .format(timestamp)
}

function formatHour(timestamp: number): string {
  return new Intl.DateTimeFormat(navigator.language, { hour: '2-digit', minute: '2-digit' })
    .format(timestamp)
}

function formatHourShort(timestamp: number): string {
  return new Intl.DateTimeFormat(navigator.language, { hour: '2-digit', hourCycle: 'h23' })
    .format(timestamp)
}

function formatPercent(value: number): string {
  return `${
    new Intl.NumberFormat(navigator.language, { maximumFractionDigits: 1 }).format(value)
  } %`
}

function formatQuotaUsage(
  usedPercent: number,
  periodProgress: number | undefined,
  period: '5h' | '7d' | 'session' | 'weekly',
): string {
  const usage = `${
    new Intl.NumberFormat(navigator.language, { maximumFractionDigits: 1 }).format(usedPercent)
  }% used`
  if (periodProgress === undefined) return usage
  const shortWindow = period === '5h' || period === 'session'
  const total = shortWindow ? 5 : 7
  const elapsed = total * Math.max(0, Math.min(100, periodProgress)) / 100
  return `${formatPeriodNumber(elapsed)} of ${total} ${shortWindow ? 'hours' : 'days'} - ${usage}`
}

function formatPeriodNumber(value: number): string {
  return new Intl.NumberFormat(navigator.language, { maximumFractionDigits: 1 }).format(value)
}

function formatNumber(value: number): string {
  return new Intl.NumberFormat(navigator.language, { maximumFractionDigits: 0 }).format(value)
}

/** Credits are money, so they keep the provider currency; whole amounts drop decimals. */
function formatCredits(credits: AnthropicQuotaCredits): string {
  try {
    return new Intl.NumberFormat(navigator.language, {
      style: 'currency',
      currency: credits.currency,
      minimumFractionDigits: Number.isInteger(credits.used) ? 0 : 2,
      maximumFractionDigits: 2,
    })
      .format(credits.used)
  } catch {
    return `${formatPeriodNumber(credits.used)} ${credits.currency}`
  }
}
