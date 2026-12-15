import type { AnthropicQuotaCredits } from '../../../../shared/types.ts'
import type { ProviderComponentProps } from '../provider-components.ts'
import { quotaPeriodProgress } from '../quota/quota-display.ts'
import {
  formatNumber,
  formatPercent,
  formatPeriodNumber,
  formatQuotaUsage,
  formatReset,
} from '../quota/quota-format.ts'
import { QuotaReading, QuotaWindowRow } from '../quota/QuotaParts.tsx'

/**
 * Claude five-hour, weekly, and model-scoped weekly windows, banked limit resets (display-only;
 * redemption stays on claude.ai), and usage-credit spend.
 */
export default function Anthropic({ now, quotas }: ProviderComponentProps) {
  if (!quotas) return null
  const reading = quotas.anthropic
  const resets = reading.resets
  const credits = reading.credits
  return (
    <QuotaReading provider={reading}>
      {reading.data.map((window) => {
        const period = window.kind === 'five-hour' ? '5h' : '7d'
        const periodProgress = quotaPeriodProgress(period, window.resetsAt, now)
        return (
          <QuotaWindowRow
            barLabel={`${formatPercent(window.usedPercent)} used`}
            key={`${window.kind}:${window.label}`}
            periodProgress={periodProgress}
            resetsAt={window.resetsAt}
            title={window.label}
            usedPercent={window.usedPercent}
            valueText={formatQuotaUsage(window.usedPercent, periodProgress, period)}
          >
            {window.allowancePercentOfWeekly !== undefined && (
              <small className='quota-row-note'>
                Up to {formatNumber(window.allowancePercentOfWeekly)}% of your weekly limit
              </small>
            )}
          </QuotaWindowRow>
        )
      })}
      {resets && (
        <div className='quota-resets quota-resets-grants'>
          <span>
            {resets.availableCount} limit reset
            {resets.availableCount === 1 ? '' : 's'} available
            {resets.grants.map((grant) => (
              <em key={grant.label}>
                {grant.label}
                {grant.expiresAt && ` - expires ${formatReset(grant.expiresAt)}`}
              </em>
            ))}
          </span>
        </div>
      )}
      {credits && (
        <div className='quota-resets'>
          <span>Usage credits{credits.enabled ? '' : ' (off)'}</span>
          <b>{formatCredits(credits)} used</b>
        </div>
      )}
    </QuotaReading>
  )
}

/** Anthropic's current geometric A mark. */
export function Icon() {
  return (
    <svg aria-hidden='true' fill='currentColor' height='13' viewBox='0 0 24 24' width='13'>
      <path d='M17.3041 3.541h-3.6718l6.696 16.918H24Zm-10.6082 0L0 20.459h3.7442l1.3693-3.5527h7.0052l1.3693 3.5528h3.7442L10.5363 3.5409Zm-.3712 10.2232 2.2914-5.9456 2.2914 5.9456Z' />
    </svg>
  )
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
