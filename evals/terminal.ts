import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { cpus } from 'node:os'
import { monitorEventLoopDelay } from 'node:perf_hooks'
import { setTimeout as wait } from 'node:timers/promises'
import { TerminalMetrics } from '../server/features/terminal/metrics.ts'
import { TerminalSession, type TerminalPty } from '../server/features/terminal/session.ts'
import { attachTerminalSocket } from '../server/features/terminal/socket.ts'

// Fixed UTF-8 string chunks: the PTY adapter already decodes bytes before onData.
// Split the ANSI reset across chunks; include wide and supplementary characters.
const line = '\x1b[32mcompile 终端 🟢 123456789\x1b[0m\r\n'
const chunk = line.repeat(128)
const split = chunk.length - 4
const burst = [chunk.slice(0, split), chunk.slice(split) + chunk.repeat(7)]
const bursts = 128
const bytes = Buffer.byteLength(chunk) * 8 * bursts
const repeats = 5

/** A draining socket: exercise real replay, framing and fan-out, but no network or renderer. */
class Viewer extends EventEmitter {
  bufferedAmount = 0
  bytes = 0
  send(payload: string | Uint8Array): void {
    if (typeof payload !== 'string') this.bytes += payload.byteLength
  }
  ping(): void {}
  close(): void {
    this.emit('close')
  }
}

async function run(
  viewers: number,
  instrumented: boolean,
  scenario: 'none' | 'idle' | 'output' = 'output',
) {
  const metrics = instrumented ? new TerminalMetrics() : undefined
  let produce: (data: string) => void = () => assert.fail('missing PTY listener')
  let paused = false
  const pty: TerminalPty = {
    process: 'fixture',
    onData(listener) {
      produce = listener
      return { dispose() {} }
    },
    onExit: () => ({ dispose() {} }),
    pause() {
      paused = true
    },
    resume() {
      paused = false
    },
    write() {},
    resize() {},
    kill() {},
  }
  const session = new TerminalSession({ workspacePath: '', spawnPty: () => pty, metrics })
  const sockets = Array.from({ length: viewers }, () => new Viewer())
  const loop = monitorEventLoopDelay({ resolution: 2 })
  try {
    if (scenario !== 'none') await session.start()
    for (const socket of sockets) {
      attachTerminalSocket(socket, session)
      socket.bytes = 0
    }
    metrics?.drain()
    loop.enable()
    await wait(5)
    loop.reset()
    const cpu = process.cpuUsage()
    const start = performance.now()
    if (scenario !== 'output') await wait(300)
    else {
      for (let i = 0; i < bursts; i++) {
        do {
          await wait(1)
          if (performance.now() - start > 30_000) throw new Error('PTY stalled')
        } while (paused)
        for (const part of burst) produce(part)
      }
    }
    const mirror = await session.settledMirror()
    const elapsedMs = performance.now() - start
    const used = process.cpuUsage(cpu)
    const cpuMs = (used.user + used.system) / 1000
    const activity = metrics?.drain()
    const inputBytes = scenario === 'output' ? bytes : 0
    const mib = inputBytes / 2 ** 20
    assert.equal(mirror?.parsedOffset ?? 0, inputBytes)
    if (activity) {
      assert.equal(activity.live, Number(scenario !== 'none'))
      assert.equal(activity.unwatched, Number(scenario !== 'none' && viewers === 0))
      assert.equal(activity.ptyBytes, inputBytes)
      assert.equal(activity.mirrorPendingBytes, 0)
      assert.equal(activity.outputBytes, sockets.reduce((n, s) => n + s.bytes, 0))
      assert.equal(activity.liveEncodes, viewers ? activity.flushes : 0)
      assert.equal(activity.outputBytes, viewers * (inputBytes + 8 * activity.flushes))
    }
    for (const socket of sockets) assert.equal(socket.bytes, sockets[0].bytes)
    return {
      scenario,
      viewers,
      instrumented,
      inputBytes,
      elapsedMs,
      cpuMs,
      cpuMsPerMiB: mib ? cpuMs / mib : null,
      mibPerSecond: mib * 1000 / elapsedMs,
      payloadBytesPerViewer: sockets[0]?.bytes ?? 0,
      loopSamples: loop.count,
      loopP50Ms: loop.percentile(50) / 1e6,
      loopP95Ms: loop.percentile(95) / 1e6,
      loopP99Ms: loop.count >= 100 ? loop.percentile(99) / 1e6 : null,
      loopMaxMs: loop.max / 1e6,
      activity,
    }
  } finally {
    loop.disable()
    for (const socket of sockets) socket.close()
    session.stop()
  }
}

// Warm up both paths, then alternate order to reduce JIT and run-order bias.
for (const enabled of [false, true]) await run(2, enabled)
const runs = []
for (let i = 0; i < repeats; i++) {
  runs.push(await run(0, true, 'none'), await run(0, true, 'idle'))
  for (const viewers of [0, 1, 2]) {
    for (const enabled of [i % 2 === 0, i % 2 !== 0]) runs.push(await run(viewers, enabled))
  }
}
console.log(
  JSON.stringify({
    node: process.version,
    platform: process.platform,
    cpu: cpus()[0]?.model,
    repeats,
    runs,
  }),
)
