import assert from 'node:assert/strict'
import { readFile, readdir } from 'node:fs/promises'
import { test } from 'node:test'
import { KeptSessions } from '../pi-extensions/shub-agents/kept-sessions.ts'

const child = '01a26b4b-ce54-70bc-84f9-a44fdd9d41bf'

test('only the browser agent declares itself keepable', async () => {
  // The agent modules resolve `typebox` through Pi at runtime, so the sources are read as text.
  const directory = new URL('../pi-extensions/shub-agents/agents/', import.meta.url)
  const keepable: string[] = []
  for (const entry of await readdir(directory)) {
    if (!entry.endsWith('.ts') || entry === 'index.ts') continue
    if (/^\s*keepable:/m.test(await readFile(new URL(entry, directory), 'utf8')))
      keepable.push(entry)
  }
  assert.deepEqual(keepable, ['browser.ts'])
})

function harness(idleMs = 60_000) {
  const ended: Array<[string, string]> = []
  const timers: Array<{ callback: () => void; ms: number; unref: () => void; cleared: boolean }> =
    []
  const sessions = new KeptSessions({
    idleMs,
    endSession: async (sessionId, browser) => {
      ended.push([sessionId, browser])
    },
    setTimer: (callback, ms) => {
      const timer = { callback, ms, unref: () => undefined, cleared: false }
      timers.push(timer)
      return timer as unknown as ReturnType<typeof setTimeout>
    },
    clearTimer: (timer) => {
      const found = timers.find((entry) => (entry as unknown) === timer)
      if (found) found.cleared = true
    },
  })
  const fire = (): void => {
    const open = timers.filter((timer) => !timer.cleared)
    assert.equal(open.length, 1, 'exactly one idle timer is armed')
    open[0]?.callback()
  }
  return { sessions, ended, timers, fire }
}

test('a kept run is remembered with its browser name and an idle timer', async () => {
  const { sessions, ended, timers } = harness()
  const first = await sessions.record(child, {
    agentName: 'browser',
    totalTokens: 10_000,
    costUsd: 0.01,
    keepOpen: true,
  })
  assert.deepEqual(first, {
    agentName: 'browser',
    turns: 1,
    totalTokens: 10_000,
    costUsd: 0.01,
    ended: false,
  })
  assert.deepEqual(sessions.get(child)?.turns, 1)
  assert.equal(timers[0]?.ms, 60_000)
  assert.deepEqual(ended, [], 'nothing ended while kept')
})

test('a follow-up that does not ask again ends the session; the idle timer ends a forgotten one', async () => {
  const { sessions, ended, timers, fire } = harness()
  await sessions.record(child, {
    agentName: 'browser',
    totalTokens: 10,
    costUsd: 0,
    keepOpen: true,
  })
  const second = await sessions.record(child, {
    agentName: 'browser',
    totalTokens: 20,
    costUsd: 0,
    keepOpen: true,
  })
  assert.equal(second.turns, 2)
  assert.equal(second.totalTokens, 30)
  assert.equal(timers[0]?.cleared, true, 'the earlier timer is replaced')
  assert.equal(timers.length, 2)

  fire()
  await new Promise((resolve) => setImmediate(resolve))
  assert.deepEqual(
    ended,
    [[child, `livecraft-${child}`]],
    'idle: the browser is closed by its session name',
  )
  assert.equal(sessions.get(child), undefined)

  await sessions.record(child, { agentName: 'browser', totalTokens: 1, costUsd: 0, keepOpen: true })
  const last = await sessions.record(child, {
    agentName: 'browser',
    totalTokens: 2,
    costUsd: 0,
    keepOpen: false,
  })
  assert.equal(last.ended, true, 'nothing is implied on a follow-up')
  assert.equal(last.turns, 2)
  assert.equal(ended.length, 2)
  assert.equal(await sessions.end(child), false, 'already gone')
  assert.ok(timers.slice(2).every((timer) => timer.cleared), 'no timer outlives the session')
})
