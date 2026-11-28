// The sidebar formats every session row on each render, so the formatters are built once
// rather than per call.
const dayFormat = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric' })
const timeFormat = new Intl.DateTimeFormat('en-US', {
  hour: '2-digit',
  minute: '2-digit',
  hour12: false,
})

/** Formats a session timestamp as a compact, unambiguous sidebar update value. */
export function formatSessionTime(timestamp: number, now = Date.now()): string {
  const date = new Date(timestamp)
  const today = new Date(now)
  if (date.getFullYear() !== today.getFullYear()) return String(date.getFullYear())
  if (date.toDateString() === today.toDateString()) return timeFormat.format(date)
  return dayFormat.format(date)
}
