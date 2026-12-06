/**
 * Extension footer statuses (`ctx.ui.setStatus`) as Livecraft keeps and shows them. Pi's terminal
 * renders every status in its footer; Livecraft shows the displayable ones in the chat top bar.
 */

/**
 * Status whose plain text Livecraft shows under the working indicator instead of in the top bar,
 * for progress an extension can see but Pi cannot, such as a server loading a model.
 */
export const ACTIVITY_DETAIL_STATUS_KEY = 'livecraft.activity'

const maxStatuses = 16
const maxTextLength = 240
// CSI sequences (colours, cursor moves) and OSC sequences (hyperlinks, titles) from TUI themes.
// oxlint-disable-next-line no-control-regex
const terminalEscapes = /\u001b\[[0-?]*[ -/]*[@-~]|\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)/g
// oxlint-disable-next-line no-control-regex
const controlCharacters = /[\u0000-\u001f\u007f]+/g

/**
 * `agent` and `pi-livecraft.*` carry private payloads that dedicated handlers read
 * (active agent, quota and environment reports); they are never display text.
 */
export function isDisplayableStatusKey(key: string): boolean {
  return key !== 'agent' && !key.startsWith('pi-livecraft.')
}

/** Plain, single-line, bounded text; undefined when nothing visible remains, which clears the key. */
export function statusDisplayText(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const text = value
    .replace(terminalEscapes, '')
    .replace(controlCharacters, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  return text ? text.slice(0, maxTextLength) : undefined
}

/**
 * Applies one `setStatus` to a session's statuses, returning a new record. Absent text clears the key;
 * the oldest keys give way beyond the cap so a chatty extension cannot grow the session summary.
 */
export function applyExtensionStatus(
  current: Readonly<Record<string, string>> | undefined,
  key: string,
  value: unknown,
): Record<string, string> {
  const next = { ...current }
  const boundedKey = key.slice(0, 80)
  delete next[boundedKey]
  const text = statusDisplayText(value)
  if (text === undefined) return next
  next[boundedKey] = text
  const keys = Object.keys(next)
  for (const stale of keys.slice(0, Math.max(0, keys.length - maxStatuses))) delete next[stale]
  return next
}
