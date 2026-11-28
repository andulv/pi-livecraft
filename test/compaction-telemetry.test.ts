import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import {
  compactionInputDirectory,
  parseCompactionInputCapture,
  parseCompactionRun,
} from '../shared/compaction-run.ts'
import { readCompactionInput } from '../server/compaction-inputs.ts'

type Handler = (event: Record<string, unknown>, ctx: Record<string, unknown>) => unknown

// Pi supplies its SDK at runtime; it is not a Livecraft dependency, so the serializer is injected.
const { createCompactionTelemetry } = await import(
  new URL('../pi-extensions/compaction-telemetry.ts', import.meta.url).href
) as {
  createCompactionTelemetry: (options: {
    loadSerializer: () => Promise<((messages: unknown[]) => string) | undefined>
    captureInput: () => Promise<boolean>
    now: () => number
    monotonicNow: () => number
  }) => (pi: {
    on(event: string, handler: Handler): void
    appendEntry(customType: string, data: unknown): void
    getThinkingLevel(): string
  }) => void
}

function harness(capture: boolean, sessionFile?: string) {
  const handlers = new Map<string, Handler>()
  const entries: { customType: string; data: unknown }[] = []
  let clock = 1_000
  createCompactionTelemetry({
    // Mirrors the shape of Pi's serializer, including its truncation marker.
    loadSerializer: async () => (messages) =>
      messages
        .map((message) => {
          const { role, content } = message as { role: string; content: unknown }
          return role === 'toolResult'
            ? '[Tool result]: abc\n\n[... 4000 more characters truncated]'
            : `[${role}]: ${typeof content === 'string' ? content : '…'}`
        })
        .join('\n\n'),
    captureInput: async () => capture,
    now: () => clock,
    monotonicNow: () => clock,
  })({
    on: (event, handler) => handlers.set(event, handler),
    appendEntry: (customType, data) => entries.push({ customType, data }),
    getThinkingLevel: () => 'medium',
  })
  const ctx = {
    model: {
      provider: 'openai',
      id: 'gpt-5',
      contextWindow: 200_000,
      maxTokens: 32_000,
      reasoning: true,
    },
    sessionManager: { getSessionFile: () => sessionFile },
  }
  return {
    entries,
    advance: (ms: number) => {
      clock += ms
    },
    emit: (event: string, payload: Record<string, unknown>) => handlers.get(event)!(payload, ctx),
  }
}

const branchEntries = [
  { type: 'message', id: 'u1', message: { role: 'user' } },
  { type: 'compaction', id: 'c0', firstKeptEntryId: 'u1' },
  { type: 'message', id: 'a1', message: { role: 'assistant' } },
  { type: 'message', id: 't1', message: { role: 'toolResult' } },
  { type: 'message', id: 'u2', message: { role: 'user' } },
]

const beforeCompact = {
  reason: 'threshold',
  willRetry: false,
  customInstructions: '  keep the API decisions  ',
  branchEntries,
  preparation: {
    firstKeptEntryId: 'u2',
    messagesToSummarize: [
      { role: 'user', content: 'Plan the change' },
      {
        role: 'assistant',
        content: [
          { type: 'thinking', thinking: 'secret reasoning' },
          { type: 'text', text: 'Done' },
          { type: 'image', data: '', mimeType: 'image/png' },
        ],
      },
      { role: 'toolResult', content: [{ type: 'text', text: 'x'.repeat(6000) }] },
    ],
    turnPrefixMessages: [],
    isSplitTurn: false,
    tokensBefore: 190_000,
    previousSummary: 'Earlier summary',
    settings: { enabled: true, reserveTokens: 16_384, keepRecentTokens: 20_000 },
  },
}

test('records a successful compaction run with what Pi summarized and dropped', async () => {
  const pi = harness(false)
  assert.equal(await pi.emit('session_before_compact', beforeCompact), undefined)
  pi.advance(4_250)
  await pi.emit('session_compact', {
    compactionEntry: { id: 'c1' },
    fromExtension: false,
    reason: 'threshold',
    willRetry: false,
  })

  assert.equal(pi.entries.length, 1)
  assert.equal(pi.entries[0]!.customType, 'livecraft.compaction-run')
  const run = parseCompactionRun(pi.entries[0]!.data)
  assert.ok(run)
  assert.equal(run.compactionEntryId, 'c1')
  assert.equal(run.outcome, 'succeeded')
  assert.equal(run.durationMs, 4_250)
  assert.equal(run.customInstructions, 'keep the API decisions')
  assert.equal(run.thinkingLevel, 'medium')
  assert.deepEqual(run.model, {
    provider: 'openai',
    id: 'gpt-5',
    contextWindow: 200_000,
    maxTokens: 32_000,
    reasoning: true,
  })
  assert.deepEqual(run.settings, { reserveTokens: 16_384, keepRecentTokens: 20_000 })
  assert.equal(run.inputFile, undefined)
  const input = run.input!
  assert.equal(input.summarizedMessages, 3)
  assert.deepEqual(input.summarizedByRole, { user: 1, assistant: 1, toolResult: 1 })
  // From the previous kept boundary (u1) up to, not including, this one (u2).
  assert.deepEqual(input.summarizedEntryIds, { first: 'u1', last: 't1', count: 3 })
  assert.equal(input.previousSummaryChars, 'Earlier summary'.length)
  assert.equal(input.thinkingCharsOmitted, 'secret reasoning'.length)
  assert.equal(input.imagesOmitted, 1)
  assert.equal(input.toolResultsTruncated, 1)
  assert.equal(input.toolResultCharsTruncated, 4000)
  assert.match(input.serializedSha256 ?? '', /^[0-9a-f]{64}$/)
  // The record stays small enough to live in the session file.
  assert.ok(JSON.stringify(pi.entries[0]!.data).length < 1_500)
})

test('records failed and cancelled attempts without a compaction entry', async () => {
  const pi = harness(false)
  await pi.emit('session_before_compact', beforeCompact)
  await pi.emit('session_compact_failed', {
    reason: 'threshold',
    aborted: false,
    willRetry: false,
    fromExtension: false,
    errorMessage: 'Compaction failed: provider timeout',
  })
  await pi.emit('session_before_compact', { ...beforeCompact, reason: 'manual' })
  await pi.emit('session_compact_failed', {
    reason: 'manual',
    aborted: true,
    willRetry: false,
    fromExtension: false,
  })
  // A terminal event without an observed start is ignored rather than invented.
  await pi.emit('session_compact_failed', {
    reason: 'manual',
    aborted: true,
    willRetry: false,
    fromExtension: false,
  })

  const runs = pi.entries.map((entry) => parseCompactionRun(entry.data))
  assert.deepEqual(runs.map((run) => [run?.outcome, run?.errorMessage, run?.compactionEntryId]), [
    ['failed', 'Compaction failed: provider timeout', undefined],
    ['aborted', undefined, undefined],
  ])
})

test('captures the sent text beside the session file only when enabled', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'livecraft-compaction-'))
  try {
    const sessionFile = join(directory, 'session.jsonl')
    const pi = harness(true, sessionFile)
    await pi.emit('session_before_compact', beforeCompact)
    await pi.emit('session_compact', {
      compactionEntry: { id: 'c1' },
      fromExtension: false,
      reason: 'threshold',
      willRetry: false,
    })
    const run = parseCompactionRun(pi.entries[0]!.data)!
    assert.equal(run.inputFile, `${run.runId}.json`)
    const stored = parseCompactionInputCapture(
      JSON.parse(
        await readFile(join(compactionInputDirectory(sessionFile), run.inputFile), 'utf8'),
      ),
    )
    assert.equal(stored?.previousSummary, 'Earlier summary')
    assert.equal(stored?.customInstructions, 'keep the API decisions')
    assert.match(stored?.conversation ?? '', /^\[user\]: Plan the change/)

    const read = await readCompactionInput(sessionFile, run.runId)
    assert.equal(read.status, 'ok')
    assert.deepEqual(await readCompactionInput(sessionFile, '../session'), {
      status: 'invalid-run',
    })
    assert.deepEqual(
      await readCompactionInput(sessionFile, '00000000-0000-4000-8000-000000000000'),
      { status: 'missing' },
    )
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})
