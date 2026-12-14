/**
 * Closes the child's browser before the child exits.
 *
 * Loaded only into shub-agent children. The child's PID namespace already ends the
 * browser when the child exits; closing it first lets Chrome remove its temporary
 * profile and the CLI its socket, which a SIGKILL teardown leaves behind. The parent
 * sets `PI_SHUB_CLOSE_BROWSER` only for children that have a shell, since only those
 * can have opened a browser at all. The hook is synchronous because it runs on exit.
 */
import { execFileSync } from 'node:child_process'

const closeVariable = 'PI_SHUB_CLOSE_BROWSER'
const closeTimeoutMs = 3_000

/** The CLI arguments that close one named browser session, or undefined without a name. */
export function browserCloseArgs(session: string | undefined): string[] | undefined {
  return session ? ['-s=' + session, 'close'] : undefined
}

export default function shubBrowserCleanup(): void {
  if (process.env[closeVariable] !== '1') return
  process.on('exit', () => closeBrowserSession(process.env.PLAYWRIGHT_CLI_SESSION))
}

/** `playwright-cli -s=<name> close`, ignoring a session that was never opened or is already gone. */
export function closeBrowserSession(
  session: string | undefined,
  run: (args: string[]) => void = (args) => {
    execFileSync('playwright-cli', args, { stdio: 'ignore', timeout: closeTimeoutMs })
  },
): void {
  const args = browserCloseArgs(session)
  if (!args) return
  try {
    run(args)
  } catch {
    // Nothing to close, or the CLI is unavailable; the namespace teardown still covers it.
  }
}
