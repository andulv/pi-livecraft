import assert from 'node:assert/strict'
import test from 'node:test'
import {
  ClientPerformanceRecorder,
  formatClientPerformance,
} from '../src/features/diagnostics/client-performance.ts'

test('summarizes jank per window, tagging blocking that coincided with streaming', () => {
  let now = 0
  const recorder = new ClientPerformanceRecorder(() => now)

  recorder.recordLongTask(120, true)
  recorder.recordLongTask(60, false)
  recorder.recordLongTask(210, true)
  recorder.recordInteraction(1200)
  recorder.recordInteraction(240)

  assert.equal(recorder.drain(), undefined) // window not elapsed yet
  now = 60_000
  const summary = recorder.drain()!
  assert.deepEqual(summary, {
    longTasks: 3,
    blockedMs: 390,
    maxTaskMs: 210,
    slowInteractions: 2,
    worstInteractionMs: 1200,
    streamingBlockedMs: 330,
  })
  assert.equal(
    formatClientPerformance(summary),
    'longTasks=3; blockedMs=390; maxTaskMs=210; slowInteractions=2; '
      + 'worstInteractionMs=1200; streamingBlockedMs=330',
  )
})

test('stays silent on an idle window and resets between windows', () => {
  let now = 0
  const recorder = new ClientPerformanceRecorder(() => now)
  now = 60_000
  assert.equal(recorder.drain(), undefined) // elapsed but no jank

  recorder.recordLongTask(80, false)
  now = 120_000
  assert.equal(recorder.drain()?.longTasks, 1)
  now = 180_000
  assert.equal(recorder.drain(), undefined) // counters reset, next window clean
})

test('force flushes a partial window that had jank, but not an empty one', () => {
  let now = 0
  const recorder = new ClientPerformanceRecorder(() => now)
  assert.equal(recorder.drain(true), undefined) // nothing to flush
  recorder.recordInteraction(300)
  now = 5_000
  const summary = recorder.drain(true)!
  assert.equal(summary.slowInteractions, 1)
  assert.equal(summary.worstInteractionMs, 300)
})
