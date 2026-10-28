import assert from 'node:assert/strict'
import test from 'node:test'
import { ClientLogLimit } from '../src/features/diagnostics/client-log-limit.ts'

test('bounds outstanding reports without queuing payloads and reports suppression', () => {
  const limit = new ClientLogLimit(() => 0)
  assert.equal(limit.start('window-error', 'one'), 0)
  assert.equal(limit.start('window-error', 'two'), 0)
  for (let index = 0; index < 100; index++) {
    assert.equal(limit.start('window-error', `storm-${index}`), undefined)
  }
  limit.finish()
  assert.equal(limit.start('window-error', 'recovered'), 100)
  limit.finish()
  limit.finish()
})

test('deduplicates messages, caps sends per minute, and recovers without reloading', () => {
  let now = 0
  const limit = new ClientLogLimit(() => now)
  for (let index = 0; index < 20; index++) {
    assert.equal(limit.start('window-error', `error-${index}`), 0)
    limit.finish()
  }
  assert.equal(limit.start('window-error', 'new'), undefined)
  now = 60_000
  assert.equal(limit.start('window-error', 'error-0'), 1)
  limit.finish()
  assert.equal(limit.start('window-error', 'error-0'), undefined)
  assert.equal(limit.start('unhandled-rejection', 'error-0'), 1)
  limit.finish()
})
