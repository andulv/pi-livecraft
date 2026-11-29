import assert from 'node:assert/strict'
import test from 'node:test'
import { contextComposition } from '../src/features/conversation/context-composition.ts'

test('counts only what the model sees after the latest compaction, by source', () => {
  const messages = [
    { entryId: 'old', role: 'user', content: 'summarized away' },
    { entryId: 'kept', role: 'user', content: [{ type: 'text', text: 'abcd' }, { type: 'image' }] },
    {
      entryId: 'a1',
      role: 'assistant',
      content: [
        { type: 'thinking', thinking: 'xxxxxxxx' },
        { type: 'text', text: 'reply' },
        { type: 'toolCall', name: 'read', arguments: { path: 'a' } },
      ],
    },
    {
      entryId: 'c1',
      role: 'custom',
      customType: 'compaction',
      display: true,
      content: 'SUMMARY',
      compaction: { firstKeptEntryId: 'kept' },
    },
    { entryId: 'f1', role: 'custom', customType: 'compaction-failed', display: true, content: '' },
    { entryId: 'r1', role: 'toolResult', content: [{ type: 'text', text: 'output!!' }] },
  ]
  const composition = contextComposition(messages, {
    systemPrompt: { totalChars: 40 },
    tools: [
      { name: 'read', active: true, source: 'builtin', estimatedContextChars: 12 },
      { name: 'off', active: false, source: 'builtin', estimatedContextChars: 99 },
    ],
  })

  assert.equal(composition.since, 'compaction')
  assert.equal(composition.approximate, false)
  assert.deepEqual(
    composition.parts.map((part) => [part.id, part.chars, part.count]),
    [
      ['system', 40, undefined],
      ['tools', 12, undefined],
      ['summary', 7, undefined],
      ['user', 4, 1],
      ['responses', 5, 1],
      ['reasoning', 8, undefined],
      ['toolCalls', 'read'.length + JSON.stringify({ path: 'a' }).length, 1],
      ['toolResults', 8, 1],
    ],
  )
  assert.equal(composition.images, 1)
  assert.equal(composition.historyChars, 4 + 5 + 8 + 16 + 8)
})

test('uses the whole session before any compaction', () => {
  const composition = contextComposition([{ role: 'user', content: 'hi' }])
  assert.equal(composition.since, 'session')
  assert.equal(composition.userMessages, 1)
})
