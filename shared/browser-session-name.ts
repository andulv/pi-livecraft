/**
 * The Playwright CLI browser-session name that belongs to one Pi session.
 *
 * The identity extension exports it as `PLAYWRIGHT_CLI_SESSION`, and Livecraft's
 * "open a browser" action starts a browser under the same name, so a browser a human
 * opens is the browser that Pi session's next plain `playwright-cli` command addresses.
 * Shared so the extension, the create route, and the viewer labels cannot drift apart.
 */
export const BROWSER_CLI_SESSION_PREFIX = 'livecraft-'

/** Pi session ids are UUIDs; only they may name a browser started from the UI. */
const piSessionIdPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** Builds the CLI browser name for one Pi session. */
export function browserCliSessionName(sessionId: string): string {
  return `${BROWSER_CLI_SESSION_PREFIX}${sessionId}`
}

/** Rejects anything that is not a Pi session id, so the UI cannot name an arbitrary browser. */
export function isPiSessionId(value: unknown): value is string {
  return typeof value === 'string' && piSessionIdPattern.test(value)
}

/**
 * Splits a CLI browser name into the Pi session it was derived from and the suffix of an
 * additional browser (`livecraft-<id>-second`), or undefined for names Livecraft did not
 * derive, such as an agent-chosen name or the CLI's `default` session.
 */
export function browserSessionOwner(
  name: string,
): { sessionId: string; suffix?: string } | undefined {
  if (!name.startsWith(BROWSER_CLI_SESSION_PREFIX)) return undefined
  const match = /^([\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12})(?:-(.+))?$/i
    .exec(name.slice(BROWSER_CLI_SESSION_PREFIX.length))
  if (!match) return undefined
  return match[2] ? { sessionId: match[1], suffix: match[2] } : { sessionId: match[1] }
}
