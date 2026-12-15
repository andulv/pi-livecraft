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
 * OpenCode Go's rolling 5-hour, weekly, and monthly limits. The 5-hour limit is 20% and the
 * weekly limit 50% of the monthly allowance; the monthly window follows the billing cycle.
 */
export default function OpencodeGo({ now, quotas }: ProviderComponentProps) {
  if (!quotas) return null
  const reading = quotas.opencodeGo
  return (
    <QuotaReading provider={reading}>
      {reading.data.map((window) => {
        const periodProgress = window.period === 'monthly'
          ? monthlyPeriodProgress(window.resetsAt, now)
          : quotaPeriodProgress(window.period, window.resetsAt, now)
        const usage = window.period === 'monthly'
          ? formatMonthUsage(window.usedPercent, periodProgress, window.resetsAt)
          : formatQuotaUsage(window.usedPercent, periodProgress, window.period)
        return (
          <QuotaWindowRow
            barLabel={`${formatPercent(window.usedPercent)} used${
              window.limited ? '; rate-limited' : ''
            }`}
            key={window.period}
            periodProgress={periodProgress}
            resetsAt={window.resetsAt}
            title={window.period === '5h'
              ? fiveHourLimitLabel
              : window.period === '7d'
              ? weeklyLimitLabel
              : monthlyLimitLabel}
            usedPercent={window.usedPercent}
            valueText={window.limited ? `Limit reached - ${usage}` : usage}
          />
        )
      })}
    </QuotaReading>
  )
}

/** OpenCode's mark from its site favicon: a frame with a lighter lower block, in theme colour. */
export function Icon() {
  return (
    <svg aria-hidden='true' fill='currentColor' height='13' viewBox='96 96 320 320' width='13'>
      <path d='M320 224V352H192V224H320Z' opacity='0.45' />
      <path
        clipRule='evenodd'
        d='M384 416H128V96H384V416ZM320 160H192V352H320V160Z'
        fillRule='evenodd'
      />
    </svg>
  )
}
