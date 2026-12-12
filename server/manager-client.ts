import { randomUUID } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { connect, type Socket } from 'node:net'
import { JsonLineDecoder, MAX_SESSION_RECORD_SIZE, encodeJsonLine } from './jsonl.ts'
import type { ManagerMessage, ManagerRequest } from '../shared/types.ts'
import {
  measureOperation,
  operationLedger,
  safeOperationDetail,
} from './features/diagnostics/operations.ts'

interface PendingRequest {
  resolve: (value: unknown) => void
  reject: (error: Error) => void
  timeout: NodeJS.Timeout
}

const connectionGracePeriodMs = 1_000

/** A failed retry is not another transition to disconnected. Keep retry cadence independent
 * from cache invalidation, UI notification and the one-minute outage heartbeat. */
export class ManagerOutage {
  #started?: number
  #reported = 0
  #retries = 0

  closed(now: number): 'disconnected' | 'retrying' | undefined {
    if (this.#started === undefined) {
      this.#started = this.#reported = now
      return 'disconnected'
    }
    this.#retries++
    if (now - this.#reported < 60_000) return undefined
    this.#reported = now
    return 'retrying'
  }

  progress(now: number): { durationMs: number; failedRetries: number } | undefined {
    if (this.#started === undefined) return undefined
    return { durationMs: Math.round(now - this.#started), failedRetries: this.#retries }
  }

  recovered(now: number) {
    const summary = this.progress(now)
    this.#started = undefined
    this.#retries = 0
    return summary
  }
}

export class ManagerClient extends EventEmitter {
  readonly #outage = new ManagerOutage()
  readonly #host: string
  readonly #port: number
  readonly #pending = new Map<string, PendingRequest>()
  readonly #connectionWaiters = new Set<() => void>()
  #socket: Socket | null = null
  #reconnectTimer: NodeJS.Timeout | null = null
  connected = false

  constructor(host: string, port: number) {
    super()
    this.#host = host
    this.#port = port
  }

  start(): void {
    this.#connect()
  }

  /** Waits briefly for the normal startup/reconnect race before reporting manager unavailability. */
  async request(request: Omit<ManagerRequest, 'id'>, timeoutMs = 35_000): Promise<unknown> {
    // Reading diagnostics must not show up in the diagnostics it reads.
    if (request.action === 'diagnostics') return this.#send(request, timeoutMs)
    const origin = operationLedger.currentOrigin()
    return measureOperation(
      'manager-rpc',
      managerRequestDetail(request),
      () => this.#send(origin ? { ...request, origin } : request, timeoutMs),
    )
  }

  async #send(request: Omit<ManagerRequest, 'id'>, timeoutMs: number): Promise<unknown> {
    if (!this.#socket?.writable || !this.connected) await this.#waitForConnection()
    if (!this.#socket?.writable || !this.connected)
      throw new Error('Pi manager is unavailable')
    const id = randomUUID()
    return new Promise((resolve, reject) => {
      const timeout = setTimeout(() => {
        this.#pending.delete(id)
        reject(new Error(`Manager request timed out: ${request.action}`))
      }, timeoutMs)
      this.#pending.set(id, { resolve, reject, timeout })
      this.#socket?.write(encodeJsonLine({ ...request, id }))
    })
  }

  /** Establishes the local connection and reinstalls the required listeners after each reconnect. */
  #connect(): void {
    if (this.#socket) return
    const socket = connect({ host: this.#host, port: this.#port })
    this.#socket = socket
    const decoder = new JsonLineDecoder(
      (value) => this.#receive(value),
      MAX_SESSION_RECORD_SIZE,
    )

    socket.setNoDelay(true)
    socket.on('connect', () => {
      this.connected = true
      this.#resolveConnectionWaiters()
      this.emit('connected', this.#outage.recovered(performance.now()))
    })
    socket.on('data', (chunk) => {
      try {
        decoder.push(chunk)
      } catch (error) {
        socket.destroy(error instanceof Error ? error : new Error(String(error)))
      }
    })
    socket.on('end', () => decoder.end())
    socket.on('error', () => undefined)
    socket.on('close', () => {
      this.connected = false
      this.#socket = null
      this.#rejectPending(new Error('Connection to Pi manager closed'))
      const now = performance.now()
      const transition = this.#outage.closed(now)
      if (transition === 'disconnected') this.emit(transition)
      if (transition === 'retrying') this.emit(transition, this.#outage.progress(now))
      this.#scheduleReconnect()
    })
  }

  #scheduleReconnect(): void {
    if (this.#reconnectTimer) return
    this.#reconnectTimer = setTimeout(() => {
      this.#reconnectTimer = null
      this.#connect()
    }, 500)
  }

  /** Resolves when a connection arrives, or after the grace period expires. */
  #waitForConnection(): Promise<void> {
    if (this.#socket?.writable && this.connected) return Promise.resolve()
    return new Promise((resolve) => {
      const waiter = () => {
        clearTimeout(timeout)
        this.#connectionWaiters.delete(waiter)
        resolve()
      }
      const timeout = setTimeout(() => {
        this.#connectionWaiters.delete(waiter)
        resolve()
      }, connectionGracePeriodMs)
      this.#connectionWaiters.add(waiter)
    })
  }

  #resolveConnectionWaiters(): void {
    for (const waiter of this.#connectionWaiters) waiter()
  }

  /** Dispatches events and resolves requests from their RPC identifier. */
  #receive(value: unknown): void {
    if (!isManagerMessage(value)) return
    if (value.kind === 'event') {
      this.emit('event', value)
      return
    }
    const pending = this.#pending.get(value.id)
    if (!pending) return
    clearTimeout(pending.timeout)
    this.#pending.delete(value.id)
    if (value.ok) pending.resolve(value.data)
    else pending.reject(new Error(value.error ?? 'Manager request failed'))
  }

  /** Rejects open requests when the manager connection disappears. */
  #rejectPending(error: Error): void {
    for (const pending of this.#pending.values()) {
      clearTimeout(pending.timeout)
      pending.reject(error)
    }
    this.#pending.clear()
  }
}

function isManagerMessage(value: unknown): value is ManagerMessage {
  if (typeof value !== 'object' || value === null) return false
  const message = value as { kind?: unknown }
  return message.kind === 'response' || message.kind === 'event'
}

/** Names a manager request for the operation ledger; Pi command types are sanitized. */
function managerRequestDetail(request: Omit<ManagerRequest, 'id'>): string {
  return request.action === 'command'
    ? `command:${safeOperationDetail(request.command?.type)}`
    : request.action
}
