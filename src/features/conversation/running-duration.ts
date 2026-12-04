import { formatDuration } from './message-usage.ts'

/** A running call hides its elapsed time this long so quick calls never flicker. */
export const RUNNING_TIME_VISIBLE_AFTER_MS = 2_000

/** Tick step once the elapsed time is on screen; sub-second ticks would only jitter. */
export const RUNNING_TIME_TICK_MS = 1_000

/**
 * Elapsed wall time of a call that is still running, or undefined while it is too young to
 * show. Whole seconds keep the counter from re-rendering on scheduling jitter.
 */
export function runningDurationLabel(
  startedAt: number | undefined,
  now: number,
): string | undefined {
  if (startedAt === undefined) return undefined
  const elapsed = now - startedAt
  if (elapsed < RUNNING_TIME_VISIBLE_AFTER_MS) return undefined
  return formatDuration(Math.floor(elapsed / RUNNING_TIME_TICK_MS) * RUNNING_TIME_TICK_MS)
}
