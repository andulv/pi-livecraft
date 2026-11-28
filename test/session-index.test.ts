import assert from 'node:assert/strict'
import test from 'node:test'
import { sessionIndexEntries } from '../src/features/session-index/session-index.ts'

test('indexes user messages chronologically with their original message positions', () => {
  const entries = sessionIndexEntries([
    { role: 'system', content: 'Session started.' },
    { role: 'user', timestamp: 100, content: 'First request.' },
    { role: 'assistant', content: 'First response.' },
    {
      role: 'user',
      timestamp: 200,
      content: [{ type: 'text', text: 'Second\nrequest.' }, { type: 'image', data: 'abc' }],
    },
    { role: 'toolResult', content: 'ignored' },
  ])

  assert.deepEqual(entries, [
    {
      kind: 'turn',
      messageIndex: 1,
      number: 1,
      preview: 'First request.',
      timestamp: 100,
      assistant: { messageIndex: 2, preview: 'First response.' },
    },
    { kind: 'turn', messageIndex: 3, number: 2, preview: 'Second request.', timestamp: 200 },
  ])
})

test('keeps image-only, empty, and long user messages navigable', () => {
  const entries = sessionIndexEntries([
    { role: 'user', content: [{ type: 'image', data: 'abc' }] },
    { role: 'user', content: '' },
    { role: 'user', content: 'x'.repeat(181) },
  ])

  assert.deepEqual(entries.slice(0, 2), [
    { kind: 'turn', messageIndex: 0, number: 1, preview: 'Image attachment' },
    { kind: 'turn', messageIndex: 1, number: 2, preview: 'Untitled message' },
  ])
  const longEntry = entries[2]
  assert.equal(longEntry?.messageIndex, 2)
  assert.equal(longEntry?.kind, 'turn')
  if (longEntry?.kind === 'turn') {
    assert.equal(longEntry.number, 3)
    assert.equal(longEntry.preview.length, 180)
    assert.equal(longEntry.preview.endsWith('…'), true)
  }
})

test('keeps compaction checkpoints in chronological outline order', () => {
  const entries = sessionIndexEntries([
    { role: 'user', timestamp: 100, content: 'First request.' },
    { role: 'assistant', timestamp: 200, content: 'First response.' },
    {
      role: 'custom',
      customType: 'compaction',
      display: true,
      content: '## Goal\nKeep working.',
      timestamp: 300,
      compaction: {
        tokensBefore: 148_900,
        details: {
          readFiles: ['README.md', 'src/App.tsx'],
          modifiedFiles: ['src/App.tsx'],
        },
      },
    },
    { role: 'user', timestamp: 400, content: 'Continue.' },
  ])

  assert.deepEqual(entries.map(({ kind, messageIndex }) => ({ kind, messageIndex })), [
    { kind: 'turn', messageIndex: 0 },
    { kind: 'compaction', messageIndex: 2 },
    { kind: 'turn', messageIndex: 3 },
  ])
  assert.deepEqual(entries[1], {
    kind: 'compaction',
    messageIndex: 2,
    timestamp: 300,
    tokensBefore: 148_900,
    readFiles: 2,
    modifiedFiles: 1,
  })
  assert.equal(entries[2]?.kind, 'turn')
  if (entries[2]?.kind === 'turn') assert.equal(entries[2].number, 2)
})

test('keeps the final assistant response of each turn as a muted preview', () => {
  const entries = sessionIndexEntries([
    { role: 'system', content: 'ignored' },
    { role: 'user', timestamp: 100, content: 'First request.' },
    {
      role: 'assistant',
      content: [
        { type: 'thinking', thinking: 'hidden reasoning' },
        { type: 'text', text: '# Earlier summary' },
      ],
    },
    { role: 'toolResult', content: 'ignored tool output' },
    { role: 'assistant', content: [{ type: 'text', text: 'Final notes for turn one.' }] },
    { role: 'user', timestamp: 200, content: 'Second request.' },
    {
      role: 'assistant',
      content: [{ type: 'text', text: 'No heading here.\n\nSecond paragraph is ignored.' }],
    },
    { role: 'user', timestamp: 300, content: 'Third, still running.' },
  ])

  assert.deepEqual(entries[0]?.assistant, {
    messageIndex: 4,
    preview: 'Final notes for turn one.',
  })
  assert.deepEqual(entries[1]?.assistant, {
    messageIndex: 6,
    preview: 'No heading here.',
  })
  assert.equal(entries[2]?.assistant, undefined)
})

test('aggregates per-turn activity metrics for each user message', () => {
  const usage = (input: number, cacheRead: number, output: number) => ({
    usage: { input, cacheRead, output, cost: { total: 0.01 } },
  })
  const entries = sessionIndexEntries(
    [
      { role: 'user', timestamp: 1_000, content: 'Fix the bug.' },
      {
        role: 'assistant',
        timestamp: 5_000,
        model: 'model-a',
        content: [
          { type: 'toolCall', id: 'call_ok', name: 'read', arguments: {} },
          { type: 'toolCall', id: 'call_bad', name: 'bash', arguments: {} },
        ],
        ...usage(100, 1_000, 10),
      },
      {
        role: 'toolResult',
        timestamp: 6_000,
        toolCallId: 'call_ok',
        toolName: 'read',
        content: 'ok',
        ...usage(50, 500, 5),
      },
      {
        role: 'toolResult',
        timestamp: 6_500,
        toolCallId: 'call_bad',
        toolName: 'bash',
        content: 'failed',
        isError: true,
        ...usage(20, 200, 2),
      },
      {
        role: 'assistant',
        timestamp: 8_000,
        model: 'model-a',
        thinkingLevel: 'high',
        content: [{ type: 'text', text: 'Done.' }],
        ...usage(200, 2_000, 20),
      },
      { role: 'user', timestamp: 20_000, content: 'Thanks.' },
      {
        role: 'assistant',
        timestamp: 23_000,
        model: 'model-b',
        content: [{ type: 'text', text: 'Sure.' }],
        ...usage(10, 0, 5),
      },
      { role: 'user', timestamp: 30_000, content: 'Pending.' },
    ],
    { requestDurations: new Map([[1_000, 1_500]]) },
  )

  // The first turn keeps the live 1 500 ms measurement over its 7 000 ms timestamp span;
  // the second has no live measurement and falls back to its 3 000 ms span.
  assert.deepEqual(entries[0]?.metrics, {
    turns: 2,
    toolCalls: 2,
    failedToolCalls: 1,
    cacheMiss: 370,
    cacheRead: 3_700,
    cacheWrite: 0,
    output: 37,
    durationMs: 1_500,
  })
  assert.deepEqual(entries[1]?.metrics, {
    turns: 1,
    toolCalls: 0,
    failedToolCalls: 0,
    cacheMiss: 10,
    cacheRead: 0,
    cacheWrite: 0,
    output: 5,
    durationMs: 3_000,
  })
  assert.equal(entries[2]?.metrics, undefined)
  assert.deepEqual(entries[0]?.models, ['model-a'])
  assert.deepEqual(entries[1]?.models, ['model-b'])
  assert.equal(entries[2]?.models, undefined)
  assert.deepEqual(entries[0]?.thinkingLevels, ['high'])
  assert.equal(entries[1]?.thinkingLevels, undefined)
})

test('records each model switch within a turn in order', () => {
  const entries = sessionIndexEntries([
    { role: 'user', content: 'Compare models.' },
    { role: 'assistant', model: 'model-a', content: [{ type: 'text', text: 'First part.' }] },
    { role: 'assistant', model: 'model-b', content: [{ type: 'text', text: 'Second part.' }] },
    {
      role: 'assistant',
      model: 'model-a',
      thinkingLevel: 'max',
      content: [{ type: 'text', text: 'Third part.' }],
    },
  ])

  assert.deepEqual(entries[0]?.models, ['model-a', 'model-b', 'model-a'])
  assert.deepEqual(entries[0]?.thinkingLevels, ['max'])
})

test('prefers the first Markdown heading of the final response and strips markup', () => {
  const entries = sessionIndexEntries([
    { role: 'user', content: 'Plan it.' },
    {
      role: 'assistant',
      content: [{ type: 'text', text: 'Intro line.\n\n## Planned changes ##\nbody' }],
    },
  ])

  assert.equal(entries[0]?.assistant?.preview, 'Planned changes')
})

test('ignores fences and horizontal rules when picking the first response line', () => {
  const entries = sessionIndexEntries([
    { role: 'user', content: 'Show code.' },
    {
      role: 'assistant',
      content: [{
        type: 'text',
        text:
          '```ts\nconst x = 1\n```\n\n---\n\n| Option | Why |\n|---|---|\n| a | first |\n\nHere is the summary.',
      }],
    },
  ])

  assert.equal(entries[0]?.assistant?.preview, 'Here is the summary.')
})
