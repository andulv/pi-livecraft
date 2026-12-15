import { encodeTerminalFrame } from '../../../shared/terminal-output.ts'
import {
  parseTerminalInput,
  parseTerminalResize,
  type TerminalEvent,
  type TerminalSession,
} from './session.ts'

/**
 * An unacknowledged-but-congested socket is polled at this interval until the tab drains;
 * the PTY gate pauses reading while congested, so only this poll resumes it.
 */
export const terminalCongestionPollMs = 100
/** Outbound bytes buffered before the PTY read is paused. */
export const terminalCongestionLimitBytes = 512 * 1024
export const terminalPingIntervalMs = 30_000

/** The subset of `ws` the terminal session needs; a fake in tests implements the same. */
export interface TerminalSocket {
  send(data: string | Uint8Array): void
  close(code?: number, reason?: string): void
  on(event: 'message', listener: (data: string) => void): void
  on(event: 'close', listener: () => void): void
  on(event: 'error', listener: () => void): void
  ping(): void
  readonly bufferedAmount: number
}

/** The subset of `TerminalSession` the terminal socket needs. */
export type TerminalSocketSession = Pick<
  TerminalSession,
  'metrics' | 'replay' | 'subscribe' | 'write' | 'resize'
>

// Each live fan-out uses one short-lived event object. Key by that object, never the
// ring-buffer chunk: the session retains no encoded payloads after delivery.
type Payload = string | Uint8Array
const livePayloads = new WeakMap<TerminalEvent, Payload>()

function encode(event: TerminalEvent, liveSession?: TerminalSocketSession): Payload {
  if (liveSession) {
    const cached = livePayloads.get(event)
    if (cached !== undefined) return cached
    if (event.type === 'output' && liveSession.metrics) liveSession.metrics.window.liveEncodes++
  }
  const payload = event.type === 'status'
    ? JSON.stringify(event)
    : encodeTerminalFrame(event.id, event.bytes)
  if (liveSession) livePayloads.set(event, payload)
  return payload
}

export interface TerminalSocketOptions {
  lastEventId?: number
  pingIntervalMs?: number
  congestionLimitBytes?: number
  congestionPollMs?: number
}

/**
 * One embedded-terminal viewer on one WebSocket. Terminal output is ordered and lossless,
 * so instead of dropping, an outbound backlog pauses the PTY read (the session's congestion
 * gate) until the tab drains; the replay buffer resumes the tab from its last seen event id
 * after a reconnect. Input and resize arrive on the same socket. See
 * server/features/terminal/README.md.
 */
export function attachTerminalSocket(
  socket: TerminalSocket,
  session: TerminalSocketSession,
  options: TerminalSocketOptions = {},
): void {
  const pingIntervalMs = options.pingIntervalMs ?? terminalPingIntervalMs
  const congestionLimit = options.congestionLimitBytes ?? terminalCongestionLimitBytes
  const congestionPollMs = options.congestionPollMs ?? terminalCongestionPollMs

  let closed = false
  let congested = false
  let congestionTimer: ReturnType<typeof setInterval> | undefined

  const pauseIfCongested = (): void => {
    if (closed || congested || !subscription || socket.bufferedAmount < congestionLimit) return
    congested = true
    subscription.setCongested(true)
    congestionTimer = setInterval(() => {
      if (closed || socket.bufferedAmount < congestionLimit / 2) {
        if (congestionTimer !== undefined) clearInterval(congestionTimer)
        congestionTimer = undefined
        if (!closed) {
          congested = false
          subscription?.setCongested(false)
        }
      }
    }, congestionPollMs)
    congestionTimer.unref?.()
  }

  const deliver = (event: TerminalEvent): void => {
    if (closed) return
    if (event.type === 'output') pauseIfCongested()
    if (closed) return
    const payload = encode(event, subscription ? session : undefined)
    socket.send(payload)
    if (typeof payload === 'string') return
    const activity = session.metrics?.window
    if (activity) {
      // Count the binary frame including its offset. Replay precedes subscribe.
      if (subscription) {
        activity.outputMessages++
        activity.outputBytes += payload.length
      } else activity.replayBytes += payload.length
      activity.socketPeakBytes = Math.max(activity.socketPeakBytes, socket.bufferedAmount)
    }
  }

  let subscription: ReturnType<typeof session.subscribe> | undefined

  socket.on('message', (data: string) => {
    let value: unknown
    try {
      value = JSON.parse(data)
    } catch {
      return
    }
    if (!value || typeof value !== 'object') return
    const message = value as { type?: unknown }
    if (message.type === 'input') {
      const input = parseTerminalInput(message)
      if (input === null) {
        socket.close(4003, 'Invalid terminal input payload')
        return
      }
      session.write(input)
      return
    }
    if (message.type === 'resize') {
      const resize = parseTerminalResize(message)
      if (resize === null) {
        socket.close(4003, 'Invalid terminal resize payload')
        return
      }
      session.resize(resize.cols, resize.rows)
      return
    }
  })
  socket.on('close', () => {
    closed = true
    if (congestionTimer !== undefined) clearInterval(congestionTimer)
    subscription?.setCongested(false)
    subscription?.unsubscribe()
  })
  socket.on('error', () => {
    socket.close()
  })

  const ping = setInterval(() => {
    if (!closed) socket.ping()
  }, pingIntervalMs)
  ping.unref?.()
  socket.on('close', () => clearInterval(ping))

  // Replay the buffered tail after the client's resume offset first; both this loop and
  // the subscribe below are synchronous, so no live event can slip between them.
  for (const event of session.replay(options.lastEventId)) deliver(event)
  subscription = session.subscribe(deliver)
}
