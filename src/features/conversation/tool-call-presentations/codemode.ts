import { isObject } from '../../../../shared/is-object.ts'
import {
  truncateToolText,
  type ToolCallNestedCall,
  type ToolCallNestedStatus,
  type ToolCallPresentation,
} from './shared.ts'

/** The header codemode results lead with, before the script's own output. */
const SCRIPT_HEADER = /^Script (?:completed|failed)\nWall time [\d.]+ seconds\nOutput:\n/
const STATUSES = new Set<string>(['running', 'ok', 'error', 'cancelled'])
const STATUS_GLYPHS: Record<ToolCallNestedStatus, string> = {
  running: '…',
  ok: '✓',
  error: '✗',
  cancelled: '⊘',
}

/**
 * Adapts codemode: the script is the input, and the nested tool calls the
 * script made are listed inside the card with live status from the tool
 * details. They never reach the model as tool calls, so they are rows in this
 * card, not separate cards. The row count comes from the extension-reported
 * `CodemodeToolDetails.calls`; live snapshots carry `running` entries until
 * the script settles.
 */
export function codemodePresentation(
  args: unknown,
  _repositoryRoot?: string | null,
  details?: unknown,
): ToolCallPresentation {
  if (!isObject(args) || typeof args.code !== 'string') return {}

  const calls = nestedCalls(details)
  const header = calls.length > 0 ? summaryHeader(calls) : undefined
  return {
    ...(header ? { headerDetail: header } : {}),
    expandedInput: args.code,
    ...(calls.length > 0 ? { nestedCalls: calls } : {}),
  }
}

/** Validates the compact call records Pi reports in the tool details. */
function nestedCalls(details: unknown): ToolCallNestedCall[] {
  if (!isObject(details) || !Array.isArray(details.calls)) return []
  const calls: ToolCallNestedCall[] = []
  for (const value of details.calls) {
    if (!isObject(value) || typeof value.name !== 'string') continue
    calls.push({
      id: typeof value.id === 'string' ? value.id : '',
      name: value.name,
      args: typeof value.args === 'string' ? value.args : '',
      status: typeof value.status === 'string' && STATUSES.has(value.status)
        ? value.status as ToolCallNestedStatus
        : 'ok',
      ...(typeof value.durationMs === 'number' && Number.isFinite(value.durationMs)
        ? { durationMs: value.durationMs }
        : {}),
      ...(typeof value.error === 'string' && value.error ? { error: value.error } : {}),
      ...(typeof value.cost === 'number' && Number.isFinite(value.cost) && value.cost > 0
        ? { cost: value.cost }
        : {}),
    })
  }
  return calls
}

/**
 * Compacts the card summary: call and model counts, with the summed model cost
 * as the suffix chip. Running snapshots still carry a `running` call, so the
 * text says "so far" until the script settles.
 */
function summaryHeader(calls: readonly ToolCallNestedCall[]) {
  const running = calls.some((call) => call.status === 'running')
  const modelCount = calls.reduce(
    (count, call) => count + (call.cost !== undefined ? 1 : 0),
    0,
  )
  const totalCost = calls.reduce((sum, call) => sum + (call.cost ?? 0), 0)
  const parts = [
    `${calls.length} nested call${calls.length === 1 ? '' : 's'}${running ? ' so far' : ''}`,
  ]
  if (modelCount > 0) parts.push(`${modelCount} model call${modelCount === 1 ? '' : 's'}`)
  const text = parts.join(' · ')
  return {
    text: truncateToolText(text, 80).text,
    title: truncateToolText(calls.map((call) => call.name).join(', '), 140).text,
    ...(totalCost > 0 ? { suffix: formatCodemodeCost(totalCost) } : {}),
  }
}

/** Dollars with cents, or two significant digits for fractions of a cent. */
export function formatCodemodeCost(cost: number): string {
  return `$${cost >= 0.01 ? cost.toFixed(2) : cost.toPrecision(2)}`
}

/** Status glyph for a nested-call row, in the card's list surface. */
export function codemodeStatusGlyph(status: ToolCallNestedStatus): string {
  return STATUS_GLYPHS[status]
}

/** Removes the "Script completed|failed / Wall time / Output:" header codemode results lead with. */
export function stripCodemodeScriptHeader(output: string): string {
  // The header is one content item; the newline after it is the join artifact
  // of `toolContentText`, so drop exactly one leading newline after the header.
  return SCRIPT_HEADER.test(output)
    ? output.replace(SCRIPT_HEADER, '').replace(/^\n/, '')
    : output
}
