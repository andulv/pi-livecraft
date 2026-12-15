import assert from 'node:assert/strict'
import test from 'node:test'
import { validClientFields } from '../shared/client-log.ts'
import {
  BrowserFrameMetrics,
  maxima,
  sampleTerminalWrites,
  TerminalWriteMetrics,
  workload,
} from '../src/features/diagnostics/workload.ts'
import { ClientPerformanceRecorder } from '../src/features/diagnostics/client-performance.ts'

test('browser frame receipt, successful decoding and failed decoding are distinct valid fields', () => {
  const metrics = new BrowserFrameMetrics()
  metrics.receive(10)
  metrics.complete(true)
  metrics.receive(15)
  metrics.complete(false)
  assert.equal(workload.browserFrames, 2)
  assert.equal(workload.browserBytes, 25)
  assert.equal(workload.browserDecodedFrames, 1)
  assert.equal(workload.browserDecodeFailures, 1)
  assert.ok(validClientFields({ ...workload, ...maxima }))
})

test('terminal writes span reports and disposed viewers cannot clear another queue', () => {
  const first = new TerminalWriteMetrics()
  const second = new TerminalWriteMetrics()
  const late = first.submit(100)
  const parsed = second.submit(25)
  assert.deepEqual(sampleTerminalWrites(), { terminalPendingBytes: 125, terminalPeakBytes: 125 })
  first.dispose()
  late()
  assert.deepEqual(sampleTerminalWrites(), { terminalPendingBytes: 25, terminalPeakBytes: 125 })
  parsed()
  second.dispose()
  const sample = sampleTerminalWrites()
  assert.deepEqual(sample, { terminalPendingBytes: 0, terminalPeakBytes: 25 })
  assert.equal(workload.terminalBytes, 125)
  assert.equal(workload.terminalParsedBytes, 25)
  assert.equal(workload.terminalWrites, 2)
  assert.ok(validClientFields({ ...workload, ...sample }))
  assert.ok(new ClientPerformanceRecorder().drain(true, workload.terminalWrites > 0))
})

test('summarizes jank per window with its scale, tagging streaming blocking', () => {
  let now = 0
  const recorder = new ClientPerformanceRecorder(() => now)

  recorder.recordLongTask(120, true)
  recorder.recordLongTask(60, false)
  recorder.recordLongTask(210, true)
  recorder.recordInteraction(1200, 10)
  recorder.recordInteraction(240, 20)
  recorder.recordEvents(40)
  recorder.recordScope(286, 61)

  assert.equal(recorder.drain(), undefined) // window not elapsed yet
  now = 60_000
  const summary = recorder.drain()!
  assert.deepEqual(summary, {
    windowMs: 60000,
    composerKeys: 0,
    timedKeys: 0,
    keysUnder50: 0,
    keysUnder200: 0,
    keysUnder1000: 0,
    keysOver1000: 0,
    worstKeyMs: 0,
    queueMs: 0,
    handlerMs: 0,
    paintMs: 0,
    maxTimerLagMs: 0,
    longTasks: 3,
    blockedMs: 390,
    maxTaskMs: 210,
    slowInteractions: 2,
    worstInteractionMs: 1200,
    streamingBlockedMs: 330,
    events: 40,
    messages: 286,
    tools: 61,
    hiddenMs: 0,
    hiddenInteractions: 0,
    dom: 0,
  })
})

test('records healthy key windows, event timing bins and phases for the worst composer key', () => {
  const recorder = new ClientPerformanceRecorder(() => 0)
  recorder.recordKey()
  assert.equal(recorder.drain(true)?.composerKeys, 1)
  for (const duration of [24, 88, 208, 12000]) {
    recorder.recordKey()
    recorder.recordKeyTiming({ duration, startTime: 100, processingStart: 110, processingEnd: 120 })
  }
  const summary = recorder.drain(true)!
  assert.equal(summary.timedKeys, 4)
  assert.deepEqual([
    summary.keysUnder50,
    summary.keysUnder200,
    summary.keysUnder1000,
    summary.keysOver1000,
  ], [1, 1, 1, 1])
  assert.deepEqual([summary.queueMs, summary.handlerMs, summary.paintMs], [10, 10, 11980])
  assert.equal(recorder.drain(true), undefined)
})

test('hidden spans cannot inflate typing times or timer drift across a drain', () => {
  let now = 100
  const recorder = new ClientPerformanceRecorder(() => now)
  recorder.setHidden(true)
  recorder.recordTimerLag(12000)
  assert.equal(recorder.drain(true), undefined)
  now = 2000
  recorder.setHidden(false)
  recorder.recordKeyTiming({
    duration: 2100,
    startTime: 90,
    processingStart: 91,
    processingEnd: 93,
  })
  assert.equal(recorder.drain(true), undefined)
  recorder.recordTimerLag(721)
  assert.equal(recorder.drain(true)?.maxTimerLagMs, 721)
  recorder.recordEvents(5)
  assert.equal(recorder.drain(true)?.events, 5)
})

test('stays silent on an idle window and resets between windows', () => {
  let now = 0
  const recorder = new ClientPerformanceRecorder(() => now)
  now = 60_000
  assert.equal(recorder.drain(), undefined) // elapsed but no jank

  recorder.recordLongTask(80, false)
  recorder.recordEvents(12)
  now = 120_000
  const summary = recorder.drain()!
  assert.equal(summary.longTasks, 1)
  assert.equal(summary.events, 12)
  now = 180_000
  assert.equal(recorder.drain(), undefined) // counters reset, next window clean
})

test('force flushes a partial window that had jank, but not an empty one', () => {
  let now = 0
  const recorder = new ClientPerformanceRecorder(() => now)
  assert.equal(recorder.drain(true), undefined) // nothing to flush
  recorder.recordInteraction(300, 1_000)
  now = 5_000
  const summary = recorder.drain(true)!
  assert.equal(summary.slowInteractions, 1)
  assert.equal(summary.worstInteractionMs, 300)
})

test('counts interactions deferred by a hidden tab apart from app jank', () => {
  let now = 0
  const recorder = new ClientPerformanceRecorder(() => now)

  now = 1_000
  recorder.setHidden(true)
  now = 4_000
  recorder.setHidden(false)
  // Delivered after the tab became visible, but the interaction began while it was hidden,
  // so its 5 s input-to-paint latency is the browser's throttle rather than app jank.
  recorder.recordInteraction(5_000, 1_500)
  recorder.recordInteraction(300, 4_500)

  now = 60_000
  const summary = recorder.drain()!
  assert.equal(summary.hiddenInteractions, 1)
  assert.equal(summary.slowInteractions, 1)
  assert.equal(summary.worstInteractionMs, 300)
  assert.equal(summary.hiddenMs, 3_000)
})

test('a window whose only interactions were hidden stays silent', () => {
  let now = 0
  const recorder = new ClientPerformanceRecorder(() => now)
  recorder.setHidden(true)
  recorder.recordInteraction(9_000, 500)
  now = 60_000
  assert.equal(recorder.drain(), undefined)
})

test('a tab still hidden keeps classifying across the window boundary', () => {
  let now = 0
  const recorder = new ClientPerformanceRecorder(() => now)
  recorder.setHidden(true)
  recorder.recordLongTask(60, false)
  now = 60_000
  const first = recorder.drain()!
  assert.equal(first.hiddenMs, 60_000)

  recorder.recordInteraction(8_000, 61_000) // started while still hidden
  recorder.recordLongTask(70, false)
  now = 120_000
  const second = recorder.drain()!
  assert.equal(second.hiddenMs, 60_000)
  assert.equal(second.hiddenInteractions, 1)
  assert.equal(second.slowInteractions, 0)
})

test('reports the last recorded scale and accumulates events within one window', () => {
  let now = 0
  const recorder = new ClientPerformanceRecorder(() => now)
  recorder.recordEvents(10)
  recorder.recordEvents(5)
  recorder.recordScope(120, 4)
  recorder.recordScope(480, 33) // a later selection or a grown conversation wins
  recorder.recordLongTask(90, true)
  now = 60_000
  const summary = recorder.drain()!
  assert.equal(summary.events, 15)
  assert.equal(summary.messages, 480)
  assert.equal(summary.tools, 33)
})

test('reports the last recorded element count of the window and resets it', () => {
  let now = 0
  const recorder = new ClientPerformanceRecorder(() => now)
  recorder.recordDom(12_000)
  recorder.recordDom(48_109)
  recorder.recordLongTask(90, false)
  now = 60_000
  assert.equal(recorder.drain()!.dom, 48_109)
  recorder.recordLongTask(90, false)
  now = 120_000
  assert.equal(recorder.drain()!.dom, 0)
})
