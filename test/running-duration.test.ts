import assert from 'node:assert/strict'
import test from 'node:test'
import {
  RUNNING_TIME_VISIBLE_AFTER_MS,
  runningDurationLabel,
} from '../src/features/conversation/running-duration.ts'

const START = 1_000_000

test('hides the running time until the call passes the visible delay', () => {
  assert.equal(runningDurationLabel(undefined, START + 60_000), undefined)
  assert.equal(runningDurationLabel(START, START), undefined)
  assert.equal(runningDurationLabel(START, START + RUNNING_TIME_VISIBLE_AFTER_MS - 1), undefined)
  assert.equal(runningDurationLabel(START, START + RUNNING_TIME_VISIBLE_AFTER_MS), '2 s')
})

test('counts whole seconds so a ticking counter never jitters', () => {
  assert.equal(runningDurationLabel(START, START + 2_999), '2 s')
  assert.equal(runningDurationLabel(START, START + 12_400), '12 s')
  assert.equal(runningDurationLabel(START, START + 65_700), '65 s')
})
