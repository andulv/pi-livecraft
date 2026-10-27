/** Formatting shared by the debug panels so the same quantity reads the same in each. */

export function formatBytes(bytes: number): string {
  if (bytes < 1_024) return `${bytes} B`
  if (bytes < 1_024 ** 2) return `${(bytes / 1_024).toFixed(1)} KB`
  if (bytes < 1_024 ** 3) return `${(bytes / 1_024 ** 2).toFixed(1)} MB`
  return `${(bytes / 1_024 ** 3).toFixed(1)} GB`
}

export function formatCount(value: number): string {
  return new Intl.NumberFormat('en', { notation: value >= 10_000 ? 'compact' : 'standard' }).format(
    value,
  )
}

/** Cumulative CPU time, the unit a process table reports. */
export function formatCpuTime(seconds: number): string {
  if (seconds < 0.01) return '<10ms'
  if (seconds < 1) return `${Math.round(seconds * 1_000)}ms`
  if (seconds < 60) return `${seconds.toFixed(1)}s`
  return `${Math.floor(seconds / 60)}m ${Math.round(seconds % 60)}s`
}

/** Wall-clock duration of an operation: 18.8 s, 2.1 s, 240 ms. */
export function formatDuration(ms: number): string {
  if (ms < 1_000) return `${Math.round(ms)} ms`
  if (ms < 60_000) return `${(ms / 1_000).toFixed(1)} s`
  return `${Math.floor(ms / 60_000)}m ${Math.round((ms % 60_000) / 1_000)}s`
}

/** Uptime or idle duration without seconds, which never change what to do next. */
export function formatUptime(ms: number): string {
  const totalMinutes = Math.floor(ms / 60_000)
  const hours = Math.floor(totalMinutes / 60)
  const minutes = totalMinutes % 60
  if (hours >= 24) return `${Math.floor(hours / 24)}d ${hours % 24}h`
  return hours > 0 ? `${hours}h ${minutes}m` : `${minutes}m`
}

export function formatClockTime(time: number): string {
  return new Date(time).toLocaleTimeString()
}

/** How stale the panel's numbers are; the answer decides whether to trust them. */
export function formatAgo(sampledAt: number, now = Date.now()): string {
  const age = Math.max(0, now - sampledAt)
  const seconds = Math.round(age / 1_000)
  return seconds < 60 ? `${seconds}s ago` : `${formatUptime(age)} ago`
}

/** Colour for a value against a budget: at or under, near, or over. */
export function budgetTone(value: number, near: number, over: number): string {
  if (value >= over) return 'debug-over'
  if (value >= near) return 'debug-near'
  return 'debug-within'
}

export function plural(count: number, singular: string, plural = `${singular}s`): string {
  return `${count} ${count === 1 ? singular : plural}`
}
