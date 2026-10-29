import assert from 'node:assert/strict'
import test from 'node:test'
import type { LivecraftProcessRecord, PiProcessRecord, PiProcessSnapshot } from '../shared/types.ts'
import {
  idleReuseAfterMs,
  livecraftCwdNote,
  livecraftMeta,
  livecraftRoleLabel,
  livecraftState,
  livecraftTag,
  piProcessMeta,
  piProcessState,
  poolNote,
  rpcRows,
  sessionFileName,
  slowestRpc,
  summarizeLivecraft,
  summarizePiProcesses,
  workspaceGroups,
} from '../src/features/pi-processes/pi-process-summary.ts'

const now = 1_700_000_000_000

function processFixture(overrides: Partial<PiProcessRecord>): PiProcessRecord {
  return {
    pid: 1,
    startedAt: now - 60_000,
    sessionId: 'session-1',
    sessionName: 'Investigate slow startup',
    cwd: '/home/dev/project',
    status: 'idle',
    switching: false,
    inFlightRequests: 0,
    pendingUiRequests: 0,
    bufferedEvents: 0,
    idleSince: now - 60_000,
    switches: 0,
    rpcTotals: [],
    rssBytes: 200 * 1024 ** 2,
    cpuSeconds: 12,
    ...overrides,
  }
}

const snapshot: PiProcessSnapshot = {
  sampledAt: now,
  processes: [
    processFixture({ pid: 10 }),
    processFixture({
      pid: 11,
      status: 'running',
      cwd: '/home/dev/other',
      rssBytes: 900 * 1024 ** 2,
      cpuSeconds: 240,
      switches: 2,
      idleSince: undefined,
      rpcTotals: [
        { command: 'get_state', count: 4, totalMs: 40, maxMs: 20 },
        { command: 'get_entries', count: 2, totalMs: 20_000, maxMs: 18_000 },
      ],
    }),
    processFixture({ pid: 12, status: 'exited', rssBytes: undefined, cpuSeconds: undefined }),
  ],
  children: [
    {
      pid: 20,
      startedAt: now - 5_000,
      cwd: '/home/dev/project',
      kind: 'unattached',
      rssBytes: 1_024,
    },
    { pid: 21, startedAt: now - 2_000, cwd: '/home/dev/project', kind: 'isolated' },
  ],
  spawned: 5,
  reused: 2,
  closed: 1,
  livecraft: [
    {
      pid: 100,
      parentPid: 99,
      role: 'manager',
      startedAt: now - 90_000,
      executable: '/usr/bin/node-22',
      entry: '/home/dev/project/server/manager.ts',
      rssBytes: 60 * 1024 ** 2,
      cpuSeconds: 4,
    },
    {
      pid: 101,
      parentPid: 100,
      role: 'backend',
      startedAt: now - 80_000,
      executable: '/usr/bin/node',
      entry: '/home/dev/project/server/backend.ts',
      rssBytes: 40 * 1024 ** 2,
    },
  ] satisfies LivecraftProcessRecord[],
  managerRuntime: { state: 'stale', canRestart: true },
}

test('totals count live, busy, and unsampled processes separately', () => {
  const totals = summarizePiProcesses(snapshot)
  assert.equal(totals.live, 3)
  assert.equal(totals.running, 1)
  assert.equal(totals.unattached, 1)
  assert.equal(totals.isolated, 1)
  assert.equal(totals.sampled, 2)
  assert.equal(totals.unsampled, 1)
  assert.equal(totals.rssBytes, 1100 * 1024 ** 2)
  assert.equal(totals.cpuSeconds, 252)
  assert.equal(totals.largest?.pid, 11)
})

test('Livecraft rows name the role, the interpreter, and the stale manager', () => {
  const [manager, backend] = snapshot.livecraft
  assert.equal(livecraftRoleLabel('manager'), 'Manager')
  assert.equal(livecraftRoleLabel('dev-server'), 'Dev server')
  assert.equal(livecraftRoleLabel('backend-watcher'), 'Backend watcher')
  assert.equal(livecraftMeta(manager, now), 'PID 100 · up 1m · node-22')
  assert.equal(livecraftState(manager, snapshot.managerRuntime), 'live')
  assert.equal(livecraftState(manager, { state: 'disconnected', canRestart: false }), 'failed')
  assert.deepEqual(livecraftTag(manager, snapshot.managerRuntime), {
    label: 'stale revision',
    tone: 'warn',
  })
  assert.equal(livecraftTag(backend, snapshot.managerRuntime), undefined)
  assert.equal(
    livecraftCwdNote(backend),
    'parent PID 100 · /home/dev/project/server/backend.ts',
  )

  const totals = summarizeLivecraft(snapshot.livecraft)
  assert.equal(totals.rssBytes, 100 * 1024 ** 2)
  assert.equal(totals.cpuSeconds, 4)
  assert.equal(totals.unsampled, 0)
})

test('workspaces and processes are ordered by what they cost', () => {
  const groups = workspaceGroups(snapshot)
  assert.deepEqual(groups.map((group) => group.cwd), ['/home/dev/project', '/home/dev/other'])
  assert.deepEqual(groups[0].processes.map((process) => process.pid), [10, 12])
})

test('the state and meta text name the pid, uptime, and reuse', () => {
  assert.equal(piProcessState(processFixture({ status: 'exited' })), 'stopped')
  assert.equal(piProcessState(processFixture({ switching: true })), 'switching')
  assert.equal(
    piProcessMeta(processFixture({ pid: 9403, switches: 2 }), now),
    'idle · PID 9403 · up 1m · reused 2× · idle 1m',
  )
})

test('the pool note says why a process can or cannot be reassigned', () => {
  assert.equal(poolNote(processFixture({ status: 'running' }), now), 'busy: running agent')
  assert.equal(poolNote(processFixture({ inFlightRequests: 2 }), now), 'busy: 2 RPC in flight')
  assert.equal(poolNote(processFixture({ pendingUiRequests: 1 }), now), 'busy: 1 pending UI')
  assert.equal(poolNote(processFixture({ idleSince: undefined }), now), 'not idle yet')
  assert.equal(
    poolNote(processFixture({ idleSince: now - idleReuseAfterMs + 60_000 }), now),
    'idle 2m of 3m',
  )
  assert.equal(
    poolNote(processFixture({ idleSince: now - idleReuseAfterMs - 1_000 }), now),
    'reusable by the pool',
  )
  assert.equal(poolNote(processFixture({ status: 'exited' }), now), 'process exited')
})

test('RPC rows lead with the call whose worst case was slowest', () => {
  const running = snapshot.processes[1]
  assert.deepEqual(rpcRows(running).map((row) => row.command), ['get_entries', 'get_state'])
  assert.equal(slowestRpc(running)?.maxMs, 18_000)
  assert.equal(slowestRpc(processFixture({})), undefined)
})

test('a session path becomes only its file name', () => {
  assert.equal(
    sessionFileName('/home/dev/.pi/sessions/2026-10-27T17-28-41_9403.jsonl'),
    '2026-10-27T17-28-41_9403.jsonl',
  )
  assert.equal(sessionFileName(undefined), '—')
})
