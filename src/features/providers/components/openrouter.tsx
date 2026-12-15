import type { OpenRouterQuotaReading } from '../../../../shared/types.ts'
import type { ProviderComponentProps } from '../provider-components.ts'
import { QuotaBar, QuotaReading } from '../quota/QuotaParts.tsx'

/**
 * OpenRouter's prepaid credit: what is left of everything purchased, as a bar of the share used,
 * and what the key Pi uses has spent today, this week, and this month.
 */
export default function OpenRouter({ quotas }: ProviderComponentProps) {
  if (!quotas) return null
  const reading = quotas.openrouter
  return (
    <QuotaReading provider={reading}>
      {reading.data.map((credit) => <CreditRows credit={credit} key='credit' />)}
    </QuotaReading>
  )
}

function CreditRows({ credit }: { credit: OpenRouterQuotaReading }) {
  const remaining = Math.max(0, credit.totalCredits - credit.totalUsage)
  const usedPercent = credit.totalCredits > 0 ? credit.totalUsage / credit.totalCredits * 100 : 100
  const spend = [
    ['Today', credit.usageDaily],
    ['Week', credit.usageWeekly],
    ['Month', credit.usageMonthly],
  ]
    .flatMap(([label, amount]) =>
      typeof amount === 'number' ? [`${label} ${formatDollars(amount)}`] : []
    )
  return (
    <>
      <div className='quota-row'>
        <div className='quota-row-copy'>
          <strong>Credit</strong>
          <b className={remaining <= 0 ? 'quota-value-high' : undefined}>
            {formatDollars(remaining)} left of {formatDollars(credit.totalCredits)}
          </b>
        </div>
        <QuotaBar
          label={`${formatDollars(credit.totalUsage)} of ${
            formatDollars(credit.totalCredits)
          } credit used`}
          value={usedPercent}
        />
        {spend.length > 0 && <small className='quota-row-note'>Spent · {spend.join(' · ')}</small>}
      </div>
      {credit.keyLimit !== undefined && (
        <div className='quota-row'>
          <div className='quota-row-copy'>
            <strong>Key limit</strong>
            <b>
              {formatDollars(credit.keyLimitRemaining ?? 0)} left of{' '}
              {formatDollars(credit.keyLimit)}
            </b>
          </div>
          <QuotaBar
            label={`${formatDollars(credit.keyLimitRemaining ?? 0)} of ${
              formatDollars(credit.keyLimit)
            } key limit left`}
            value={credit.keyLimit > 0
              ? (credit.keyLimit - (credit.keyLimitRemaining ?? 0)) / credit.keyLimit * 100
              : 100}
          />
        </div>
      )}
    </>
  )
}

/** Cents for real amounts; spend below one cent still reads as more than nothing. */
function formatDollars(amount: number): string {
  const dollars = new Intl.NumberFormat(navigator.language, {
    style: 'currency',
    currency: 'USD',
    currencyDisplay: 'narrowSymbol',
  })
  return amount > 0 && amount < 0.005 ? `<${dollars.format(0.01)}` : dollars.format(amount)
}

/** OpenRouter's routing mark (Simple Icons), in theme colour. */
export function Icon() {
  return (
    <svg aria-hidden='true' fill='currentColor' height='13' viewBox='0 0 24 24' width='13'>
      <path d='M16.778 1.844v1.919q-.569-.026-1.138-.032-.708-.008-1.415.037c-1.93.126-4.023.728-6.149 2.237-2.911 2.066-2.731 1.95-4.14 2.75-.396.223-1.342.574-2.185.798-.841.225-1.753.333-1.751.333v4.229s.768.108 1.61.333c.842.224 1.789.575 2.185.799 1.41.798 1.228.683 4.14 2.75 2.126 1.509 4.22 2.11 6.148 2.236.88.058 1.716.041 2.555.005v1.918l7.222-4.168-7.222-4.17v2.176c-.86.038-1.611.065-2.278.021-1.364-.09-2.417-.357-3.979-1.465-2.244-1.593-2.866-2.027-3.68-2.508.889-.518 1.449-.906 3.822-2.59 1.56-1.109 2.614-1.377 3.978-1.466.667-.044 1.418-.017 2.278.02v2.176L24 6.014Z' />
    </svg>
  )
}
