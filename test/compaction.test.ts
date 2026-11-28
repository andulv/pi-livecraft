import assert from 'node:assert/strict'
import test from 'node:test'
import type { PiSettingsSnapshot } from '../shared/pi-settings.ts'
import {
  applyCompactionEvent,
  compactionContinuesRun,
  compactionMessageMatchesOperation,
  compactionRecord,
  compactionSettings,
  finishManualCompaction,
  formatCompactionDuration,
  formatCompactionTokens,
  manualCompactionOperation,
  operationFromRun,
  reconcileCompactionState,
} from '../src/features/conversation/compaction.ts'

test('tracks compaction reason, retries, elapsed result, and recovery continuation', () => {
  let operation = applyCompactionEvent(null, {
    type: 'compaction_start',
    reason: 'threshold',
  }, 1_000)
  assert.equal(operation?.status, 'compacting')
  assert.equal(operation?.reason, 'threshold')
  assert.equal(operation?.startedAt, 1_000)

  operation = applyCompactionEvent(operation, {
    type: 'summarization_retry_scheduled',
    reason: 'threshold',
    attempt: 1,
    maxAttempts: 3,
    delayMs: 2_000,
    errorMessage: 'provider terminated',
  }, 2_000)
  assert.equal(operation?.status, 'retrying')
  assert.deepEqual(operation?.retry, {
    attempt: 1,
    maxAttempts: 3,
    delayMs: 2_000,
    errorMessage: 'provider terminated',
    scheduledAt: 2_000,
    stage: 'scheduled',
  })

  operation = applyCompactionEvent(operation, {
    type: 'compaction_end',
    reason: 'threshold',
    willRetry: true,
    result: {
      summary: 'Summary',
      firstKeptEntryId: 'entry-8',
      tokensBefore: 150_000,
      estimatedTokensAfter: 32_000,
      usage: { input: 60_000, output: 2_000, totalTokens: 62_000 },
      details: { readFiles: ['README.md'] },
    },
  }, 12_000)
  assert.equal(operation?.status, 'succeeded')
  assert.equal(operation?.endedAt, 12_000)
  assert.equal(operation?.willRetry, true)
  assert.equal(operation?.result?.estimatedTokensAfter, 32_000)
})

test('detects compaction events that continue the session run', () => {
  assert.equal(
    compactionContinuesRun({
      type: 'compaction_end',
      reason: 'threshold',
      result: { summary: 'Checkpoint' },
      willRetry: false,
    }),
    true,
  )
  assert.equal(
    compactionContinuesRun({
      type: 'compaction_end',
      reason: 'overflow',
      result: { summary: 'Checkpoint' },
      willRetry: true,
    }),
    true,
  )
  assert.equal(
    compactionContinuesRun({
      type: 'compaction_end',
      reason: 'overflow',
      result: { summary: 'Checkpoint' },
      willRetry: false,
    }),
    false,
  )
  assert.equal(
    compactionContinuesRun({
      type: 'compaction_end',
      reason: 'manual',
      result: { summary: 'Checkpoint' },
      willRetry: false,
    }),
    false,
  )
  assert.equal(
    compactionContinuesRun({
      type: 'compaction_end',
      reason: 'threshold',
      errorMessage: 'Failed',
    }),
    false,
  )
  assert.equal(
    compactionContinuesRun({
      type: 'compaction_end',
      reason: 'threshold',
      aborted: true,
    }),
    false,
  )
})

test('preserves cancelled and failed compaction outcomes', () => {
  const aborted = applyCompactionEvent(
    manualCompactionOperation(undefined, 1_000),
    { type: 'compaction_end', reason: 'manual', aborted: true },
    3_000,
  )
  assert.equal(aborted?.status, 'aborted')
  assert.equal(aborted?.errorMessage, 'Compaction was cancelled.')

  const failed = applyCompactionEvent(null, {
    type: 'compaction_end',
    reason: 'overflow',
    aborted: false,
    errorMessage: 'Summary request failed',
  }, 4_000)
  assert.equal(failed?.status, 'failed')
  assert.equal(failed?.errorMessage, 'Summary request failed')
})

test('finishes a manual command from its RPC response when an event was missed', () => {
  const started = manualCompactionOperation('Focus on file changes', 100)
  const finished = finishManualCompaction(
    started,
    {
      success: true,
      data: { summary: 'Saved work', tokensBefore: 20_000, estimatedTokensAfter: 5_000 },
    },
    'Focus on file changes',
    1_100,
  )
  assert.equal(finished.status, 'succeeded')
  assert.equal(finished.customInstructions, 'Focus on file changes')
  assert.equal(finished.result?.tokensBefore, 20_000)

  const failed = finishManualCompaction(
    started,
    { success: false, error: 'Denied' },
    undefined,
    900,
  )
  assert.equal(failed.status, 'failed')
  assert.equal(failed.errorMessage, 'Denied')

  const merged = finishManualCompaction(
    {
      ...started,
      status: 'succeeded',
      endedAt: 1_100,
      result: { summary: 'Richer event result', estimatedTokensAfter: 4_000 },
    },
    { success: true, data: { tokensBefore: 20_000 } },
    undefined,
    1_200,
  )
  assert.deepEqual(merged.result, {
    summary: 'Richer event result',
    estimatedTokensAfter: 4_000,
    tokensBefore: 20_000,
  })
})

test('reads durable compaction metadata and matches its current operation', () => {
  const message = {
    role: 'custom',
    customType: 'compaction',
    content: 'Summary',
    display: true,
    timestamp: 5_000,
    compaction: {
      firstKeptEntryId: 'entry-9',
      tokensBefore: 120_000,
      usage: { totalTokens: 2_500 },
      details: { modifiedFiles: ['src/App.tsx'] },
    },
  }
  const record = compactionRecord(message)
  assert.equal(record?.firstKeptEntryId, 'entry-9')
  assert.equal(record?.tokensBefore, 120_000)
  assert.deepEqual(record?.details?.modifiedFiles, ['src/App.tsx'])
  assert.equal(
    compactionMessageMatchesOperation(message, {
      status: 'succeeded',
      startedAt: 1_000,
      endedAt: 5_100,
      result: { summary: 'Summary' },
    }),
    true,
  )
  assert.equal(
    compactionMessageMatchesOperation(
      { ...message, timestamp: undefined, content: 'Persisted summary text differs' },
      {
        status: 'succeeded',
        startedAt: 1_000,
        result: { firstKeptEntryId: 'entry-9', summary: 'Live summary text' },
      },
    ),
    true,
  )
})

test('resolves global, project, and model-specific Pi compaction settings', () => {
  const snapshot: PiSettingsSnapshot = {
    fields: [
      {
        id: 'compaction.reserveTokens',
        label: 'Reserve',
        description: '',
        group: '',
        type: 'number',
        defaultValue: 16_384,
      },
      {
        id: 'compaction.keepRecentTokens',
        label: 'Keep',
        description: '',
        group: '',
        type: 'number',
        defaultValue: 20_000,
      },
    ],
    scopes: [
      {
        scope: 'global',
        path: '/global/settings.json',
        exists: true,
        raw: '',
        values: {
          compaction: {
            enabled: true,
            reserveTokens: 16_000,
            keepRecentTokens: 20_000,
            modelOverrides: { 'openai/model': { keepRecentTokens: 40_000 } },
          },
        },
      },
      {
        scope: 'project',
        path: '/project/.pi/settings.json',
        exists: true,
        raw: '',
        values: {
          compaction: {
            reserveTokens: 8_000,
            keepRecentTokens: 12_000,
            modelOverrides: { 'openai/model': { reserveTokens: 10_000 } },
          },
        },
      },
    ],
    projectAvailable: true,
  }
  assert.deepEqual(
    compactionSettings(snapshot, {
      provider: 'openai',
      id: 'model',
    }, false),
    {
      autoEnabled: false,
      keepRecentTokens: 40_000,
      modelId: 'openai/model',
      modelOverride: true,
      reserveTokens: 10_000,
    },
  )
})

test('reconciles missed compaction state without inventing an elapsed start', () => {
  const active = reconcileCompactionState(null, true, 1_000)
  assert.deepEqual(active, { reason: undefined, status: 'compacting' })
  assert.deepEqual(reconcileCompactionState(active, false, 2_000), {
    reason: undefined,
    status: 'unknown',
    endedAt: 2_000,
  })
  assert.equal(formatCompactionDuration(65_000), '01:05')
  assert.equal(formatCompactionDuration(3_665_000), '1:01:05')
  assert.equal(formatCompactionTokens(148_900), '148.9k')
})

test('rebuilds historical lifecycle and failed attempts from compaction telemetry', () => {
  const run = {
    v: 1,
    runId: '11111111-1111-4111-8111-111111111111',
    outcome: 'failed',
    errorMessage: 'Compaction failed: timeout',
    reason: 'manual',
    willRetry: false,
    fromExtension: false,
    startedAt: 10_000,
    endedAt: 14_100,
    durationMs: 4_000,
    customInstructions: 'keep decisions',
  }
  const failed = compactionRecord({
    entryId: 'run-entry',
    role: 'custom',
    customType: 'compaction-failed',
    content: '',
    display: true,
    compaction: { run },
  })
  assert.equal(failed?.run?.outcome, 'failed')
  // The run entry is not a compaction entry, so it is not offered as one.
  assert.equal(failed?.entryId, undefined)
  assert.equal(
    compactionRecord({ role: 'custom', customType: 'compaction-failed', content: '' }),
    null,
  )
  assert.deepEqual(operationFromRun(failed!.run!), {
    customInstructions: 'keep decisions',
    endedAt: 14_000,
    errorMessage: 'Compaction failed: timeout',
    reason: 'manual',
    startedAt: 10_000,
    status: 'failed',
  })
})

test('never gives a running manual compaction the card of an attempt it aborted', () => {
  const aborted = {
    entryId: 'run-entry',
    role: 'custom',
    customType: 'compaction-failed',
    content: '',
    display: true,
    timestamp: 20_500,
    compaction: {
      run: {
        v: 1,
        runId: '11111111-1111-4111-8111-111111111111',
        outcome: 'aborted',
        reason: 'threshold',
        willRetry: false,
        fromExtension: false,
        startedAt: 10_000,
        endedAt: 20_500,
        durationMs: 10_500,
      },
    },
  }
  const manual = { ...manualCompactionOperation(undefined, 20_000), status: 'compacting' as const }
  assert.equal(compactionMessageMatchesOperation(aborted, manual), false)
  // The same record still matches the finished operation it belongs to.
  assert.equal(
    compactionMessageMatchesOperation(aborted, {
      reason: 'threshold',
      startedAt: 10_000,
      endedAt: 20_500,
      status: 'aborted',
    }),
    true,
  )
})
