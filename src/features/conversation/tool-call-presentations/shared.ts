/** Status of one nested call a tool made while it ran, reported by the tool itself. */
export type ToolCallNestedStatus = 'running' | 'ok' | 'error' | 'cancelled'

/** One nested call a compound tool made, e.g. a codemode script's `tools.*` calls. */
export interface ToolCallNestedCall {
  id: string
  name: string
  /** Compact JSON of the arguments, already truncated for display by the tool. */
  args: string
  status: ToolCallNestedStatus
  durationMs?: number
  error?: string
  /** Cost in USD of a `models.*` call that reported usage. */
  cost?: number
}

/** Presentation produced by a tool-call presenter, rendered in the conversation header. */
export interface ToolCallPresentation {
  headerDetail?: { text: string; title: string; suffix?: string }
  pendingDetail?: string
  /** Full input text rendered above the progress or result when the card is expanded. */
  expandedInput?: string
  /** Run arguments rendered above the input when the card is expanded. */
  expandedArguments?: readonly { label: string; value: string }[]
  /** Efficiency measurement rendered above the input when the card is expanded. */
  expandedMeasurement?: string
  /** Nested calls the tool ran, with live status, listed inside the card (codemode scripts). */
  nestedCalls?: readonly ToolCallNestedCall[]
}

export type ToolCallPresenter = (
  args: unknown,
  repositoryRoot?: string | null,
  details?: unknown,
) => ToolCallPresentation

export function truncateToolText(
  text: string,
  maxLength = 140,
): { text: string; truncated: boolean } {
  if (text.length <= maxLength) return { text, truncated: false }
  return { text: `${text.slice(0, maxLength)}…`, truncated: true }
}

export function positiveInteger(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? value : undefined
}

export function readLineRange(args: Record<string, unknown>): string | undefined {
  const offset = positiveInteger(args.offset)
  const limit = positiveInteger(args.limit)
  if (offset === undefined && limit === undefined) return undefined

  const start = offset ?? 1
  const end = limit === undefined ? '' : String(start + limit - 1)
  return `[${start}:${end}]`
}

export function pathFromRepositoryRoot(path: string, repositoryRoot?: string | null): string {
  if (!repositoryRoot) return path

  const root = repositoryRoot.replace(/\/+$/, '')
  if (isWindowsAbsolute(path) && isWindowsAbsolute(root)) {
    const normalizedPath = path.replace(/\\/g, '/')
    const normalizedRoot = root.replace(/\\/g, '/').replace(/\/+$/, '')
    const comparisonPath = normalizedPath.toLowerCase()
    const comparisonRoot = normalizedRoot.toLowerCase()
    if (comparisonPath === comparisonRoot) return '.'
    if (!comparisonPath.startsWith(`${comparisonRoot}/`)) return path
    return normalizedPath.slice(normalizedRoot.length + 1)
  }
  if (path === root) return '.'
  return path.startsWith(`${root}/`) ? path.slice(root.length + 1) : path
}

function isWindowsAbsolute(path: string): boolean {
  return /^[A-Za-z]:[\\/]/.test(path) || /^(?:\\\\|\/\/)[^\\/]+[\\/][^\\/]+(?:[\\/]|$)/.test(path)
}
