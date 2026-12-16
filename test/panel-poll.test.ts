import assert from 'node:assert/strict'
import test from 'node:test'
import { PanelPoll } from '../src/features/debug/panel-poll.ts'

test('slow panel reads survive repeated ticks and release the next poll on completion', () => {
  const poll = new PanelPoll()
  const first = poll.start(true)
  assert.ok(first)
  assert.equal(poll.start(false), undefined)
  assert.equal(poll.start(false), undefined)
  assert.ok(poll.current(first))
  assert.ok(poll.finish(first))
  assert.ok(!poll.current(first))
  assert.ok(poll.start(false))
})

test('a superseded read cannot publish or release the pending manual refresh', () => {
  const poll = new PanelPoll()
  const slow = poll.start(false)
  const manual = poll.start(true)
  assert.ok(slow && manual)
  assert.ok(!poll.current(slow))
  assert.ok(poll.current(manual))
  assert.equal(poll.finish(slow), false)
  assert.equal(poll.start(false), undefined)
  assert.ok(poll.finish(manual))
})
