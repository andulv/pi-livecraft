import { isObject } from '../../../shared/is-object.ts'
import type { ToolCallNestedCall, ToolCallNestedStatus } from './tool-call-presentations/shared.ts'
import { parseToolArguments, type ToolCall, type ToolExecution } from './tool-protocol.ts'

export interface CodemodeChildCall extends ToolCall {
  execution?: ToolExecution
  argsPreview?: string
  status: ToolCallNestedStatus
  durationMs?: number
  error?: string
  cost?: number
}

/** Combines Codemode's display records, Pi's saved call metadata, and live results without inventing output. */
export function codemodeChildCalls(
  parentId: string,
  reported: readonly ToolCallNestedCall[] = [],
  executions: readonly ToolExecution[] = [],
  saved?: unknown,
): CodemodeChildCall[] {
  const live = new Map(executions.map((execution) => [execution.id, execution]))
  const recorded = new Map<string, Record<string, unknown>>()
  if (isObject(saved) && Array.isArray(saved.calls)) {
    for (const call of saved.calls) {
      if (isObject(call) && typeof call.id === 'string' && typeof call.name === 'string')
        recorded.set(call.id, call)
    }
  }
  const placeholder = `${parentId}/?`
  const reportedIds = new Set(reported.map((call) => call.id))
  const unreportedByName = new Map<string, string[]>()
  for (const id of new Set([...live.keys(), ...recorded.keys()])) {
    const name = live.get(id)?.name ?? recorded.get(id)?.name
    if (reportedIds.has(id) || typeof name !== 'string') continue
    const available = unreportedByName.get(name) ?? []
    available.push(id)
    unreportedByName.set(name, available)
  }

  const calls = new Map<string, CodemodeChildCall>()
  function addCall(id: string, name: string, report?: ToolCallNestedCall) {
    const execution = live.get(id)
    const record = recorded.get(id)
    const reportArgs = report?.args ?? ''
    const args = execution?.args ?? (isObject(record?.arguments) ? record.arguments : undefined)
      ?? parseToolArguments(reportArgs)
    const status = report?.status === 'cancelled' || record?.status === 'unfinished'
      ? 'cancelled'
      : execution?.result
      ? execution.result.isError ? 'error' : 'ok'
      : record?.status === 'ok' || record?.status === 'error'
      ? record.status
      : report?.status ?? 'running'
    const savedDuration = record?.durationMs
    calls.set(id, {
      id,
      name,
      args,
      execution,
      argsPreview: args === undefined ? reportArgs || undefined : undefined,
      status,
      durationMs: typeof savedDuration === 'number' && Number.isFinite(savedDuration)
        ? savedDuration
        : report?.durationMs,
      error: report?.error ?? (typeof record?.error === 'string' ? record.error : undefined),
      cost: report?.cost,
    })
  }

  for (const [index, report] of reported.entries()) {
    if (report.id && report.id !== placeholder) {
      addCall(report.id, report.name, report)
      continue
    }
    // Codemode placeholders have no stable ID. Prefer identified calls by count and name,
    // without attaching a placeholder's arguments or outcome to an identified call.
    const id = unreportedByName.get(report.name)?.shift()
    if (id) addCall(id, report.name)
    else addCall(`${placeholder}/${index}`, report.name, report)
  }
  for (const execution of executions) {
    if (!calls.has(execution.id)) addCall(execution.id, execution.name)
  }
  for (const [id, record] of recorded) {
    if (!calls.has(id) && typeof record.name === 'string') addCall(id, record.name)
  }
  return [...calls.values()]
}
