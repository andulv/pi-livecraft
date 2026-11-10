/**
 * Canonical quota window names. Every provider describes the same rolling
 * windows in its own words ("session", "five_hour", "primary_window"), so the
 * parsers and the panel share one vocabulary instead of four dialects. The
 * window kind stays provider-shaped in the data; only the label is standard.
 */
export const fiveHourLimitLabel = '5-hour limit'
export const weeklyLimitLabel = 'Weekly limit'
export const monthlyLimitLabel = 'Monthly limit'
export const monthlyWebSearchesLabel = 'Monthly web searches'

/** Qualifies the shared weekly name, e.g. Anthropic's per-model weekly windows. */
export function weeklyLimitLabelFor(qualifier: string): string {
  return `${weeklyLimitLabel} · ${qualifier}`
}
