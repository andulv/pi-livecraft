import { useEffect, useRef, useState } from 'react'
import { getQwenLoginState, type QwenLoginState, startQwenLogin } from '../../../api.ts'
import { Tooltip } from '../../../components/Tooltip.tsx'
import {
  fiveHourLimitLabel,
  monthlyLimitLabel,
  weeklyLimitLabel,
} from '../../../../shared/quota-window-labels.ts'
import type { ProviderComponentProps } from '../provider-components.ts'
import { monthlyPeriodProgress, quotaPeriodProgress } from '../quota/quota-display.ts'
import { formatMonthUsage, formatPercent, formatQuotaUsage } from '../quota/quota-format.ts'
import { QuotaReading, QuotaWindowRow } from '../quota/QuotaParts.tsx'

/**
 * Qwen Token Plan five-hour, weekly, and monthly windows, read through the Bailian console
 * session. The other Qwen Token Plan provider ids re-export this module.
 */
export default function QwenTokenPlan({ now, onQuotaRefresh, quotas }: ProviderComponentProps) {
  if (!quotas) return null
  const reading = quotas.qwen
  return (
    <QuotaReading hideError={!!reading.error} provider={reading}>
      {reading.data.map((window) => {
        const periodProgress = window.period === 'monthly'
          ? monthlyPeriodProgress(window.resetsAt, now)
          : quotaPeriodProgress(window.period, window.resetsAt, now)
        return (
          <QuotaWindowRow
            barLabel={`${formatPercent(window.usedPercent)} used`}
            key={window.period}
            periodProgress={periodProgress}
            resetsAt={window.resetsAt}
            title={qwenWindowLabel(window.period)}
            usedPercent={window.usedPercent}
            valueText={window.period === 'monthly'
              ? formatMonthUsage(window.usedPercent, periodProgress, window.resetsAt)
              : formatQuotaUsage(window.usedPercent, periodProgress, window.period)}
          />
        )
      })}
      {reading.error && (
        <QwenSignIn
          error={reading.error}
          onSignedIn={() => void onQuotaRefresh()}
        />
      )}
    </QuotaReading>
  )
}

/** Rounded Q monogram for the Qwen brand. */
export function Icon() {
  return (
    <svg aria-hidden='true' fill='currentColor' height='13' viewBox='0 0 24 24' width='13'>
      <path d='M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20M12 5.5a6.5 6.5 0 1 1 0 13 6.5 6.5 0 0 1 0-13M17 15.3l4.7 4.7-0.7 0.7L16.3 16z' />
    </svg>
  )
}

function qwenWindowLabel(period: '5h' | '7d' | 'monthly'): string {
  if (period === '5h') return fiveHourLimitLabel
  if (period === '7d') return weeklyLimitLabel
  return monthlyLimitLabel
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
