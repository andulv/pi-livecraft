import type { ClientLogFields } from '../../../shared/client-log.ts'

declare const __LIVECRAFT_REVISION__: string
declare const __LIVECRAFT_BUILD__: string

/** Monotonic page counters. Sampling deltas avoids subscriptions or render-time state updates. */
export const workload = {
  emptyVisible: 0,
  emptyReconnect: 0,
  appCommits: 0,
  composerCommits: 0,
  conversationCommits: 0,
  sidebarCommits: 0,
  frames: 0,
  managerChars: 0,
  terminalBytes: 0,
  browserFrames: 0,
  browserBytes: 0,
}
export const maxima = { maxMergeMs: 0, maxReconcileMs: 0 }

export function pageInfo(agent: string, supported: readonly string[]): ClientLogFields {
  const match = /(Firefox|FxiOS|Chrome|Chromium|CriOS|Version)\/(\d{1,5})/.exec(agent)
  const browser = !match ? 'other' : match[1] === 'Version'
    ? 'safari'
    : /Firefox|FxiOS/.test(match[1] ?? '')
    ? 'firefox'
    : 'chromium'
  return {
    browser,
    browserMajor: Number(match?.[2] ?? 0),
    eventTiming: Number(supported.includes('event')),
    longTaskApi: Number(supported.includes('longtask')),
    build: typeof __LIVECRAFT_BUILD__ === 'undefined' ? 'unknown' : __LIVECRAFT_BUILD__,
    revision: typeof __LIVECRAFT_REVISION__ === 'undefined' ? 'unknown' : __LIVECRAFT_REVISION__,
  }
}
