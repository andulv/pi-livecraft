import type {
  BrowserDialogAnswer,
  BrowserInputEvent,
  BrowserPageUi,
  BrowserSessionStatus,
} from '../../../shared/types.ts'
import type { BrowserMetrics } from './metrics.ts'
import {
  parseBrowserDialogAnswer,
  parseBrowserInputEvent,
  type BrowserSessionEvent,
} from './browser-session.ts'

/** An unacknowledged frame closes the viewer: a suspended tab must not regain credit. */
export const frameAckTimeoutMs = 5_000
/** Application liveness the tab can observe; protocol pings are invisible to page script. */
export const socketHeartbeatIntervalMs = 10_000
export const socketPingIntervalMs = 15_000
/** Bounds the sequential input dispatch queue when CDP accepts input slowly. */
export const maxQueuedSocketInput = 256

/** The subset of `ws` the viewer session needs; a fake in tests implements the same. */
export interface ViewerSocket {
  readonly bufferedAmount?: number
  send(data: string | Buffer, options?: { binary?: boolean }): void
  close(code?: number, reason?: string): void
  on(event: 'message', listener: (data: string) => void): void
  on(event: 'close', listener: () => void): void
  on(event: 'error', listener: () => void): void
  ping(): void
}

/** The subset of `BrowserSession` the viewer session needs. */
export interface ViewerSession {
  readonly metrics?: BrowserMetrics
  status(): BrowserSessionStatus
  ui(): BrowserPageUi
  currentFrame(): Buffer | undefined
  subscribe(listener: (event: BrowserSessionEvent) => void): () => void
  addViewer(): void
  releaseViewer(): void
  dispatchInput(event: BrowserInputEvent, viewerFrameMs?: number): Promise<void>
  answerDialog(answer: BrowserDialogAnswer): Promise<void>
  cursorAt(x: number, y: number): Promise<string | undefined>
}

export interface ViewerSocketOptions {
  ackTimeoutMs?: number
  heartbeatIntervalMs?: number
  pingIntervalMs?: number
  maxQueuedInput?: number
}

/**
 * One browser viewer on one WebSocket. Frames are JPEG bytes sent as binary messages,
 * paced by a single credit: the tab acknowledges a frame once decoded, and until then only
 * the newest frame is retained. The browser's WebSocket API has no receive-side
 * backpressure, so this credit is the only signal of the tab's real pace. Input arrives on
 * the same socket and is dispatched to CDP sequentially, preserving order. See
 * server/features/browser/README.md.
 */
export function attachViewerSocket(
  socket: ViewerSocket,
  session: ViewerSession,
  options: ViewerSocketOptions = {},
): void {
  const ackTimeoutMs = options.ackTimeoutMs ?? frameAckTimeoutMs
  const heartbeatIntervalMs = options.heartbeatIntervalMs ?? socketHeartbeatIntervalMs
  const pingIntervalMs = options.pingIntervalMs ?? socketPingIntervalMs
  const maxQueuedInput = options.maxQueuedInput ?? maxQueuedSocketInput

  const metrics = session.metrics
  const now = metrics?.now ?? (() => performance.now())
  let lastAckMs: number | undefined
  let closed = false
  let sentAt = 0
  let awaitingAck = false
  let viewportGeneration = 0
  let sentGeneration = -1
  let decodedGeneration = -1
  let pending: Buffer | null = null
  let ackTimer: ReturnType<typeof setTimeout> | undefined
  let inputQueue: BrowserInputEvent[] = []
  let dispatching = false
  const heldButtons = new Set<string>()
  let cursorRunning = false
  let cursorPending: { x: number; y: number } | null = null

  // Hover positions are latest-wins: a slow page probe must not queue a cursor trail.
  const runCursorQuery = (): void => {
    if (cursorRunning || closed || !cursorPending) return
    const point = cursorPending
    cursorPending = null
    cursorRunning = true
    const started = metrics?.now()
    void session
      .cursorAt(point.x, point.y)
      .then((cursor) => {
        if (!closed) sendJson({ type: 'cursor', cursor: cursor ?? 'default' })
      })
      .catch(() => {})
      .finally(() => {
        if (metrics && started !== undefined) {
          metrics.window.hoverQueries++
          metrics.window.hoverMs += metrics.now() - started
        }
        cursorRunning = false
        runCursorQuery()
      })
  }

  const sendJson = (value: unknown): void => {
    if (!closed) socket.send(JSON.stringify(value))
  }

  const sendFrame = (buffer: Buffer): void => {
    awaitingAck = true
    sentAt = now()
    sentGeneration = viewportGeneration
    ackTimer = setTimeout(() => {
      // Never restore credit: the visibility-aware reconnect establishes fresh state.
      if (metrics) metrics.window.ackTimeouts++
      socket.close(4004, 'Frame acknowledgement timed out')
    }, ackTimeoutMs)
    ackTimer.unref?.()
    if (closed) return
    socket.send(buffer, { binary: true })
    if (metrics) {
      const activity = metrics.window
      activity.sentFrames++
      activity.sentBytes += buffer.byteLength
      activity.socketPeakBytes = Math.max(activity.socketPeakBytes, socket.bufferedAmount ?? 0)
    }
  }

  const dispatchInput = (): void => {
    if (dispatching) return
    const next = inputQueue.shift()
    if (!next) return
    if (next.type === 'mousePressed') heldButtons.add(next.button)
    if (next.type === 'mouseReleased') heldButtons.delete(next.button)
    dispatching = true
    const started = now()
    // Only this viewer can request faster capture. Don't use another viewer's good
    // decode times to boost a backed-up socket or an unacknowledged viewport.
    const viewerFrameMs =
      pending || decodedGeneration !== viewportGeneration || lastAckMs === undefined
        ? undefined
        : Math.max(lastAckMs, awaitingAck ? started - sentAt : 0)
    void session
      .dispatchInput(next, viewerFrameMs)
      .catch(() => {
        if (metrics) metrics.window.discardedInputs++
      })
      .finally(() => {
        if (metrics) {
          const elapsed = metrics.now() - started
          const activity = metrics.window
          activity.inputDispatches++
          activity.inputDispatchMs += elapsed
          activity.inputDispatchMaxMs = Math.max(activity.inputDispatchMaxMs, elapsed)
        }
        dispatching = false
        if (!closed && inputQueue.length > 0) dispatchInput()
      })
  }

  const unsubscribe = session.subscribe((event) => {
    if (closed) return
    if (event.type === 'frame') {
      if (awaitingAck) {
        if (!pending) metrics?.pending(1)
        else if (metrics) metrics.window.supersededFrames++
        pending = event.buffer
      } else sendFrame(event.buffer)
      return
    }
    if (event.type === 'viewport') {
      // An old in-flight frame may still be acknowledged after this point.
      viewportGeneration++
      if (pending) metrics?.pending(-1)
      pending = null
      const queued = inputQueue.length
      inputQueue = inputQueue.filter(event =>
        !('x' in event) || (event.type === 'mouseReleased' && heldButtons.has(event.button))
      )
      if (metrics) metrics.window.discardedInputs += queued - inputQueue.length
      return
    }
    if (event.type === 'status') sendJson({ type: 'status', status: event.status })
    else if (event.type === 'url') sendJson({ type: 'url', url: event.url })
    else if (event.type === 'ui') sendJson({ type: 'ui', ui: event.ui })
  })

  session.addViewer()
  socket.on('message', (data: string) => {
    let value: unknown
    try {
      value = JSON.parse(data)
    } catch {
      return
    }
    if (!value || typeof value !== 'object') return
    const message = value as {
      type?: unknown
      event?: unknown
      answer?: unknown
      x?: unknown
      y?: unknown
    }
    if (closed) return
    if (message.type === 'frameAck') {
      // Only a frame outstanding can be acknowledged; anything else is ignored, which by
      // itself makes duplicate or stale acknowledgements harmless.
      if (!awaitingAck) return
      awaitingAck = false
      lastAckMs = now() - sentAt
      if (metrics) {
        const activity = metrics.window
        activity.acknowledgedFrames++
        activity.ackMs += lastAckMs
        activity.ackMaxMs = Math.max(activity.ackMaxMs, lastAckMs)
      }
      decodedGeneration = sentGeneration
      if (ackTimer !== undefined) clearTimeout(ackTimer)
      if (pending) {
        const queued = pending
        metrics?.pending(-1)
        pending = null
        sendFrame(queued)
      }
      return
    }
    if (message.type === 'input') {
      const input = parseBrowserInputEvent(message.event)
      if (!input) {
        if (metrics) metrics.window.discardedInputs++
        socket.close(4003, 'Invalid browser input event')
        return
      }
      // Never send the release half of a press discarded at a geometry boundary.
      const orphanRelease = input.type === 'mouseReleased' && !heldButtons.has(input.button)
        && !inputQueue.some(event => event.type === 'mousePressed' && event.button === input.button)
      // A release must still clear a held button, even if the page resized mid-drag.
      if (
        orphanRelease
        || ('x' in input && input.type !== 'mouseReleased'
          && decodedGeneration !== viewportGeneration)
      ) {
        if (metrics) metrics.window.discardedInputs++
        return
      }
      if (inputQueue.length + (dispatching ? 1 : 0) >= maxQueuedInput) {
        if (metrics) metrics.window.discardedInputs++
        socket.close(4008, 'Input backlog exceeded')
        return
      }
      inputQueue.push(input)
      if (metrics) {
        const activity = metrics.window
        if (input.type === 'mouseWheel') activity.wheelInputs++
        else if ('x' in input) activity.pointerInputs++
        else activity.keyInputs++
        activity.inputQueuePeak = Math.max(
          activity.inputQueuePeak,
          inputQueue.length + Number(dispatching),
        )
      }
      dispatchInput()
      return
    }
    if (message.type === 'hover') {
      const { x, y } = message
      if (
        typeof x !== 'number' || typeof y !== 'number' || !Number.isFinite(x) || !Number.isFinite(y)
      ) {
        return
      }
      if (cursorPending && metrics) metrics.window.coalescedHovers++
      cursorPending = { x, y }
      runCursorQuery()
      return
    }
    if (message.type === 'dialog') {
      // Not queued behind input: a dialog blocks the page, and input waits for it anyway.
      const answer = parseBrowserDialogAnswer(message.answer)
      if (!answer) {
        socket.close(4003, 'Invalid browser dialog answer')
        return
      }
      void session.answerDialog(answer).catch(() => {})
    }
  })
  socket.on('close', () => {
    if (closed) return
    closed = true
    if (ackTimer !== undefined) clearTimeout(ackTimer)
    if (pending) metrics?.pending(-1)
    if (metrics) metrics.window.discardedInputs += inputQueue.length
    pending = null
    inputQueue = []
    unsubscribe()
    session.releaseViewer()
  })
  socket.on('error', () => {
    socket.close()
  })

  const heartbeat = setInterval(() => sendJson({ type: 'heartbeat' }), heartbeatIntervalMs)
  heartbeat.unref?.()
  const ping = setInterval(() => {
    if (!closed) socket.ping()
  }, pingIntervalMs)
  ping.unref?.()
  socket.on('close', () => {
    clearInterval(heartbeat)
    clearInterval(ping)
  })

  const status = session.status()
  sendJson({ type: 'status', status })
  if (status.url) sendJson({ type: 'url', url: status.url })
  sendJson({ type: 'ui', ui: session.ui() })
  const cached = session.currentFrame()
  if (cached) sendFrame(cached)
}
