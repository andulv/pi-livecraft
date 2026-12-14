import { spawn } from 'node:child_process'
import { isObject } from '../../../shared/is-object.ts'
import {
  isProviderId,
  parseProvidersReport,
  PROVIDERS_STATUS_KEY,
  type ProvidersReport,
  type ProvidersSnapshot,
} from '../../../shared/providers.ts'
import type { TerminalInstanceInfo } from '../../../shared/types.ts'
import type { ManagerClient } from '../../manager-client.ts'
import { type PiLauncherInvocation, resolvePiLauncher } from '../../pi-launcher.ts'
import { measureOperation } from '../diagnostics/operations.ts'
import type { TerminalService } from '../terminal/session.ts'

const logoutTimeoutMs = 30_000

/**
 * Keeps the newest provider report from any Pi session (credentials are installation-wide) and
 * runs Pi's public credential CLI: `pi auth logout` directly, and `pi auth login` — which needs
 * an interactive terminal — in a new embedded terminal the user completes.
 */
export class ProviderService {
  readonly #manager: ManagerClient
  readonly #terminals: TerminalService
  readonly #launcher: () => PiLauncherInvocation
  #report: ProvidersReport | null = null
  #refresh: Promise<ProvidersSnapshot> | null = null

  constructor(
    manager: ManagerClient,
    terminals: TerminalService,
    launcher: () => PiLauncherInvocation = resolvePiLauncher,
  ) {
    this.#manager = manager
    this.#terminals = terminals
    this.#launcher = launcher
  }

  /** Accepts `setStatus` reports from the providers extension; ignores every other event. */
  receiveManagerEvent(event: unknown): boolean {
    if (!isObject(event) || event.event !== 'pi') return false
    const data = event.data
    if (
      !isObject(data) || data.type !== 'extension_ui_request' || data.method !== 'setStatus'
      || data.statusKey !== PROVIDERS_STATUS_KEY || typeof data.statusText !== 'string'
    ) return false
    let parsed: unknown
    try {
      parsed = JSON.parse(data.statusText)
    } catch {
      return false
    }
    const report = parseProvidersReport(parsed)
    if (!report || (this.#report && this.#report.refreshedAt > report.refreshedAt)) return false
    this.#report = report
    return true
  }

  async snapshot(): Promise<ProvidersSnapshot> {
    return this.#snapshot(await this.#sessionIds())
  }

  /** Asks one Pi session to republish; concurrent refreshes share the command. */
  refresh(preferredSessionId?: string): Promise<ProvidersSnapshot> {
    this.#refresh ??= (async () => {
      const sessionIds = await this.#sessionIds()
      const sessionId = preferredSessionId && sessionIds.includes(preferredSessionId)
        ? preferredSessionId
        : sessionIds[0]
      if (sessionId) {
        await this.#manager.request({
          action: 'command',
          sessionId,
          command: { type: 'prompt', message: '/livecraft-providers' },
        }, 30_000)
      }
      return { ...this.#snapshot(sessionIds), refreshing: false }
    })()
      .finally(() => {
        this.#refresh = null
      })
    return this.#refresh
  }

  /** Removes the provider's stored credential with `pi auth logout`, then republishes. */
  async logout(provider: string, preferredSessionId?: string): Promise<ProvidersSnapshot> {
    if (!isProviderId(provider)) throw new Error('A valid provider is required.')
    const { command, argsPrefix } = this.#launcher()
    await measureOperation(
      'pi-process',
      'auth-logout',
      () => runLogout(command, [...argsPrefix, 'auth', 'logout', provider]),
    )
    return this.refresh(preferredSessionId)
  }

  /**
   * Opens a new embedded terminal in the workspace and types `pi auth login <provider>` into
   * its shell. The provider id is restricted to identifier characters by `isProviderId`.
   */
  async login(workspacePath: string, provider: string): Promise<TerminalInstanceInfo | null> {
    if (!isProviderId(provider)) throw new Error('A valid provider is required.')
    const created = this.#terminals.create(workspacePath)
    if (!created) return null
    const session = this.#terminals.existing(workspacePath, created.id)
    if (!session) return null
    session.setName(`Login ${provider}`.slice(0, 40))
    await session.start()
    const { command, argsPrefix } = this.#launcher()
    session.write(`${shellCommand([command, ...argsPrefix, 'auth', 'login', provider])}\r`)
    return { ...created, name: session.name, state: session.status().state }
  }

  #snapshot(sessionIds: readonly string[]): ProvidersSnapshot {
    return {
      providers: this.#report?.providers ?? [],
      ...(this.#report ? { refreshedAt: this.#report.refreshedAt } : {}),
      refreshing: this.#refresh !== null,
      sessionsAvailable: sessionIds.length > 0,
    }
  }

  async #sessionIds(): Promise<string[]> {
    const sessions = await this.#manager.request({ action: 'list' })
    if (!Array.isArray(sessions)) return []
    // Idle sessions first: a busy session queues the command behind its current turn.
    return sessions
      .filter((session): session is Record<string, unknown> =>
        isObject(session) && typeof session.id === 'string'
      )
      .sort((a, b) => Number(b.status === 'idle') - Number(a.status === 'idle'))
      .map((session) => session.id as string)
  }
}

/** Quotes each word for the embedded terminal's shell (POSIX shells, or PowerShell on Windows). */
function shellCommand(words: readonly string[]): string {
  if (process.platform === 'win32') {
    const quoted = words.map((word) => /^[\w.:\\/-]+$/.test(word) ? word : `"${word}"`)
    return `& ${quoted.join(' ')}`
  }
  return words
    .map((word) => /^[\w./:-]+$/.test(word) ? word : `'${word.replaceAll('\'', '\'\\\'\'')}'`)
    .join(' ')
}

function runLogout(command: string, args: string[]): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { stdio: ['ignore', 'ignore', 'pipe'] })
    let stderr = ''
    const timer = setTimeout(() => child.kill(), logoutTimeoutMs)
    child.stderr?.on('data', (chunk: Buffer) => {
      if (stderr.length < 2000) stderr += chunk.toString('utf-8')
    })
    child.on('error', (error) => {
      clearTimeout(timer)
      reject(new Error(`Pi could not start (${error.message}).`))
    })
    child.on('close', (code) => {
      clearTimeout(timer)
      if (code === 0) resolve()
      else reject(
          new Error(stderr.trim().split('\n').at(-1) || `pi auth logout exited with ${code}.`),
        )
    })
  })
}
