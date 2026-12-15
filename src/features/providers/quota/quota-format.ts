/** Locale formatting shared by provider quota components. Reset times omit the zone; the panel footer states it once. */

export const dayMs = 86_400_000

export function formatRelativeDate(timestamp: number): string {
  const elapsedMinutes = Math.max(0, Math.round((Date.now() - timestamp) / 60_000))
  if (elapsedMinutes < 1) return 'just now'
  if (elapsedMinutes < 60) return `${elapsedMinutes}m ago`
  return new Intl.DateTimeFormat(navigator.language, { dateStyle: 'short', timeStyle: 'short' })
    .format(timestamp)
}

export function formatReset(timestamp: number): string {
  return new Intl.DateTimeFormat(navigator.language, {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
  })
    .format(timestamp)
}

/**
 * Reset time short enough to sit beside its bar: weekday and time within the coming week,
 * where the weekday is unambiguous, otherwise day and month. The full time is the row's hover text.
 */
export function formatShortReset(timestamp: number, now = Date.now()): string {
  const withinWeek = timestamp - now < 6 * dayMs
  return new Intl.DateTimeFormat(
    navigator.language,
    withinWeek
      ? { weekday: 'short', hour: '2-digit', minute: '2-digit' }
      : { day: 'numeric', month: 'short' },
  )
    .format(timestamp)
}

export function formatNow(timestamp: number): string {
  return new Intl.DateTimeFormat(navigator.language, {
    hour: '2-digit',
    minute: '2-digit',
    timeZoneName: 'short',
  })
    .format(timestamp)
}

export function formatNowDate(timestamp: number): string {
  return new Intl.DateTimeFormat(navigator.language, {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  })
    .format(timestamp)
}

export function formatHour(timestamp: number): string {
  return new Intl.DateTimeFormat(navigator.language, { hour: '2-digit', minute: '2-digit' })
    .format(timestamp)
}

export function formatHourShort(timestamp: number): string {
  return new Intl.DateTimeFormat(navigator.language, { hour: '2-digit', hourCycle: 'h23' })
    .format(timestamp)
}

export function formatPercent(value: number): string {
  return `${
    new Intl.NumberFormat(navigator.language, { maximumFractionDigits: 1 }).format(value)
  } %`
}

export function formatQuotaUsage(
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

/**
 * Monthly windows are subscription-cycle anchored at their reset time: the
 * period runs from one month before the reset to the reset itself, so the
 * elapsed text uses the actual days of that span.
 */
export function formatMonthUsage(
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

export function formatPeriodNumber(value: number): string {
  return new Intl.NumberFormat(navigator.language, { maximumFractionDigits: 1 }).format(value)
}

export function formatNumber(value: number): string {
  return new Intl.NumberFormat(navigator.language, { maximumFractionDigits: 0 }).format(value)
}
