import { isObject } from './is-object.ts'

/** Whether a successful public compaction event tells Pi to continue the session run. */
export function compactionContinuesRun(event: Record<string, unknown>): boolean {
  return event.type === 'compaction_end'
    && event.aborted !== true
    && typeof event.errorMessage !== 'string'
    && isObject(event.result)
    && (event.reason === 'threshold' || event.willRetry === true)
}
