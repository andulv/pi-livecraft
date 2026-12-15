import { type ReactNode, useState } from 'react'
import { quotaAutostartEnvironment } from '../../../../shared/quota-autostart.ts'
import { Tooltip } from '../../../components/Tooltip.tsx'
import type { QuotaProviderSnapshot, QuotaSnapshot } from '../../../../shared/types.ts'
import { formatPercent, formatReset, formatShortReset } from './quota-format.ts'
import {
  quotaUsagePace,
  quotaUsagePaceBands,
  type QuotaUsagePace,
  type QuotaUsagePaceBands,
} from './quota-display.ts'

/**
 * Frames one provider's quota reading inside its provider card: a stale marker, the provider's
 * error, and an explicit empty state. It never invents a missing limit or treats absent data as zero.
 */
export function QuotaReading(
  { children, hideError, provider }: {
    children: ReactNode
    /** Replaces the generic error line when the component renders its own action. */
    hideError?: boolean
    provider: QuotaProviderSnapshot<unknown>
  },
) {
  return (
    <div className='quota-reading'>
      {provider.stale && <span className='quota-stale'>Stale reading</span>}
      {children}
      {provider.data.length === 0 && !provider.error && (
        <p className='quota-provider-empty'>No quota data available.</p>
      )}
      {provider.error && !hideError && <p className='quota-error' role='status'>{provider.error}
      </p>}
    </div>
  )
}

/**
 * One usage window: title, value, a bar whose colour bands follow the elapsed period when one is
 * known with the reset time beside it, and any provider-specific notes and actions.
 */
export function QuotaWindowRow(
  { actions, barLabel, children, periodProgress, resetsAt, title, usedPercent, valueText }: {
    /** Rendered after the notes, such as a reset redemption row. */
    actions?: ReactNode
    barLabel: string
    /** Notes rendered under the bar. */
    children?: ReactNode
    /** Percentage of the period elapsed; absent when the period is unknown. */
    periodProgress?: number
    resetsAt?: number
    title: ReactNode
    usedPercent: number
    valueText: string
  },
) {
  const paceBands = periodProgress === undefined ? undefined : quotaUsagePaceBands(periodProgress)
  const pace = paceBands === undefined
    ? undefined
    : quotaUsagePace(usedPercent, periodProgress ?? 0)
  return (
    <div className='quota-row'>
      <div className='quota-row-copy'>
        <strong>{title}</strong>
        <b className={pace ? `quota-value-${pace}` : undefined}>{valueText}</b>
      </div>
      <div className='quota-bar-line'>
        <QuotaBar
          label={barLabel}
          pace={pace}
          paceBands={paceBands}
          periodProgress={periodProgress}
          value={usedPercent}
        />
        {resetsAt && (
          <time
            className='quota-reset-time'
            dateTime={new Date(resetsAt).toISOString()}
            title={`Resets ${formatReset(resetsAt)}`}
          >
            ↻ {formatShortReset(resetsAt)}
          </time>
        )}
      </div>
      {children}
      {actions}
    </div>
  )
}

export function QuotaBar(
  { label, pace, paceBands, periodProgress, value }: {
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

export function ResetRow(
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

/**
 * Quota controls shared by every provider component: the application-wide autostart setting
 * and the bar legend.
 */
export function QuotaSettings(
  { onAutostartChange, quotas }: {
    onAutostartChange: (enabled: boolean) => Promise<void>
    quotas: QuotaSnapshot
  },
) {
  const [saving, setSaving] = useState(false)
  const autostart = quotas.autostart

  async function change(enabled: boolean): Promise<void> {
    setSaving(true)
    try {
      await onAutostartChange(enabled)
    } finally {
      setSaving(false)
    }
  }

  // The standard explanation is the hover text; only a state worth noticing takes a line.
  const note = autostart?.overridden
    ? `Controlled by ${quotaAutostartEnvironment}`
    : !autostart?.available
    ? 'Open a Pi session once to make this setting available.'
    : autostart.running
    ? 'Starting one inactive provider period…'
    : undefined
  return (
    <div className='quota-toolbar'>
      <label
        className='quota-autostart'
        title='Uses one minimal request per inactive 5-hour or weekly plan.'
      >
        <input
          checked={autostart?.enabled ?? false}
          disabled={saving || !autostart?.available || autostart.overridden}
          onChange={(event) => void change(event.currentTarget.checked)}
          type='checkbox'
        />
        <span>
          <strong>Autostart unused periods</strong>
          {note && <small>{note}</small>}
        </span>
      </label>
      {autostart?.error && <p className='quota-autostart-error' role='status'>{autostart.error}</p>}
      <div className='quota-legend' aria-label='Quota chart legend'>
        <span>
          <i className='quota-legend-usage' />Usage
        </span>
        <span>
          <i className='quota-legend-period' />Elapsed
        </span>
      </div>
      {autostart?.error && <p className='quota-autostart-error' role='status'>{autostart.error}</p>}
    </div>
  )
}
