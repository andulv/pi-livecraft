import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import test from 'node:test'
import { BrowserMetrics } from '../server/features/browser/metrics.ts'
import type {
  BrowserDialogAnswer,
  BrowserInputEvent,
  BrowserSessionStatus,
} from '../shared/types.ts'
import type { BrowserSessionEvent } from '../server/features/browser/browser-session.ts'
import {
  attachViewerSocket,
  type ViewerSession,
  type ViewerSocket,
} from '../server/features/browser/viewer-socket.ts'

class FakeSocket extends EventEmitter implements ViewerSocket {
  readonly sent: Array<{ data: string | Buffer; binary: boolean }> = []
  closedWith: number | undefined
  pingCount = 0

  send(data: string | Buffer, options?: { binary?: boolean }): void {
    this.sent.push({ data, binary: options?.binary === true })
  }

  close(code?: number): void {
    this.closedWith = code
    this.emit('close')
  }

  // The message listener is registered for string data only.
  receive(value: unknown): void {
    this.emit('message', JSON.stringify(value))
  }

  ping(): void {
    this.pingCount += 1
  }
}

function fakeSession(metrics = new BrowserMetrics()): ViewerSession & {
  metrics: BrowserMetrics
  emitEvent: (event: BrowserSessionEvent) => void
  input: BrowserInputEvent[]
  answers: BrowserDialogAnswer[]
  cursors: Array<[number, number]>
  viewers: () => number
  releaseDispatch: () => void
} {
  const listeners = new Set<(event: BrowserSessionEvent) => void>()
  const input: BrowserInputEvent[] = []
  const answers: BrowserDialogAnswer[] = []
  const cursors: Array<[number, number]> = []
  const dispatchWaiters: Array<() => void> = []
  let viewers = 0
  const status: BrowserSessionStatus = {
    state: 'live',
    url: 'https://example.dev',
    error: undefined,
    viewport: { width: 1280, height: 900, mobile: false },
  }
  return {
    metrics,
    status: () => status,
    ui: () => ({ loading: false }),
    currentFrame: () => undefined,
    subscribe(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    addViewer: () => {
      viewers += 1
    },
    releaseViewer: () => {
      viewers -= 1
    },
    dispatchInput(event) {
      input.push(event)
      return new Promise<void>((resolve) => {
        dispatchWaiters.push(resolve)
      })
    },
    answerDialog: async (answer) => {
      answers.push(answer)
    },
    cursorAt: async (x, y) => {
      cursors.push([x, y])
      return 'pointer'
    },
    releaseDispatch: async () => {
      while (dispatchWaiters.length > 0) {
        dispatchWaiters.shift()?.()
        // Let the dispatch chain's finally pick up the next queued event.
        await Promise.resolve()
        await Promise.resolve()
      }
    },
    emitEvent: (event) => {
      for (const listener of listeners) listener(event)
    },
    input,
    answers,
    cursors,
    viewers: () => viewers,
  }
}

const fastOptions = { ackTimeoutMs: 10_000, heartbeatIntervalMs: 60_000, pingIntervalMs: 60_000 }

function sentFrames(socket: FakeSocket): Buffer[] {
  return socket.sent.filter(({ binary }) => binary).map(({ data }) => data as Buffer)
}

function sentControls(socket: FakeSocket): unknown[] {
  return socket.sent.filter(({ binary }) => !binary).map(({ data }) => JSON.parse(String(data)))
}

test('sends the cached frame through credit accounting and status on attach', () => {
  const session = fakeSession()
  const socket = new FakeSocket()
  attachViewerSocket(socket, session, fastOptions)
  assert.deepEqual(sentControls(socket).map((value) => (value as { type: string }).type), [
    'status',
    'url',
    'ui',
  ])
  assert.equal(session.viewers(), 1)

  const frame = Buffer.from([1, 2, 3])
  session.emitEvent({ type: 'frame', buffer: frame })
  assert.deepEqual(sentFrames(socket), [frame])

  socket.close()
  assert.equal(session.viewers(), 0)
})

test('retains only the newest frame while one is outstanding, flushed by the ack', () => {
  const session = fakeSession()
  const socket = new FakeSocket()
  attachViewerSocket(socket, session, fastOptions)

  session.emitEvent({ type: 'frame', buffer: Buffer.from([1]) })
  session.emitEvent({ type: 'frame', buffer: Buffer.from([2]) })
  session.emitEvent({ type: 'frame', buffer: Buffer.from([3]) })
  assert.deepEqual(sentFrames(socket), [Buffer.from([1])])

  socket.receive({ type: 'frameAck' })
  assert.deepEqual(sentFrames(socket), [Buffer.from([1]), Buffer.from([3])])

  // A static page's last frame still arrives: ack with nothing pending just restores credit.
  socket.receive({ type: 'frameAck' })
  session.emitEvent({ type: 'frame', buffer: Buffer.from([4]) })
  assert.deepEqual(sentFrames(socket), [Buffer.from([1]), Buffer.from([3]), Buffer.from([4])])
})

test('one slow viewer supersedes pending frames without delaying another or losing ACKs across samples', () => {
  let now = 0
  const metrics = new BrowserMetrics(() => now)
  const session = fakeSession(metrics)
  const fast = new FakeSocket()
  const slow = new FakeSocket()
  attachViewerSocket(fast, session, fastOptions)
  attachViewerSocket(slow, session, fastOptions)
  for (let i = 1; i <= 4; i++) {
    session.emitEvent({ type: 'frame', buffer: Buffer.from([i]) })
    now += 2
    fast.receive({ type: 'frameAck' })
  }
  const before = metrics.drain()
  assert.equal(before.sentFrames, 5)
  assert.equal(before.sentBytes, 5)
  assert.equal(before.acknowledgedFrames, 4)
  assert.equal(before.ackMaxMs, 2)
  assert.equal(before.supersededFrames, 2)
  assert.equal(before.pendingFramesPeak, 1)
  slow.receive({ type: 'frameAck' })
  assert.deepEqual(sentFrames(slow), [Buffer.from([1]), Buffer.from([4])])
  assert.equal(metrics.window.ackMaxMs, 8)
  assert.equal(metrics.window.sentFrames, 1)
  fast.close()
  slow.close()
  metrics.drain()
  assert.equal(metrics.window.pendingFramesPeak, 0)
})

test('only current frame feedback from the input sender can request faster page capture', async () => {
  let now = 0
  const session = fakeSession(new BrowserMetrics(() => now))
  const samples: Array<number | undefined> = []
  session.dispatchInput = async (_, viewerFrameMs) => {
    samples.push(viewerFrameMs)
  }
  const slow = new FakeSocket()
  const fast = new FakeSocket()
  attachViewerSocket(slow, session, fastOptions)
  attachViewerSocket(fast, session, fastOptions)
  const input = { type: 'input', event: { type: 'insertText', text: 'x' } }
  const frame = () => session.emitEvent({ type: 'frame', buffer: Buffer.from([1]) })
  const ack = { type: 'frameAck' }
  frame()
  now = 5
  fast.receive(ack)
  slow.receive(input)
  fast.receive(input)
  assert.deepEqual(samples, [undefined, 5])
  await new Promise(resolve => setImmediate(resolve))

  now = 70
  slow.receive(ack)
  slow.receive(input)
  frame()
  now = 130
  fast.receive(input)
  assert.deepEqual(samples.slice(-2), [70, 60]) // previous slow ACK and a currently delayed ACK
  await new Promise(resolve => setImmediate(resolve))

  frame()
  fast.receive(input)
  session.emitEvent({ type: 'viewport' })
  slow.receive(ack)
  slow.receive(input)
  assert.deepEqual(samples.slice(-2), [undefined, undefined]) // pending frame or stale viewport
  slow.close()
  fast.close()
})

test('ignores acknowledgements with nothing outstanding', () => {
  const session = fakeSession()
  const socket = new FakeSocket()
  attachViewerSocket(socket, session, fastOptions)
  socket.receive({ type: 'frameAck' })
  socket.receive({ type: 'frameAck' })
  assert.deepEqual(sentFrames(socket), [])

  session.emitEvent({ type: 'frame', buffer: Buffer.from([9]) })
  socket.receive({ type: 'frameAck' })
  socket.receive({ type: 'frameAck' })
  session.emitEvent({ type: 'frame', buffer: Buffer.from([8]) })
  // The duplicate ack must not have granted a second credit: frames stayed ordered.
  assert.deepEqual(sentFrames(socket), [Buffer.from([9]), Buffer.from([8])])
})

test('closes the viewer when a frame is not acknowledged', async () => {
  const session = fakeSession()
  const socket = new FakeSocket()
  attachViewerSocket(socket, session, { ...fastOptions, ackTimeoutMs: 20 })
  session.emitEvent({ type: 'frame', buffer: Buffer.from([1]) })
  session.emitEvent({ type: 'frame', buffer: Buffer.from([2]) })

  await new Promise((resolve) => setTimeout(resolve, 40))
  assert.equal(socket.closedWith, 4004)
  assert.equal(session.metrics.window.ackTimeouts, 1)
  assert.deepEqual(sentFrames(socket), [Buffer.from([1])])
  // No further frames after the timeout, and the viewer was released.
  session.emitEvent({ type: 'frame', buffer: Buffer.from([3]) })
  assert.equal(sentFrames(socket).length, 1)
  assert.equal(session.viewers(), 0)
})

test('drops the pending frame when the viewport changes', () => {
  const session = fakeSession()
  const socket = new FakeSocket()
  attachViewerSocket(socket, session, fastOptions)
  session.emitEvent({ type: 'frame', buffer: Buffer.from([1]) })
  session.emitEvent({ type: 'frame', buffer: Buffer.from([2]) })
  session.emitEvent({ type: 'viewport' })
  socket.receive({ type: 'frameAck' })
  assert.deepEqual(sentFrames(socket), [Buffer.from([1])])
})

test('a click on old pixels is ignored until this viewer acknowledges a new-size frame', async () => {
  const session = fakeSession()
  const socket = new FakeSocket()
  attachViewerSocket(socket, session, fastOptions)
  const press = {
    type: 'input',
    event: { type: 'mousePressed', x: 20, y: 20, button: 'left', clickCount: 1, modifiers: 0 },
  }
  session.emitEvent({ type: 'frame', buffer: Buffer.from('old') })
  session.emitEvent({ type: 'viewport' })
  session.emitEvent({ type: 'frame', buffer: Buffer.from('new') })
  socket.receive(press)
  socket.receive({ type: 'input', event: { ...press.event, type: 'mouseReleased' } })
  socket.receive({ type: 'frameAck' }) // old image; new one still decoding
  socket.receive(press)
  assert.equal(session.input.length, 0)
  socket.receive({ type: 'frameAck' })
  socket.receive(press)
  assert.equal(session.input.length, 1)
  socket.close()
})

test('dispatches input in order, rejects invalid events, and bounds the backlog', async () => {
  const session = fakeSession()
  const socket = new FakeSocket()
  attachViewerSocket(socket, session, { ...fastOptions, maxQueuedInput: 3 })
  session.emitEvent({ type: 'frame', buffer: Buffer.from('current') })
  socket.receive({ type: 'frameAck' })

  const move = (x: number): BrowserInputEvent => ({
    type: 'mouseMoved',
    x,
    y: 0,
    button: 'none',
    clickCount: 0,
    modifiers: 0,
  })
  socket.receive({ type: 'input', event: move(1) })
  socket.receive({
    type: 'input',
    event: { type: 'keyDown', key: 'a', code: 'KeyA', keyCode: 65, modifiers: 0 },
  })
  socket.receive({ type: 'input', event: move(3) })
  session.releaseDispatch()
  await new Promise((resolve) => setImmediate(resolve))
  const labels = session.input.map((event) =>
    event.type === 'mouseMoved' ? String(event.x) : event.type
  )
  assert.deepEqual(labels, ['1', 'keyDown', '3'])
  assert.equal(session.metrics.window.pointerInputs, 2)
  assert.equal(session.metrics.window.keyInputs, 1)
  assert.equal(session.metrics.window.inputQueuePeak, 3)
  assert.equal(session.metrics.window.inputDispatches, 3)

  // Slow CDP: the in-flight dispatch plus the queued backlog reaches the bound.
  socket.receive({ type: 'input', event: move(4) })
  socket.receive({ type: 'input', event: move(5) })
  socket.receive({ type: 'input', event: move(6) })
  socket.receive({ type: 'input', event: move(7) })
  assert.equal(socket.closedWith, 4008)
  assert.equal(session.metrics.window.discardedInputs, 3)
  session.releaseDispatch()

  socket.receive({ type: 'input', event: { type: 'bogus' } })
  const fresh = new FakeSocket()
  attachViewerSocket(fresh, fakeSession(), { ...fastOptions })
  fresh.receive({ type: 'input', event: { type: 'bogus' } })
  assert.equal(fresh.closedWith, 4003)
})

test('sends page UI snapshots and forwards only valid dialog answers', () => {
  const session = fakeSession()
  const socket = new FakeSocket()
  attachViewerSocket(socket, session, fastOptions)
  const ui = { loading: false, dialog: { id: 1, type: 'confirm' as const, message: 'Sure?' } }
  session.emitEvent({ type: 'ui', ui })
  assert.deepEqual(sentControls(socket).slice(-1), [{ type: 'ui', ui }])

  socket.receive({ type: 'dialog', answer: { dialogId: 1, accept: true, promptText: 'yes' } })
  assert.deepEqual(session.answers, [{ dialogId: 1, accept: true, promptText: 'yes' }])

  socket.receive({ type: 'dialog', answer: { accept: true } })
  assert.equal(socket.closedWith, 4003)
  assert.equal(session.answers.length, 1)
})

test('answers hover positions with the page cursor and ignores malformed ones', async () => {
  const session = fakeSession()
  const socket = new FakeSocket()
  attachViewerSocket(socket, session, fastOptions)
  socket.receive({ type: 'hover', x: 12, y: 34 })
  socket.receive({ type: 'hover', x: 56, y: 78 })
  await new Promise((resolve) => setImmediate(resolve))
  assert.deepEqual(session.cursors, [[12, 34], [56, 78]])
  assert.deepEqual(sentControls(socket).slice(-1), [{ type: 'cursor', cursor: 'pointer' }])

  // Malformed hovers are ignored, not fatal: the viewer keeps its stream.
  socket.receive({ type: 'hover', x: 'no', y: 34 })
  socket.receive({ type: 'hover', x: 1 })
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(socket.closedWith, undefined)
  assert.deepEqual(session.cursors, [[12, 34], [56, 78]])
})
