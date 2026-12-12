export interface ReconciliationMeasurement {
  reason: 'visible' | 'reconnect'
  outcome: 'applied' | 'failed' | 'stale'
  hiddenMs?: number
  managerSilenceMs?: number
  piSilenceMs?: number
  hiddenPiEvents?: number
  hiddenSettles?: number
  durationMs: number
  mode: 'delta' | 'full' | 'none'
  messages?: number
  streaming?: boolean
}

/** Routine empty deltas contribute to per-window counters rather than individual posts. */
export function reconciliationLogMessage(
  measurement: ReconciliationMeasurement,
): string | undefined {
  const {
    reason,
    outcome,
    hiddenMs,
    managerSilenceMs,
    piSilenceMs,
    hiddenPiEvents,
    hiddenSettles,
    durationMs,
    mode,
    messages,
    streaming,
  } = measurement
  if (
    outcome === 'applied' && mode === 'delta' && messages === 0 && durationMs < 1000
    && !hiddenSettles
  ) return undefined
  return `reason=${reason}; outcome=${outcome}; hiddenMs=${hiddenMs ?? 0}; hiddenPiEvents=${
    hiddenPiEvents ?? 'none'
  }; hiddenSettles=${hiddenSettles ?? 'none'}; managerSilenceMs=${
    managerSilenceMs ?? 'none'
  }; piSilenceMs=${piSilenceMs ?? 'none'}; durationMs=${durationMs}; mode=${mode}; messages=${
    messages ?? 'none'
  }; streaming=${streaming ?? 'unknown'}`
}
