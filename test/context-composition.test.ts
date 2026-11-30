import assert from 'node:assert/strict'
import test from 'node:test'
import { contextComposition } from '../src/features/conversation/context-composition.ts'

const environment = { systemPrompt: { totalChars: 400 }, tools: [] }

function assistant(
  text: string,
  usage: { input: number; output: number },
  options: { model?: string; thinking?: string } = {},
) {
  return {
    role: 'assistant',
    provider: 'p',
    model: options.model ?? 'm',
    content: [
      ...(options.thinking ? [{ type: 'thinking', thinking: options.thinking }] : []),
      { type: 'text', text },
    ],
    usage: { input: usage.input, output: usage.output, cacheRead: 0, cacheWrite: 0 },
    stopReason: 'stop',
  }
}

function tokensById(composition: ReturnType<typeof contextComposition>) {
  return Object.fromEntries(composition.parts.map((part) => [part.id, part.tokens]))
}

test('measures context from response usage and estimates only what follows the last response', () => {
  const composition = contextComposition([
    { role: 'user', content: 'u'.repeat(400) },
    assistant('r'.repeat(200), { input: 300, output: 50 }),
    { role: 'toolResult', content: [{ type: 'text', text: 'o'.repeat(800) }] },
    assistant('r'.repeat(80), { input: 600, output: 20 }),
    { role: 'user', content: 'u'.repeat(40) },
  ], environment)

  // The first input (300) covers the system prompt and first prompt; growth (300) covers the
  // first response (its 50 output tokens) and the tool result (250); the last response adds 20.
  assert.deepEqual(tokensById(composition), {
    system: 150,
    user: 160,
    responses: 70,
    toolResults: 250,
  })
  // Pi's total: last input + last output + trailing chars/4.
  assert.equal(composition.totalTokens, 600 + 20 + 10)
  const user = composition.parts.find((part) => part.id === 'user')!
  assert.equal(user.estimatedShare, 10 / 160)
  assert.equal(composition.historyTokens, 160 + 70 + 250)
})

test('does not charge dropped reasoning when the context grew less than the output', () => {
  const composition = contextComposition([
    { role: 'user', content: 'u'.repeat(400) },
    assistant('r'.repeat(100), { input: 200, output: 300 }, { thinking: 't'.repeat(1000) }),
    { role: 'toolResult', content: 'o'.repeat(100) },
    assistant('x', { input: 300, output: 0 }),
  ], environment)
  const tokens = tokensById(composition)
  assert.equal(tokens.reasoning, undefined)
  assert.equal(tokens.responses, 50)
  assert.equal(tokens.toolResults, 50)
})

test('re-measures everything after a model change', () => {
  const composition = contextComposition([
    { role: 'user', content: 'u'.repeat(400) },
    assistant('r'.repeat(400), { input: 100, output: 100 }, { model: 'a' }),
    assistant('x', { input: 1_000, output: 0 }, { model: 'b' }),
  ], environment)
  // The new model's input (1,000) is split over everything before it by characters.
  assert.deepEqual(tokensById(composition), { system: 333, user: 333, responses: 333 })
  assert.equal(composition.measuredShare, 1)
})

test('ignores usage recorded before the latest compaction', () => {
  const composition = contextComposition([
    { entryId: 'kept', role: 'user', content: 'u'.repeat(40) },
    { entryId: 'old', ...assistant('r'.repeat(40), { input: 999_999, output: 999 }) },
    {
      entryId: 'c1',
      role: 'custom',
      customType: 'compaction',
      display: true,
      content: 's'.repeat(80),
      compaction: { firstKeptEntryId: 'kept' },
    },
  ], environment)
  assert.equal(composition.since, 'compaction')
  assert.equal(composition.measuredShare, 0)
  assert.equal(composition.totalTokens, (400 + 80 + 40 + 40) / 4)
})

test('counts messages and images on the rows that carry them', () => {
  const composition = contextComposition([
    { role: 'user', content: [{ type: 'text', text: 'abcd' }, { type: 'image' }] },
  ])
  assert.equal(composition.userMessages, 1)
  assert.equal(composition.images, 1)
  assert.equal(composition.parts.find((part) => part.id === 'user')?.images, 1)
})
