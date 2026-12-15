import assert from 'node:assert/strict'
import test from 'node:test'
import {
  moveProviderCard,
  orderProviderCards,
  parseProviderCardLayout,
} from '../src/features/providers/provider-card-layout.ts'

const cards = ['anthropic', 'basalt', 'openai-codex', 'zai'].map((id) => ({ id }))

test('reads a saved card layout and tolerates malformed values', () => {
  assert.deepEqual(
    parseProviderCardLayout('{"order":["zai","zai",3],"collapsed":["basalt"]}'),
    { order: ['zai'], collapsed: ['basalt'] },
  )
  assert.deepEqual(parseProviderCardLayout(null), { order: [], collapsed: [] })
  assert.deepEqual(parseProviderCardLayout('not json'), { order: [], collapsed: [] })
  assert.deepEqual(parseProviderCardLayout('[1]'), { order: [], collapsed: [] })
})

test('puts saved cards first and keeps new ones in their default order', () => {
  assert.deepEqual(
    orderProviderCards(cards, ['zai', 'missing', 'basalt']).map(({ id }) => id),
    ['zai', 'basalt', 'anthropic', 'openai-codex'],
  )
})

test('moves a card before or after another and keeps hidden saved ids', () => {
  const visible = cards.map(({ id }) => id)
  assert.deepEqual(
    moveProviderCard(visible, ['gone'], 'zai', 'anthropic', false),
    ['zai', 'anthropic', 'basalt', 'openai-codex', 'gone'],
  )
  assert.deepEqual(
    moveProviderCard(visible, [], 'anthropic', 'openai-codex', true),
    ['basalt', 'openai-codex', 'anthropic', 'zai'],
  )
  assert.deepEqual(moveProviderCard(visible, [], 'zai', 'zai', false), visible)
})
