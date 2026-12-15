import type { BasaltLive } from '../../../../../shared/basalt-details.ts'

/** 950 → "950", 12_345 → "12.3k", 262_144 → "262k", 1_250_000 → "1.25M". */
export function formatTokens(value: number): string {
  if (value >= 1_000_000) return `${trim(value / 1_000_000, 2)}M`
  if (value >= 10_000) return `${Math.round(value / 1000)}k`
  if (value >= 1000) return `${trim(value / 1000, 1)}k`
  return `${Math.round(value)}`
}

export function formatBytes(bytes: number): string {
  const gib = bytes / 1024 ** 3
  return gib >= 1 ? `${trim(gib, 1)} GiB` : `${Math.round(bytes / 1024 ** 2)} MiB`
}

export function formatDuration(ms: number): string {
  const seconds = ms / 1000
  if (seconds < 60) return `${trim(seconds, 1)} s`
  const minutes = seconds / 60
  if (minutes < 60) return `${trim(minutes, 1)} min`
  return `${trim(minutes / 60, 1)} h`
}

export function formatPercentValue(fraction: number): string {
  return `${trim(fraction * 100, 1)} %`
}

export function formatClock(timestamp: number): string {
  return new Intl.DateTimeFormat(navigator.language, {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  })
    .format(timestamp)
}

/** Whether Basalt reports work: a request reading, generating, queued, or a model loading. */
export function liveBusy(live: BasaltLive | undefined): boolean {
  return Boolean(live && (live.state !== 'idle' || live.queued > 0))
}

/**
 * The card's one-line summary of the running request, e.g.
 * "Thinking · 1.3k tok · 66 tok/s · ctx 87k/262k"; undefined while idle.
 */
export function liveSummary(live: BasaltLive | undefined): string | undefined {
  if (!live || !liveBusy(live)) return undefined
  const phase = live.state === 'generating' && live.phase ? live.phase : live.state
  const parts = [phase.charAt(0).toUpperCase() + phase.slice(1)]
  if (live.state === 'reading' && live.promptTokens !== undefined) {
    parts.push(`${formatTokens(live.promptTokens)} prompt`)
  } else if (live.generated !== undefined) {
    parts.push(`${formatTokens(live.generated)} tok`)
  }
  if (live.state === 'generating' && live.tokensPerSecond !== undefined) {
    parts.push(`${Math.round(live.tokensPerSecond)} tok/s`)
  }
  if (live.contextUsed !== undefined && live.contextSize) {
    parts.push(`ctx ${formatTokens(live.contextUsed)}/${formatTokens(live.contextSize)}`)
  }
  if (live.queued > 0) parts.push(`${live.queued} queued`)
  return parts.join(' · ')
}

function trim(value: number, digits: number): string {
  return new Intl.NumberFormat(navigator.language, { maximumFractionDigits: digits }).format(value)
}
