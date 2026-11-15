import { spawn } from 'node:child_process'

/** One in-flight or finished `bl auth login --console` run, observed by polling. */
export type QwenLoginState =
  | { state: 'idle' }
  | { state: 'starting' }
  | { state: 'waiting'; loginUrl: string }
  | { state: 'done' }
  | { state: 'failed'; error: string }

const loginTimeoutMs = 16 * 60_000

/**
 * Runs the Bailian CLI's console sign-in on the user's behalf. The CLI prints
 * the login URL and waits for its own local browser callback, so Livecraft
 * surfaces the URL to open and polls until the process exits; the CLI itself
 * persists the session to `~/.bailian/config.json`, which the quota extension
 * reads on the next refresh.
 */
export class QwenLoginService {
  #state: QwenLoginState = { state: 'idle' }
  #child: ReturnType<typeof spawn> | undefined
  #timer: ReturnType<typeof setTimeout> | undefined

  /**
   * Starts one login run. While one is in flight it is returned unchanged,
   * unless `abandon` kills a run still waiting on the browser callback so the
   * user can restart a sign-in whose tab they closed. The response is held
   * briefly until the CLI prints its login URL, so the caller normally receives
   * `waiting` with the URL directly instead of a transient `starting`.
   */
  async start(abandon = false): Promise<QwenLoginState> {
    if (!abandon && (this.#state.state === 'starting' || this.#state.state === 'waiting'))
      return this.#state
    this.#killChild()
    this.#state = { state: 'starting' }
    let child: ReturnType<typeof spawn>
    try {
      child = spawn('bl', ['auth', 'login', '--console', '--no-browser'], {
        stdio: ['ignore', 'pipe', 'pipe'],
      })
    } catch {
      this.#state = { state: 'failed', error: QwenLoginService.spawnError }
      return this.#state
    }
    this.#child = child
    this.#timer = setTimeout(() => {
      this.#killChild()
      this.#state = { state: 'failed', error: 'The sign-in timed out. Try again.' }
    }, loginTimeoutMs)
    // An abandoned child's late `close` must not overwrite the fresh run's state.
    let stderr = ''
    child.stderr?.on('data', (chunk: Buffer) => {
      if (this.#child !== child) return
      stderr += chunk.toString('utf-8')
      const loginUrl = parseConsoleLoginUrl(stderr)
      if (loginUrl && this.#state.state === 'starting') this.#state = { state: 'waiting', loginUrl }
    })
    child.on('error', () => {
      if (this.#child !== child) return
      this.#finish()
      this.#state = { state: 'failed', error: QwenLoginService.spawnError }
    })
    child.on('close', (code) => {
      if (this.#child !== child) return
      this.#finish()
      this.#state = code === 0
        ? { state: 'done' }
        : { state: 'failed', error: 'The Bailian CLI rejected the sign-in. Try again.' }
    })
    return this.#waitForLoginUrl()
  }

  /** Resolves once the run carries a URL or ended; bounded so the request still answers. */
  #waitForLoginUrl(timeoutMs = 5_000): Promise<QwenLoginState> {
    const deadline = Date.now() + timeoutMs
    return new Promise((resolve) => {
      const check = () => {
        if (this.#state.state !== 'starting' || Date.now() > deadline) resolve(this.#state)
        else setTimeout(check, 50)
      }
      check()
    })
  }

  status(): QwenLoginState {
    return this.#state
  }

  #finish(): void {
    if (this.#timer) clearTimeout(this.#timer)
    this.#timer = undefined
    this.#child = undefined
  }

  #killChild(): void {
    this.#child?.kill()
    this.#finish()
  }

  private static readonly spawnError =
    'The Bailian CLI (bl) is not available. Install it with `npm i -g bailian-cli`.'
}

/** The CLI prints the login URL on its own line; take the first console-login URL. */
export function parseConsoleLoginUrl(stderr: string): string | undefined {
  return stderr.match(/https:\/\/\S*\/console-login\?\S+/)?.[0]
}
