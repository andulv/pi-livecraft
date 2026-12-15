import assert from 'node:assert/strict'
import test from 'node:test'
import { memoryPressure, PerformanceRecorder } from '../server/features/diagnostics/performance.ts'

function fixture() {
  let now = 0
  const recorder = new PerformanceRecorder(() => now)
  return {
    recorder,
    advance: (ms: number) => {
      now += ms
    },
  }
}

test('pressure uses available rather than free memory and distinguishes absent swap counters', () => {
  assert.deepEqual(
    memoryPressure('MemFree: 4 kB\nMemAvailable:  1024 kB\nSwapTotal: 100 kB\nSwapFree: 80 kB\n'),
    {
      availableBytes: 1048576,
      swapUsedBytes: 20480,
    },
  )
  assert.deepEqual(memoryPressure('SwapTotal: 0 kB\nSwapFree: 0 kB'), { swapUsedBytes: 0 })
  assert.deepEqual(memoryPressure('MemFree: 88 kB'), {})
})

test('performance summaries retain fast work, latency buckets, failures, and attribution', () => {
  const { recorder, advance } = fixture()
  for (const durationMs of [0.25, 0.25, 100, 999, 1000, 9999, 10000]) {
    recorder.operation({
      kind: 'git',
      inFlight: durationMs === 100 ? 6 : 1,
      detail: 'status',
      route: 'git',
      cause: 'git:tool-end',
      durationMs,
      ok: true,
    })
  }
  recorder.request('git', 'git:tool-end', 40, false)
  recorder.count('session-files-statted', 7)
  assert.equal(recorder.sample({ loopMaxMs: 300 }), undefined)
  advance(65_000)
  const summary = recorder.sample({ loopMaxMs: 20 })!
  assert.equal(summary.windowMs, 65_000)
  assert.ok((summary.cpuMs ?? -1) >= 0)
  assert.deepEqual(summary.peakInFlight, { git: 6 })
  assert.equal(summary.loopMaxMs, 300)
  assert.deepEqual(summary.operations['git:status ← git ← git:tool-end'], {
    count: 7,
    failures: 0,
    totalMs: 22098.5,
    maxMs: 10000,
    buckets: [2, 2, 2, 1],
  })
  assert.equal(summary.requests['git ← git:tool-end']?.failures, 1)
  assert.equal(summary.work['session-files-statted'], 7)
  advance(60_000)
  assert.equal(recorder.sample({ loopMaxMs: 20 }), undefined)
  // Draining cannot mutate the already-returned summary.
  assert.equal(summary.work['session-files-statted'], 7)
})

test('viewer work early in a quiet minute keeps its host CPU sample, not the next one', () => {
  const { recorder, advance } = fixture()
  advance(10_000)
  assert.equal(recorder.sample({ loopMaxMs: 12 }, true), undefined)
  advance(50_000)
  assert.ok(recorder.sample({ loopMaxMs: 10 })?.cpuMs !== undefined)
  advance(60_000)
  assert.equal(recorder.sample({ loopMaxMs: 10 }), undefined)
})

test('summary key overflow preserves counts and resets each interval', () => {
  const { recorder, advance } = fixture()
  for (let index = 0; index < 300; index++) recorder.request('git', `test:${index}`, 1, true)
  advance(60_000)
  const summary = recorder.sample({ loopMaxMs: 0 })!
  assert.equal(Object.keys(summary.requests).length, 51)
  assert.equal(summary.requests.other?.count, 250)
  assert.equal(Object.values(summary.requests).reduce((sum, row) => sum + row.count, 0), 300)
  recorder.request('git', 'test:new-window', 0.1, true)
  advance(60_000)
  assert.deepEqual(Object.keys(recorder.sample({ loopMaxMs: 0 })!.requests), [
    'git ← test:new-window',
  ])
})
