import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { cpus } from 'node:os'
import type { BrowserSessionEvent } from '../server/features/browser/browser-session.ts'
import { BrowserMetrics } from '../server/features/browser/metrics.ts'
import { attachViewerSocket, type ViewerSession } from '../server/features/browser/viewer-socket.ts'

// Isolate the transport, not CDP, JPEG encoding, network bandwidth or browser rendering.
const frames = Array.from({ length: 8 }, (_, i) => Buffer.alloc(128 * 1024, i))
const frameCount = 12_000
const ack = '{"type":"frameAck"}'

class Viewer extends EventEmitter {
  received = 0
  last?: Buffer
  closed?: number
  send(data: string | Buffer): void {
    if (typeof data === 'string') return
    this.received++
    this.last = data
  }
  close(code = 1000): void {
    this.closed = code
    this.emit('close')
  }
  ping(): void {}
}

function run(count: number, slow: boolean, instrumented: boolean) {
  const metrics = instrumented ? new BrowserMetrics() : undefined
  const listeners = new Set<(event: BrowserSessionEvent) => void>()
  let viewers = 0
  const session: ViewerSession = {
    metrics,
    status: () => ({ state: 'live' }),
    ui: () => ({ loading: false }),
    currentFrame: () => undefined,
    subscribe(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    addViewer() {
      viewers++
    },
    releaseViewer() {
      viewers--
    },
    dispatchInput: async () => {},
    answerDialog: async () => {},
    cursorAt: async () => undefined,
  }
  const sockets = Array.from({ length: count }, () => new Viewer())
  for (const socket of sockets) attachViewerSocket(socket, session)
  const cpu = process.cpuUsage()
  const start = performance.now()
  for (let i = 0; i < frameCount && viewers; i++) {
    const frame = frames[i % frames.length]
    for (const listener of listeners) listener({ type: 'frame', buffer: frame })
    for (const socket of sockets) {
      // The slow viewer acknowledges every fifth production, without actual clock delays.
      if (!slow || socket !== sockets[0] || i % 5 === 4) socket.emit('message', ack)
    }
  }
  if (slow) sockets[0].emit('message', ack)
  const elapsedMs = performance.now() - start
  const used = process.cpuUsage(cpu)
  const sample = metrics?.drain()
  for (const socket of sockets) {
    assert.equal(socket.last, frames.at(-1))
    assert.equal(socket.received, slow && socket === sockets[0] ? frameCount / 5 + 1 : frameCount)
    socket.close()
  }
  assert.equal(viewers, 0)
  assert.equal(listeners.size, 0)
  if (sample) {
    assert.equal(sample.sentFrames, sample.acknowledgedFrames)
    assert.equal(sample.sentFrames + sample.supersededFrames, count * frameCount)
    assert.equal(sample.sentBytes, sample.sentFrames * frames[0].length)
  }
  // With dispatch held in the microtask queue, a burst over the bound must close only its sender.
  const flood = new Viewer()
  attachViewerSocket(flood, session, { maxQueuedInput: 8 })
  for (let i = 0; i < 9; i++) {
    flood.emit('message', '{"type":"input","event":{"type":"insertText","text":"x"}}')
  }
  assert.equal(flood.closed, 4008)
  assert.equal(listeners.size, 0)
  return {
    count,
    slow,
    instrumented,
    elapsedMs,
    cpuMs: (used.user + used.system) / 1000,
    sent: sockets.map(socket => socket.received),
    superseded: sample?.supersededFrames,
  }
}

for (const enabled of [true, false]) run(5, false, enabled)
const runs = []
for (let i = 0; i < 5; i++) {
  for (
    const [count, slow] of [[0, false], [1, false], [2, false], [5, false], [2, true]] as const
  ) {
    for (const enabled of [i % 2 === 0, i % 2 !== 0]) runs.push(run(count, slow, enabled))
  }
}
console.log(JSON.stringify({ node: process.version, cpu: cpus()[0]?.model, frameCount, runs }))
