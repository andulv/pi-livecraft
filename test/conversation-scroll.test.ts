import assert from 'node:assert/strict'
import test from 'node:test'
import {
  conversationHistoryStart,
  followingHistoryStart,
  historyAroundTarget,
  isNearConversationBottom,
  isNearHistoryTop,
  extendHistoryWindow,
  trimHistoryWindow,
  resumesAutoScrollAfterDownwardScroll,
  suspendsAutoScrollAfterUpwardScroll,
} from '../src/features/conversation/conversation-scroll.ts'

test('following trims in batches over 5000 appends and respects protected rows', () => {
  const messages: { role: string }[] = []
  let start = 0
  let trims = 0
  for (let i = 0; i < 5000; i++) {
    messages.push({ role: i % 10 === 0 ? 'user' : 'assistant' })
    const next = followingHistoryStart(messages, start)
    if (next !== start) trims++
    assert.ok(next >= start && messages.length - next <= 100)
    assert.equal(messages[next]?.role, 'user')
    start = next
  }
  assert.ok(trims > 0 && trims < 125)
  assert.equal(followingHistoryStart(messages, 0, 3000), 3000)
  assert.equal(followingHistoryStart(messages, 3000), 4950)
  assert.equal(followingHistoryStart(messages, 3000, 100), 4950)
})

test('conversationHistoryStart adds complete user turns in batches', () => {
  const messages = Array.from({ length: 180 }, () => ({ role: 'assistant' }))
  for (const index of [0, 30, 60, 90, 120, 150]) messages[index] = { role: 'user' }

  assert.equal(conversationHistoryStart(messages, messages.length), 120)
  assert.equal(conversationHistoryStart(messages, 120), 60)
  assert.equal(conversationHistoryStart(messages, 60), 0)
})

test('conversationHistoryStart bounds a long turn and history without users', () => {
  const longTurn = Array.from({ length: 120 }, () => ({ role: 'assistant' }))
  longTurn[10] = { role: 'user' }
  const withoutUser = Array.from({ length: 120 }, () => ({ role: 'assistant' }))

  assert.equal(conversationHistoryStart(longTurn, longTurn.length), 70)
  assert.equal(conversationHistoryStart(longTurn, 70), 10)
  assert.equal(conversationHistoryStart(withoutUser, withoutUser.length), 70)
})

test('isNearConversationBottom identifies viewport proximity to conversation bottom', () => {
  assert.equal(isNearConversationBottom(1_000, 2_000, 1_000), true)
  assert.equal(isNearConversationBottom(951, 2_000, 1_000), true)
  assert.equal(isNearConversationBottom(950, 2_000, 1_000), false)
  assert.equal(isNearConversationBottom(500, 2_000, 1_000), false)
})

test('suspends automatic scrolling after any upward movement', () => {
  assert.equal(suspendsAutoScrollAfterUpwardScroll(1_000, 999), true)
  assert.equal(suspendsAutoScrollAfterUpwardScroll(1_000, 1_000), false)
  assert.equal(suspendsAutoScrollAfterUpwardScroll(1_000, 1_001), false)
})

test('resumes automatic scrolling only after a downward scroll near the bottom', () => {
  assert.equal(resumesAutoScrollAfterDownwardScroll(950, 940, 2_000, 1_000), false)
  assert.equal(resumesAutoScrollAfterDownwardScroll(900, 940, 2_000, 1_000), false)
  assert.equal(resumesAutoScrollAfterDownwardScroll(900, 960, 2_000, 1_000), true)
})

test('conversationHistoryStart grows by the requested batch, still aligning to a user turn', () => {
  const messages = Array.from({ length: 600 }, () => ({ role: 'assistant' }))
  for (const index of [0, 130, 260, 390, 520]) messages[index] = { role: 'user' }

  // Mounted 280..600 (120 messages): a batch as large as what is mounted reaches back to 160
  // and aligns down to the user turn at 130.
  assert.equal(conversationHistoryStart(messages, 280, 120), 130)
  // The initial batch finds no user turn within its range and keeps its bounded start.
  assert.equal(conversationHistoryStart(messages, 280), 230)
  // Once an aligned turn is the boundary, the next load reaches the start of the history.
  assert.equal(conversationHistoryStart(messages, 130, 200), 0)
})

test('navigation mounts only context around the target, including both ends', () => {
  const messages = Array.from({ length: 5000 }, () => ({ role: 'assistant' }))
  messages[345] = { role: 'user' }
  assert.deepEqual(historyAroundTarget(messages, 0), { start: 0, end: 51 })
  assert.deepEqual(historyAroundTarget(messages, 400), { start: 345, end: 451 })
  assert.deepEqual(historyAroundTarget(messages, 4999), { start: 4949, end: 5000 })
  assert.deepEqual(historyAroundTarget(messages, 5000), { start: 4950, end: 5000 })
})

test('reading moves both ways across 5000 messages without accumulating the prefix or tail', () => {
  const messages = Array.from({ length: 5000 }, () => ({ role: 'assistant' }))
  let range = { start: 4950, end: 5000 }
  for (const direction of ['older', 'newer'] as const) {
    while (direction === 'older' ? range.start > 0 : range.end < messages.length) {
      const anchor = direction === 'older' ? range.start : range.end - 1
      const next = extendHistoryWindow(messages, range, direction)
      range = trimHistoryWindow(next, direction, { start: anchor, end: anchor + 1 })
      assert.ok(range.start <= anchor && range.end > anchor)
      assert.ok(range.end - range.start <= 200)
    }
  }
  assert.equal(range.end, 5000)
})

test('reading limits are soft for sparse visible rows and focused controls', () => {
  const range = { start: 50, end: 300 }
  const keep = { start: 64, end: 270 }
  assert.deepEqual(trimHistoryWindow(range, 'older', keep), { start: 50, end: 270 })
  assert.deepEqual(trimHistoryWindow(range, 'newer', keep), { start: 64, end: 300 })
})

test('isNearHistoryTop is true only within one viewport of the mounted history top', () => {
  assert.equal(isNearHistoryTop(0, 800), true)
  assert.equal(isNearHistoryTop(800, 800), true)
  assert.equal(isNearHistoryTop(801, 800), false)
  assert.equal(isNearHistoryTop(40_000, 800), false)
})
