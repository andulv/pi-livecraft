import {
  fiveHourLimitLabel,
  monthlyWebSearchesLabel,
  weeklyLimitLabel,
} from '../../../../shared/quota-window-labels.ts'
import type { ProviderComponentProps } from '../provider-components.ts'
import { glmPeakDay, quotaPeriodProgress } from '../quota/quota-display.ts'
import {
  dayMs,
  formatHour,
  formatHourShort,
  formatNumber,
  formatPercent,
  formatQuotaUsage,
} from '../quota/quota-format.ts'
import { QuotaReading, QuotaWindowRow, ResetRow } from '../quota/QuotaParts.tsx'
import { useQuotaReset } from '../quota/quota-hooks.ts'

/**
 * GLM (Z.AI) five-hour, weekly, and monthly web-search windows, ZCode reset cards per window,
 * and the peak-pricing hours on a local-day bar.
 */
export default function Zai({ now, onQuotaReset, quotas }: ProviderComponentProps) {
  const reset = useQuotaReset(onQuotaReset)
  if (!quotas) return null
  const reading = quotas.glm
  const resets = reading.resets
  return (
    <QuotaReading provider={reading}>
      {reading.data.map((window) => {
        const isPercent = window.kind === 'session' || window.kind === 'weekly'
        const periodProgress = quotaPeriodProgress(window.kind, window.resetsAt, now)
        const used = window.used ?? 0
        const limit = window.limit ?? 0
        const resetCards = window.kind === 'session'
          ? resets?.fiveHour
          : window.kind === 'weekly'
          ? resets?.week
          : undefined
        const target = window.kind === 'session' ? 'glm-five-hour' : 'glm-week'
        const resetLabel = window.kind === 'session' ? '5-hour reset' : 'weekly reset'
        return (
          <QuotaWindowRow
            actions={resetCards && resetCards.availableCount > 0 && (
              <ResetRow
                compact
                count={resetCards.availableCount}
                disabled={quotas.sessionRequired}
                expiry={resetCards.nearestExpiry}
                label={resetLabel}
                onUse={() =>
                  reset.redeem(target, `Z.AI ${resetLabel} card`, resetCards.availableCount)}
                using={reset.using === target}
              />
            )}
            barLabel={isPercent
              ? `${formatPercent(window.usedPercent ?? 0)} used`
              : `${formatNumber(used)} used of ${formatNumber(limit)}`}
            key={window.kind}
            periodProgress={isPercent ? periodProgress : undefined}
            resetsAt={window.resetsAt}
            title={glmLabel(window.kind)}
            usedPercent={isPercent ? window.usedPercent ?? 0 : limit ? used / limit * 100 : 0}
            valueText={isPercent
              ? formatQuotaUsage(
                window.usedPercent ?? 0,
                periodProgress,
                window.kind === 'session' ? 'session' : 'weekly',
              )
              : `${formatNumber(used)} / ${formatNumber(limit)}`}
          />
        )
      })}
      {reading.data.length > 0 && <GlmPeakHoursBar now={now} />}
      {reading.resetsError && <p className='quota-error' role='status'>{reading.resetsError}</p>}
      {reset.error && <p className='quota-error' role='status'>{reset.error}</p>}
    </QuotaReading>
  )
}

/** Z.AI bolt mark from the provider's brand set. */
export function Icon() {
  return (
    <svg aria-hidden='true' fill='currentColor' height='13' viewBox='0 0 24 24' width='13'>
      <path d='M12.606 1.806l-1.677 2.388c-0.258 0.374-0.697 0.606-1.161 0.606h-9.162V1.794C0.594 1.806 12.606 1.806 12.606 1.806zM24 1.806L9.6 22.206 0 22.206 14.4 1.806zM11.394 22.206l1.69-2.4c0.258-0.374 0.697-0.606 1.161-0.606h9.149v3.006H11.394z' />
    </svg>
  )
}

function glmLabel(kind: string): string {
  if (kind === 'session') return fiveHourLimitLabel
  if (kind === 'weekly') return weeklyLimitLabel
  if (kind === 'web-searches') return monthlyWebSearchesLabel
  return kind
}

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
      {/* The panel footer states the timezone once, so the note only needs local times. */}
      <small className='quota-peak-note'>Peak hours: Mon-Fri, {windowLabel}.</small>
    </div>
  )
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
