import assert from 'node:assert/strict'
import test from 'node:test'
import { basaltSamplingProtocol } from '../shared/basalt-sampling.ts'
import {
  activeSessionMessages,
  extendSessionHistory,
  LiveSessionEvents,
  sessionHistoryFromEntries,
  sliceSnapshotDelta,
  snapshotCursor,
  visibleSessionMessages,
} from '../server/session-snapshot.ts'

test('retains only the events needed to restore active thinking and tools', () => {
  const live = new LiveSessionEvents()
  live.receive({ type: 'agent_start' }, 1)
  live.receive({ type: 'message_start', message: { role: 'assistant', content: [] } }, 2)
  live.receive({
    type: 'message_update',
    message: { role: 'assistant', content: [{ type: 'thinking', thinking: 'Inspecting' }] },
    assistantMessageEvent: { type: 'thinking_delta', delta: 'Inspecting' },
  }, 3)
  live.receive({
    type: 'message_update',
    message: {
      role: 'assistant',
      content: [{ type: 'thinking', thinking: 'Inspecting' }, {
        type: 'toolCall',
        id: 'call-1',
        name: 'read',
        arguments: {},
      }],
    },
    assistantMessageEvent: { type: 'toolcall_start', contentIndex: 1 },
  }, 4)
  live.receive(
    { type: 'tool_execution_start', toolCallId: 'call-1', toolName: 'read', args: {} },
    5,
  )
  live.receive({
    type: 'tool_execution_update',
    toolCallId: 'call-1',
    toolName: 'read',
    partialResult: { content: 'partial' },
  }, 6)

  assert.deepEqual(live.snapshot().map(({ sequence }) => sequence), [1, 2, 4, 5, 6])

  live.receive({ type: 'message_end' }, 7)
  assert.deepEqual(live.snapshot().map(({ sequence }) => sequence), [1, 5, 6])
  live.receive({ type: 'tool_execution_end', toolCallId: 'call-1' }, 8)
  assert.deepEqual(live.snapshot().map(({ sequence }) => sequence), [1])
  live.receive({ type: 'agent_settled' }, 9)
  assert.deepEqual(live.snapshot(), [])
})

test('retains the latest steering queue for snapshot replay', () => {
  const live = new LiveSessionEvents()
  live.receive({ type: 'queue_update', steering: ['First'] }, 1)
  live.receive({ type: 'queue_update', steering: ['First', 'Second'] }, 2)

  assert.deepEqual(live.snapshot(), [{
    data: { type: 'queue_update', steering: ['First', 'Second'] },
    sequence: 2,
  }])

  live.receive({ type: 'agent_settled' }, 3)
  assert.deepEqual(live.snapshot(), [])
})

test('keeps a running manual compaction when the aborted turn settles after it starts', () => {
  const live = new LiveSessionEvents()
  live.receive({ type: 'agent_start' }, 1)
  live.receive({ type: 'compaction_start', reason: 'manual' }, 2)
  live.receive({ type: 'agent_settled', aborted: true }, 3)

  assert.deepEqual(live.snapshot().map(({ data }) => data.type), ['compaction_start'])
  live.receive({ type: 'compaction_end', reason: 'manual', aborted: false }, 4)
  live.receive({ type: 'agent_settled' }, 5)
  assert.deepEqual(live.snapshot().map(({ data }) => data.type), [
    'compaction_start',
    'compaction_end',
  ])
})

test('retains compaction lifecycle events for selected-session snapshot replay', () => {
  const live = new LiveSessionEvents()
  live.receive({ type: 'compaction_start', reason: 'threshold' }, 1)
  live.receive({
    type: 'summarization_retry_scheduled',
    attempt: 1,
    delayMs: 1000,
  }, 2)
  live.receive({
    type: 'compaction_end',
    reason: 'threshold',
    aborted: false,
    result: { summary: 'Summary' },
  }, 3)

  assert.deepEqual(live.snapshot().map(({ data }) => data.type), [
    'compaction_start',
    'summarization_retry_scheduled',
    'compaction_end',
  ])
  assert.equal(live.snapshot().every(({ observedAt }) => typeof observedAt === 'number'), true)
  live.receive({ type: 'agent_settled' }, 4)
  assert.deepEqual(live.snapshot().map(({ data }) => data.type), [
    'compaction_start',
    'summarization_retry_scheduled',
    'compaction_end',
  ])
})

test('stores an assembled assistant message for delta-only replay', () => {
  const live = new LiveSessionEvents()
  live.receive({ type: 'message_start', message: { role: 'assistant', content: [] } }, 1)
  live.receive({
    type: 'message_update',
    assistantMessageEvent: { type: 'text_start', contentIndex: 0 },
  }, 2)
  live.receive({
    type: 'message_update',
    assistantMessageEvent: { type: 'text_delta', contentIndex: 0, delta: 'Hello ' },
  }, 3)
  live.receive({
    type: 'message_update',
    assistantMessageEvent: { type: 'text_delta', contentIndex: 0, delta: 'world' },
  }, 4)

  assert.deepEqual(live.snapshot().at(-1)?.data.message, {
    role: 'assistant',
    content: [{ type: 'text', text: 'Hello world' }],
  })
})

test('keeps the active conversation before and after compaction', () => {
  const messages = activeSessionMessages([
    {
      type: 'message',
      id: 'user-1',
      parentId: null,
      message: { role: 'user', content: 'Original request' },
    },
    {
      type: 'message',
      id: 'assistant-1',
      parentId: 'user-1',
      message: { role: 'assistant', content: 'Original response' },
    },
    {
      type: 'message',
      id: 'abandoned',
      parentId: 'user-1',
      message: { role: 'assistant', content: 'Abandoned branch' },
    },
    { type: 'compaction', id: 'compact-1', parentId: 'assistant-1', summary: 'Summary' },
    {
      type: 'message',
      id: 'user-2',
      parentId: 'compact-1',
      message: { role: 'user', content: 'Continue' },
    },
  ], 'user-2')

  assert.deepEqual(messages, [
    { entryId: 'user-1', role: 'user', content: 'Original request' },
    { entryId: 'assistant-1', role: 'assistant', content: 'Original response' },
    {
      entryId: 'compact-1',
      role: 'custom',
      customType: 'compaction',
      content: 'Summary',
      display: true,
      compaction: { parentId: 'assistant-1' },
    },
    { entryId: 'user-2', role: 'user', content: 'Continue' },
  ])
})

test('preserves durable compaction result metadata', () => {
  const messages = activeSessionMessages([
    {
      type: 'compaction',
      id: 'compact-1',
      parentId: null,
      timestamp: '2026-11-28T10:00:00.000Z',
      summary: 'Summary',
      firstKeptEntryId: 'entry-8',
      tokensBefore: 150000,
      usage: { totalTokens: 3200 },
      details: { readFiles: ['README.md'], modifiedFiles: ['src/App.tsx'] },
      fromHook: true,
    },
  ], 'compact-1')

  assert.deepEqual(messages, [{
    entryId: 'compact-1',
    role: 'custom',
    customType: 'compaction',
    content: 'Summary',
    display: true,
    timestamp: Date.parse('2026-11-28T10:00:00.000Z'),
    compaction: {
      firstKeptEntryId: 'entry-8',
      tokensBefore: 150000,
      usage: { totalTokens: 3200 },
      details: { readFiles: ['README.md'], modifiedFiles: ['src/App.tsx'] },
      fromHook: true,
    },
  }])
})

function compactionRun(overrides: Record<string, unknown>) {
  return {
    v: 1,
    runId: '11111111-1111-4111-8111-111111111111',
    outcome: 'succeeded',
    reason: 'threshold',
    willRetry: false,
    fromExtension: false,
    startedAt: 1_000,
    endedAt: 5_000,
    durationMs: 4_000,
    ...overrides,
  }
}

test('attaches compaction telemetry and surfaces failed attempts as their own cards', () => {
  const entries = [
    { type: 'message', id: 'user-1', parentId: null, message: { role: 'user', content: 'Hi' } },
    {
      type: 'custom',
      id: 'run-failed',
      parentId: 'user-1',
      customType: 'livecraft.compaction-run',
      data: compactionRun({ outcome: 'failed', errorMessage: 'Compaction failed: timeout' }),
    },
    {
      type: 'compaction',
      id: 'compact-1',
      parentId: 'run-failed',
      summary: 'Summary',
      firstKeptEntryId: 'user-1',
      tokensBefore: 1000,
      systemMessage: { role: 'system', content: 'You are Pi', timestamp: 1 },
    },
    {
      type: 'custom',
      id: 'run-1',
      parentId: 'compact-1',
      customType: 'livecraft.compaction-run',
      data: compactionRun({ compactionEntryId: 'compact-1' }),
    },
  ]
  const messages = activeSessionMessages(entries, 'run-1')

  assert.deepEqual(messages.map((message) => [message.entryId, message.customType]), [
    ['user-1', undefined],
    ['run-failed', 'compaction-failed'],
    ['compact-1', 'compaction'],
  ])
  const failed = messages[1]!.compaction as { run: { outcome: string } }
  assert.equal(failed.run.outcome, 'failed')
  const compaction = messages[2]!.compaction as Record<string, unknown>
  assert.equal(compaction.parentId, 'run-failed')
  assert.deepEqual(compaction.systemMessage, {
    role: 'system',
    content: 'You are Pi',
    timestamp: 1,
  })
  assert.equal((compaction.run as { durationMs: number }).durationMs, 4_000)

  // An incremental read that sees only the run entry still attaches it to the earlier card.
  const history = sessionHistoryFromEntries(entries.slice(0, 3), 'compact-1')
  const extended = extendSessionHistory(history, entries.slice(3), 'run-1')
  const attached = extended?.messages.find((message) => message.entryId === 'compact-1')
  const attachedRun = (attached?.compaction as { run?: { runId: string } } | undefined)?.run
  assert.equal(attachedRun?.runId, '11111111-1111-4111-8111-111111111111')
})

test('stamps assistant messages with the thinking level recorded before them', () => {
  const messages = activeSessionMessages(
    [
      {
        type: 'message',
        id: 'user-1',
        parentId: null,
        message: { role: 'user', content: 'First' },
      },
      {
        type: 'message',
        id: 'assistant-1',
        parentId: 'user-1',
        message: { role: 'assistant', content: 'Before any switch', model: 'm' },
      },
      {
        type: 'thinking_level_change',
        id: 'level-1',
        parentId: 'assistant-1',
        thinkingLevel: 'high',
      },
      {
        type: 'message',
        id: 'assistant-2',
        parentId: 'level-1',
        message: { role: 'assistant', content: 'After the switch', model: 'm' },
      },
      {
        type: 'message',
        id: 'assistant-3',
        parentId: 'assistant-2',
        message: {
          role: 'assistant',
          content: 'Native level wins',
          model: 'm',
          thinkingLevel: 'max',
        },
      },
    ],
    'assistant-3',
  )

  assert.deepEqual(messages.map((message) => message.thinkingLevel), [
    undefined, // the user message
    undefined, // generated before any thinking_level_change entry
    'high',
    'max', // a native level on the message itself wins over the stamp
  ])
})

test('marks forkable user messages by entry ID instead of duplicated text', () => {
  const messages = activeSessionMessages(
    [
      {
        type: 'message',
        id: 'user-1',
        parentId: null,
        message: { role: 'user', content: 'Repeat this' },
      },
      {
        type: 'message',
        id: 'assistant-1',
        parentId: 'user-1',
        message: { role: 'assistant', content: 'Done' },
      },
      {
        type: 'message',
        id: 'user-2',
        parentId: 'assistant-1',
        message: { role: 'user', content: 'Repeat this' },
      },
    ],
    'user-2',
    new Set(['user-2', 'assistant-1']),
  )

  assert.deepEqual(messages, [
    { entryId: 'user-1', role: 'user', content: 'Repeat this' },
    { entryId: 'assistant-1', role: 'assistant', content: 'Done' },
    { entryId: 'user-2', role: 'user', content: 'Repeat this', forkEntryId: 'user-2' },
  ])
})

test('filters compaction entries without a string summary', () => {
  const messages = activeSessionMessages([
    { type: 'message', id: 'user-1', parentId: null, message: { role: 'user', content: 'Hello' } },
    { type: 'compaction', id: 'compact-1', parentId: 'user-1', summary: 42 },
    {
      type: 'message',
      id: 'user-2',
      parentId: 'compact-1',
      message: { role: 'user', content: 'World' },
    },
  ], 'user-2')

  assert.deepEqual(messages, [
    { entryId: 'user-1', role: 'user', content: 'Hello' },
    { entryId: 'user-2', role: 'user', content: 'World' },
  ])
})

test('keeps visible custom messages out of hidden extension context', () => {
  const visible = { role: 'custom', customType: 'status', content: 'Prêt', display: true }
  const hidden = {
    role: 'custom',
    customType: 'secret-context',
    content: 'Interne',
    display: false,
  }

  assert.deepEqual(
    visibleSessionMessages([
      { role: 'user', content: 'Bonjour' },
      visible,
      hidden,
      { role: 'custom', content: 'Type manquant', display: true },
      { role: 'branchSummary', summary: 'Résumé' },
    ]),
    [
      { role: 'user', content: 'Bonjour' },
      visible,
    ],
  )
})

test('stamps each visible message with its snapshot entry id', () => {
  const messages = activeSessionMessages(
    [
      { type: 'message', id: 'e1', message: { role: 'user', content: 'Hello' } },
      { type: 'thinking_level_change', id: 'e2', parentId: 'e1', thinkingLevel: 'high' },
      { type: 'message', id: 'e3', parentId: 'e2', message: { role: 'assistant', content: [] } },
    ],
    'e3',
  )

  assert.deepEqual(messages.map(({ entryId }) => entryId), ['e1', 'e3'])
  assert.equal(snapshotCursor(messages), '2:e3')
})

test('stamps only Basalt turns with their branch preset, including across incremental reads', () => {
  const preset = (id: string, parentId: string | null, value?: string) => ({
    type: 'custom',
    id,
    parentId,
    customType: basaltSamplingProtocol,
    data: { preset: value },
  })
  const assistant = (id: string, parentId: string, provider = 'basalt') => ({
    type: 'message',
    id,
    parentId,
    message: { role: 'assistant', provider, content: [] },
  })
  const start = [preset('focus', null, 'focused'), assistant('first', 'focus')]
  const tail = [
    assistant('second', 'first'),
    assistant('other-provider', 'second', 'openai'),
    preset('creative', 'other-provider', 'creative'),
    assistant('third', 'creative'),
    preset('reset', 'third'),
    assistant('fourth', 'reset'),
  ]
  const full = sessionHistoryFromEntries([...start, ...tail], 'fourth')
  const delta = extendSessionHistory(sessionHistoryFromEntries(start, 'first'), tail, 'fourth')
  assert.deepEqual(delta, full)
  assert.deepEqual(full.messages.map((message) => message.basaltSampling), [
    'focused',
    'focused',
    undefined,
    'creative',
    undefined,
  ])
  assert.equal(full.basaltSampling, undefined)
  assert.deepEqual(
    activeSessionMessages([...start, ...tail, assistant('fork', 'first')], 'fork')
      .map((message) => message.basaltSampling),
    ['focused', 'focused'],
  )
})

test('appends only messages newer than a valid cursor', () => {
  const messages = activeSessionMessages(
    [
      { type: 'message', id: 'e1', message: { role: 'user', content: 'Hello' } },
      { type: 'message', id: 'e2', parentId: 'e1', message: { role: 'assistant', content: [] } },
    ],
    'e2',
  )

  const delta = sliceSnapshotDelta(messages, '1:e1')
  assert.equal(delta.mode, 'delta')
  assert.deepEqual(delta.mode === 'delta' && delta.appended, [messages[1]])
  assert.equal(delta.cursor, '2:e2')
})

test('reports an empty delta when the client already holds the full history', () => {
  const messages = activeSessionMessages(
    [{ type: 'message', id: 'e1', message: { role: 'user', content: 'Hello' } }],
    'e1',
  )

  const delta = sliceSnapshotDelta(messages, snapshotCursor(messages))
  assert.equal(delta.mode, 'delta')
  assert.deepEqual(delta.mode === 'delta' && delta.appended, [])
})

test('falls back to a full snapshot for unknown, moved, or oversized cursors', () => {
  const messages = activeSessionMessages(
    [
      { type: 'message', id: 'e1', message: { role: 'user', content: 'Hello' } },
      { type: 'message', id: 'e2', parentId: 'e1', message: { role: 'assistant', content: [] } },
    ],
    'e2',
  )

  assert.equal(sliceSnapshotDelta(messages, '2:zzz').mode, 'full')
  assert.equal(sliceSnapshotDelta(messages, '3:e2').mode, 'full')
  assert.equal(sliceSnapshotDelta(messages, '1:e2').mode, 'full')
  assert.equal(sliceSnapshotDelta(messages, 'junk').mode, 'full')
  assert.equal(sliceSnapshotDelta(messages, '0:').mode, 'full')
})

test('falls back to a full snapshot after history shrinks behind the cursor', () => {
  const shrunk = activeSessionMessages(
    [{ type: 'message', id: 'e2', message: { role: 'assistant', content: [] } }],
    'e2',
  )

  assert.equal(sliceSnapshotDelta(shrunk, '2:e2').mode, 'full')
})
