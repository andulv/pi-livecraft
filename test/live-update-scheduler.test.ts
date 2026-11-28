import assert from 'node:assert/strict'
import test from 'node:test'
import { LiveUpdateScheduler } from '../src/features/conversation/live-update-scheduler.ts'

function harness(intervalMs: number) {
  let now = 0
  let commits = 0
  const timers: Array<{ at: number; run: () => void } | null> = []
  const scheduler = new LiveUpdateScheduler(() => commits++, {
    intervalMs,
    now: () => now,
    setTimer: (run, delayMs) => {
      timers.push({ at: now + delayMs, run })
      return timers.length
    },
    clearTimer: (timer) => {
      timers[timer - 1] = null
    },
  })
  return {
    scheduler,
    timers,
    commits: () => commits,
    setNow: (value: number) => (now = value),
    now: () => now,
  }
}

test('merges any number of schedule() calls into one immediate commit', () => {
  const h = harness(100)
  h.scheduler.schedule()
  h.scheduler.schedule()
  h.scheduler.schedule()
  assert.equal(h.timers.length, 1)
  assert.equal(h.timers[0]?.at, 0)
  assert.equal(h.scheduler.pending, true)
  h.timers[0]?.run()
  assert.equal(h.commits(), 1)
  assert.equal(h.scheduler.pending, false)
})

test('spaces commits by the interval, measured from the previous commit', () => {
  const h = harness(100)
  h.setNow(1_000)
  h.scheduler.schedule()
  h.timers[0]?.run()
  assert.equal(h.commits(), 1)

  h.setNow(1_020)
  h.scheduler.schedule()
  h.scheduler.schedule()
  assert.equal(h.timers.length, 2)
  assert.equal(h.timers[1]?.at, 1_100) // 1,000 + 100, not 1,020 + 100

  // A burst spanning the interval yields commits exactly 100 ms apart.
  h.setNow(1_100)
  h.timers[1]?.run()
  assert.equal(h.commits(), 2)
  h.setNow(1_150)
  h.scheduler.schedule()
  assert.equal(h.timers[2]?.at, 1_200)
})

test('a commit long after the previous one runs at once, and cancel drops a pending commit', () => {
  const h = harness(100)
  h.scheduler.schedule()
  h.timers[0]?.run()
  h.setNow(60_000)
  h.scheduler.schedule()
  assert.equal(h.timers[1]?.at, 60_000)
  h.scheduler.cancel()
  assert.equal(h.scheduler.pending, false)
  assert.equal(h.timers[1], null)
  h.scheduler.schedule()
  assert.equal(h.timers[2]?.at, 60_000)
})
