import { randomUUID } from 'node:crypto'
import {
  basaltDetailsCommand,
  type BasaltDetailsReport,
  basaltDetailsStatusKey,
  parseBasaltDetailsReport,
} from '../../../shared/basalt-details.ts'
import { isObject } from '../../../shared/is-object.ts'
import type { ManagerEvent } from '../../../shared/types.ts'
import type { ManagerClient } from '../../manager-client.ts'

const reportTimeoutMs = 20_000

/**
 * Reads Basalt server details through a Pi session, because only Pi holds the Basalt connection.
 * Each read sends the Basalt extension's private command with a fresh nonce and resolves with the
 * report that carries it. Concurrent reads of the same kind share one command, so several open
 * tabs polling the dialog cost one Basalt read per interval.
 */
export class BasaltDetailsService {
  readonly #manager: ManagerClient
  readonly #hasCommand: (sessionId: string, name: string) => Promise<boolean>
  readonly #waiters = new Map<string, (report: BasaltDetailsReport) => void>()
  readonly #inFlight = new Map<string, Promise<BasaltDetailsReport>>()

  /**
   * `hasCommand` reports whether the session's Pi registered a command, from the session metadata
   * cache: without the Basalt extension the command text would reach the model as a prompt.
   */
  constructor(
    manager: ManagerClient,
    hasCommand: (sessionId: string, name: string) => Promise<boolean>,
  ) {
    this.#manager = manager
    this.#hasCommand = hasCommand
  }

  read(sessionId: string, includeLog: boolean): Promise<BasaltDetailsReport> {
    const key = includeLog ? 'log' : 'plain'
    const existing = this.#inFlight.get(key)
    if (existing) return existing
    const read = this.#read(sessionId, includeLog).finally(() => this.#inFlight.delete(key))
    this.#inFlight.set(key, read)
    return read
  }

  /** Accepts only the versioned details report; returns whether the event was one. */
  receiveManagerEvent(event: ManagerEvent): boolean {
    const data = isObject(event.data) ? event.data : undefined
    if (
      event.event !== 'pi' || data?.type !== 'extension_ui_request' || data.method !== 'setStatus'
      || data.statusKey !== basaltDetailsStatusKey || typeof data.statusText !== 'string'
    ) return false
    let parsed: unknown
    try {
      parsed = JSON.parse(data.statusText)
    } catch {
      return true
    }
    const report = parseBasaltDetailsReport(parsed)
    if (report) this.#waiters.get(report.nonce)?.(report)
    return true
  }

  async #read(sessionId: string, includeLog: boolean): Promise<BasaltDetailsReport> {
    if (!await this.#hasCommand(sessionId, basaltDetailsCommand)) {
      throw new BasaltUnavailableError(
        'This Pi session has no Basalt extension loaded. Restart the session to load it.',
      )
    }
    const nonce = randomUUID()
    let timeout: ReturnType<typeof setTimeout> | undefined
    const report = new Promise<BasaltDetailsReport>((resolve, reject) => {
      this.#waiters.set(nonce, resolve)
      timeout = setTimeout(
        () => reject(new Error('The Basalt details did not arrive in time.')),
        reportTimeoutMs,
      )
    })
    try {
      await this.#manager.request({
        action: 'command',
        sessionId,
        command: {
          type: 'prompt',
          message: `/${basaltDetailsCommand} ${nonce}${includeLog ? ' log' : ''}`,
        },
      }, reportTimeoutMs)
      return await report
    } finally {
      clearTimeout(timeout)
      this.#waiters.delete(nonce)
    }
  }
}

/** The session cannot read Basalt details; the route answers 409 rather than 500. */
export class BasaltUnavailableError extends Error {}
