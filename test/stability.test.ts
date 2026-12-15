import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import test from 'node:test'
import { TerminalMetrics } from '../server/features/terminal/metrics.ts'
import {
  type BrowserCaptureSample,
  type LoopDelayHistogram,
  StabilityMonitor,
  type StabilityLogKind,
} from '../server/features/diagnostics/stability.ts'

class FakeHistogram implements LoopDelayHistogram {
  max = 0
  p50 = 0
  p99 = 0
  percentile(percentile: number): number {
    return percentile === 50 ? this.p50 : this.p99
  }
  reset(): void {
    this.max = 0
  }
  enable(): void {}
  disable(): void {}
}

class FakeResponse extends EventEmitter {
  writableFinished = false
}

function monitorFixture(samples: () => BrowserCaptureSample[] = () => []) {
  const logged: Array<{ kind: StabilityLogKind; fields: Record<string, unknown> }> = []
  const loopDelay = new FakeHistogram()
  let now = 0
  const metrics = new TerminalMetrics()
  const monitor = new StabilityMonitor({
    sampleTerminals: () => metrics.drain(),
    sink: (kind, fields) => logged.push({ kind, fields }),
    sampleBrowsers: samples,
    loopDelay,
    now: () => now,
  })
  return {
    monitor,
    metrics,
    logged,
    loopDelay,
    advance: (ms: number) => {
      now += ms
    },
  }
}

test('terminal lag attribution uses just this window; active minute uses sums and maxima, not idle viewers', () => {
  const { monitor, metrics, advance, loopDelay, logged } = monitorFixture()
  const viewer = new FakeResponse()
  monitor.trackStream('terminal', viewer)
  metrics.window.ptyBytes = 300
  metrics.mirrorQueued(250)
  metrics.window.socketPeakBytes = 30
  advance(10_000)
  monitor.sample()
  viewer.emit('close')
  metrics.window.ptyBytes = 100
  metrics.window.mirrorPendingBytes = 0
  loopDelay.max = 210e6
  for (let i = 0; i < 11; i++) {
    advance(10_000)
    monitor.sample()
  }
  assert.equal(monitor.snapshotState().recent[0].terminal.mirrorPendingBytes, 250)
  assert.equal(logged.find(x => x.kind === 'event-loop-lag')?.fields.terminalBytes, 100)
  const activity = logged.filter(x => x.kind === 'terminal-activity')
  assert.equal(activity.length, 1)
  assert.equal(activity[0].fields.durationMs, 60_000)
  assert.equal(activity[0].fields.ptyBytes, 400)
  assert.equal(activity[0].fields.maxViewers, 1)
  assert.equal(activity[0].fields.socketPeakBytes, 30)
  assert.equal(activity[0].fields.mirrorPeakBytes, 250)
  assert.equal(activity[0].fields.mirrorPendingBytes, 0)
})

test('records how long an events stream lived and who closed it', () => {
  const { monitor, logged, advance } = monitorFixture()
  const response = new FakeResponse()
  monitor.trackStream('events', response)
  advance(4_200)
  response.emit('close')
  const closes = logged.filter(({ kind }) => kind === 'sse-close')
  assert.deepEqual(closes[0]?.fields, {
    lifetimeMs: 4_200,
    reason: 'transport-closed',
    open: { 'events': 0, 'browser-socket': 0, 'terminal': 0 },
  })

  const terminal = new FakeResponse()
  monitor.trackStream('terminal', terminal)
  terminal.emit('close')
  assert.equal(logged.filter(({ kind }) => kind === 'sse-close').length, 1)
})

test('logs event-loop lag only for windows at or above the threshold', () => {
  const { monitor, logged, loopDelay } = monitorFixture()
  loopDelay.max = 50e6
  monitor.sample()
  loopDelay.max = 450e6
  loopDelay.p99 = 300e6
  monitor.sample()
  const lags = logged.filter(({ kind }) => kind === 'event-loop-lag')
  assert.equal(lags.length, 1)
  assert.equal(lags[0]?.fields.maxMs, 450)
  assert.equal(lags[0]?.fields.p99Ms, 300)
  assert.equal(monitor.snapshotState().recent.length, 2)
})

test('turns browser counters into per-window capture, state changes, and minute summaries', () => {
  const session = {}
  let sample: BrowserCaptureSample = {
    session,
    state: 'starting',
    viewerCount: 0,
    capturedFrames: 0,
    capturedBytes: 0,
  }
  const { monitor, logged } = monitorFixture(() => [sample])
  monitor.sample()
  sample = { ...sample, state: 'live', viewerCount: 1, capturedFrames: 120, capturedBytes: 2_400 }
  monitor.sample()
  assert.deepEqual(monitor.snapshotState().recent.at(-1)?.browser, {
    live: 1,
    viewers: 1,
    frames: 120,
    bytes: 2_400,
  })
  assert.deepEqual(logged.find(({ kind }) => kind === 'browser-state')?.fields, {
    from: 'starting',
    to: 'live',
  })

  // A restarted capture resets its counters; the smaller value starts a new count.
  sample = { ...sample, capturedFrames: 30, capturedBytes: 600 }
  for (let window = 0; window < 4; window++) monitor.sample()
  const activity = logged.filter(({ kind }) => kind === 'browser-activity')
  assert.equal(activity.length, 1)
  assert.equal(activity[0]?.fields.frames, 150)
  assert.equal(activity[0]?.fields.maxViewers, 1)
})
