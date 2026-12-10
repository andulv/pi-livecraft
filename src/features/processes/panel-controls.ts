/**
 * Refresh controls for the Processes and sessions panel. The panel reads three sources at once —
 * the manager's Pi inventory, the OS scan for processes agents launched, and browser discovery —
 * and the scan is the expensive one: it walks `/proc` and waits a one-second CPU window. A person
 * watching a runaway process can shorten the interval; a person who only wanted a look can stop it
 * and refresh by hand.
 */
export const autoRefreshStorageKey = 'pi-livecraft.processes-auto-refresh'
export const scanSecondsStorageKey = 'pi-livecraft.processes-scan-seconds'

/** Default cadence: the same 5 s the Pi process panel polled on its own. */
export const defaultScanSeconds = 5
/** Below this the scan's own one-second CPU window means every poll overlaps the previous one. */
export const minScanSeconds = 1
/** A longer wait belongs to pausing instead of a number. */
export const maxScanSeconds = 300

export function clampScanSeconds(value: number): number {
  if (!Number.isFinite(value)) return defaultScanSeconds
  return Math.min(maxScanSeconds, Math.max(minScanSeconds, Math.round(value)))
}

export function readScanSeconds(stored: string | null): number {
  if (stored === null) return defaultScanSeconds
  const parsed = Number(stored)
  return Number.isFinite(parsed)
    ? clampScanSeconds(parsed)
    : defaultScanSeconds
}

export function readAutoRefresh(stored: string | null): boolean {
  if (stored === null) return true
  return stored !== '0' && stored !== 'false'
}

export function formatScanSeconds(seconds: number): string {
  return `every ${seconds} s`
}
