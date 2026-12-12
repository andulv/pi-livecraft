import type { ClientLogFields } from './client-log.ts'

/** Only classify text locally. Stack URLs, paths, argument values and exception text never leave
 * the process. Line/column pairs plus the bundle revision locate minified frontend faults. */
export function diagnosticError(reason: unknown): ClientLogFields {
  const error = reason instanceof Error ? reason : undefined
  const text = (error?.message ?? (typeof reason === 'string' ? reason : '')).slice(0, 500)
  const fault = classify(error, text)
  const framesAt = [...(error?.stack ?? '').slice(0, 4096).matchAll(/:(\d{1,8}:\d{1,8})\)?\s*$/gm)]
    .slice(0, 4)
    .map(match => match[1])
    .join(',')
  // A grouping key, not a hash of potentially sensitive message text.
  let hash = 2166136261
  for (const c of fault + ':' + framesAt) hash = Math.imul(hash ^ c.charCodeAt(0), 16777619)
  return {
    fault,
    fingerprint: (hash >>> 0).toString(16).padStart(8, '0'),
    ...(framesAt ? { framesAt } : {}),
  }
}

function classify(error: Error | undefined, text: string): string {
  if (/manager (?:is unavailable|closed|disconnected)/i.test(text)) return 'manager-unavailable'
  if (/timeout|timed out/i.test(text)) return 'timeout'
  if (/rate limit|too many requests|\b429\b/i.test(text)) return 'rate-limit'
  if (/quota|insufficient credits/i.test(text)) return 'quota'
  if (/EACCES|EPERM|forbidden|unauthorized|\b40[13]\b/i.test(text)) return 'permission'
  if (/ENOENT|not found|no such session|session has exited/i.test(text)) return 'missing'
  if (/ECONN|ENOTFOUND|network|fetch failed/i.test(text)) return 'network'
  if (error?.name === 'AbortError') return 'aborted'
  if (error instanceof SyntaxError) return 'syntax'
  if (error instanceof TypeError) return 'type'
  if (error instanceof ReferenceError) return 'reference'
  if (error instanceof RangeError) return 'range'
  return 'unexpected'
}
