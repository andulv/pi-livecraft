import type { ClientLogSource } from './types.ts'

export function isClientFault(source: ClientLogSource): boolean {
  return source === 'window-error' || source === 'unhandled-rejection' || source === 'fetch-failure'
}

/** The server accepts only fixed dimensions and nonnegative, finite counters. */
const counters = [
  'pageAgeMs',
  'observedAt',
  'browserMajor',
  'eventTiming',
  'longTaskApi',
  'windowMs',
  'longTasks',
  'blockedMs',
  'maxTaskMs',
  'slowInteractions',
  'worstInteractionMs',
  'streamingBlockedMs',
  'events',
  'messages',
  'tools',
  'hiddenMs',
  'hiddenInteractions',
  'dom',
  'composerKeys',
  'timedKeys',
  'keysUnder50',
  'keysUnder200',
  'keysUnder1000',
  'keysOver1000',
  'worstKeyMs',
  'queueMs',
  'handlerMs',
  'paintMs',
  'maxTimerLagMs',
  'mountedRows',
  'emptyVisible',
  'emptyReconnect',
  'appCommits',
  'composerCommits',
  'conversationCommits',
  'sidebarCommits',
  'frames',
  'managerChars',
  'terminalBytes',
  'terminalWrites',
  'terminalParsedBytes',
  'terminalPendingBytes',
  'terminalPeakBytes',
  'browserFrames',
  'browserBytes',
  'browserDecodedFrames',
  'browserDecodeFailures',
  'browserDecodeMs',
  'browserReconnects',
  'browserThrottledMoves',
  'browserCoalescedWheels',
  'browserFirstFrameMaxMs',
  'browserDecodeMaxMs',
  'browserFrameGapMaxMs',
  'maxMergeMs',
  'maxReconcileMs',
  'status',
  'durationMs',
  'occurrences',
  'firstAt',
  'lastAt',
  'line',
  'column',
] as const
const labels = {
  browser: /^(firefox|chromium|safari|other)$/,
  build: /^(production|development|unknown)$/,
  revision: /^(?:[0-9a-f]{7,40}|unknown)$/,
  panel: /^(closed|analysis|processes|diagnostics|quotas|environment|pi-extensions|other)$/,
  viewer: /^(closed|browser|terminal|file|atlas|other)$/,
  requestId: /^[0-9a-f]{16}$/,
  method: /^(GET|POST|PATCH|PUT|DELETE|OTHER)$/,
  route: /^[a-zA-Z0-9:/_-]{1,120}$/,
  cause: /^[a-zA-Z0-9:_-]{1,64}$/,
  fault:
    /^(network|http|decode|manager-unavailable|rate-limit|quota|timeout|aborted|permission|missing|syntax|type|reference|range|unexpected)$/,
  fingerprint: /^[0-9a-f]{8}$/,
  framesAt: /^\d{1,8}:\d{1,8}(,\d{1,8}:\d{1,8}){0,3}$/,
}
export type ClientLogFields = Partial<
  & Record<typeof counters[number], number>
  & Record<keyof typeof labels, string>
>

const numbers = new Set<string>(counters)

export function validClientFields(value: unknown): value is ClientLogFields {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  return Object.entries(value).every(([key, field]) =>
    numbers.has(key)
      ? typeof field === 'number' && Number.isSafeInteger(field) && field >= 0
      : Object.hasOwn(labels, key) && typeof field === 'string'
        && field.length <= 120 && labels[key as keyof typeof labels].test(field)
  )
}
