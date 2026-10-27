import assert from 'node:assert/strict'
import test from 'node:test'
import {
  parsePiProcessInventory,
  parseProcStatCpuSeconds,
  parseProcStatusRssBytes,
  unavailablePiProcessSnapshot,
  withProcessUsage,
} from '../server/features/pi-processes/process-snapshot.ts'
import type { PiProcessInventory } from '../shared/types.ts'

const inventory: PiProcessInventory = {
  sampledAt: 1_700_000_000_000,
  processes: [{
    pid: 9188,
    startedAt: 1_700_000_000_000,
    sessionId: 'session-1',
    sessionName: 'Investigate slow startup',
    cwd: '/home/dev/project',
    status: 'idle',
    switching: false,
    inFlightRequests: 0,
    pendingUiRequests: 0,
    bufferedEvents: 0,
    idleSince: 1_700_000_000_000,
    switches: 1,
    rpcTotals: [{ command: 'get_state', count: 4, totalMs: 20, maxMs: 9 }],
  }],
  children: [{
    pid: 9207,
    startedAt: 1_700_000_000_000,
    cwd: '/home/dev/project',
    kind: 'isolated',
  }],
  spawned: 3,
  reused: 1,
  closed: 0,
}

test('reads CPU seconds from the stat fields after a comm containing spaces', () => {
  // utime 12345 and stime 678 ticks at 100 Hz.
  assert.equal(
    parseProcStatCpuSeconds('9188 (pi) S 8187 9188 9188 0 -1 0 100 0 0 0 12345 678 0'),
    130.23,
  )
  assert.equal(
    parseProcStatCpuSeconds('9188 (my pi (rpc)) S 8187 9188 9188 0 -1 0 100 0 0 0 100 50 0'),
    1.5,
  )
  assert.equal(parseProcStatCpuSeconds('unreadable'), null)
})

test('reads resident memory from the kilobyte VmRSS line', () => {
  assert.equal(
    parseProcStatusRssBytes('State:\tS\nVmRSS:\t   156572 kB\nVmSize:\t999 kB'),
    156572 * 1_024,
  )
  assert.equal(parseProcStatusRssBytes('State:\tS\n'), null)
})

test('accepts a complete manager inventory and rejects a partial one', () => {
  assert.deepEqual(parsePiProcessInventory(structuredClone(inventory)), inventory)

  // A manager that predates the action answers with something else entirely.
  assert.equal(parsePiProcessInventory({ ok: true }), null)
  assert.equal(parsePiProcessInventory({ ...inventory, spawned: undefined }), null)
  assert.equal(
    parsePiProcessInventory({
      ...inventory,
      children: [{ pid: 1, startedAt: 1, cwd: '/x', kind: 'session' }],
    }),
    null,
  )
})

test('adds memory and CPU for live pids and leaves vanished ones unsampled', async () => {
  if (process.platform !== 'linux') return
  const merged = await withProcessUsage({
    ...structuredClone(inventory),
    processes: [{ ...inventory.processes[0], pid: process.pid }],
    children: [{ ...inventory.children[0], pid: 2_147_483_646 }],
  })

  const [self] = merged.processes
  assert.ok(self.rssBytes !== undefined && self.rssBytes > 0)
  assert.ok(self.cpuSeconds !== undefined && self.cpuSeconds >= 0)
  // The identity of the session row survives merging, so the panel can still label it.
  assert.equal(self.sessionName, 'Investigate slow startup')
  assert.equal(merged.children[0].rssBytes, undefined)
})

test('a manager without the action yields an empty panel that says why', () => {
  const snapshot = unavailablePiProcessSnapshot()
  assert.deepEqual(snapshot.processes, [])
  assert.deepEqual(snapshot.children, [])
  assert.match(snapshot.sampleError ?? '', /restart it from the update notice/)
})
