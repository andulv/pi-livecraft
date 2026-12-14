import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import type { AgentProcessRecord } from '../shared/types.ts'
import {
  killAgentProcessTree,
  killSessionProcesses,
  parseSessionMarker,
  scanAgentProcesses,
} from '../server/features/agent-processes/agent-processes.ts'
import {
  displayCommand,
  groupAgentProcesses,
  summarizeAgentProcesses,
} from '../src/features/processes/agent-process-groups.ts'

const bootSeconds = 1_700_000_000

interface FakeProcess {
  pid: number
  parentPid: number
  name: string
  argv: string[]
  /** Omitted to model another user's process, whose environment cannot be read. */
  environ?: Record<string, string>
  /** `/proc/<pid>/cgroup` content; a Livecraft scope name inside it makes the process scoped. */
  cgroup?: string
  state?: string
  startTicks?: number
  utimeTicks?: number
  rssKb?: number
}

/** Builds a `/proc`-shaped tree with the files the scan and the kill read. */
async function fakeProc(processes: FakeProcess[]): Promise<string> {
  const procDirectory = await mkdtemp(join(tmpdir(), 'agent-proc '))
  await writeFile(join(procDirectory, 'stat'), `cpu 1 2 3 4\nbtime ${bootSeconds}\n`)
  for (const entry of processes) await writeFakeProcess(procDirectory, entry)
  return procDirectory
}

async function writeFakeProcess(procDirectory: string, entry: FakeProcess): Promise<void> {
  const pidDirectory = join(procDirectory, String(entry.pid))
  await mkdir(pidDirectory, { recursive: true })
  // After the name: state, ppid, pgrp, session, tty, tpgid, flags, four fault counters, utime,
  // stime, cutime, cstime, priority, nice, threads, itrealvalue, then the start time.
  await writeFile(
    join(pidDirectory, 'stat'),
    `${entry.pid} (${entry.name}) ${entry.state ?? 'S'} ${entry.parentPid} ${entry.pid} `
      + `${entry.pid} 0 -1 0 0 0 0 0 ${entry.utimeTicks ?? 100} 0 0 0 20 0 1 0 `
      + `${entry.startTicks ?? 5_000} 0 0\n`,
  )
  await writeFile(
    join(pidDirectory, 'status'),
    `Name:\t${entry.name}\nVmRSS:\t   ${entry.rssKb ?? 10_000} kB\n`,
  )
  await writeFile(join(pidDirectory, 'cmdline'), `${entry.argv.join('\0')}\0`)
  await symlink('/work/project', join(pidDirectory, 'cwd'))
  if (entry.environ) {
    await writeFile(
      join(pidDirectory, 'environ'),
      `${Object.entries(entry.environ).map(([key, value]) => `${key}=${value}`).join('\0')}\0`,
    )
  }
  if (entry.cgroup) await writeFile(join(pidDirectory, 'cgroup'), entry.cgroup)
}

/** A cgroup-shaped `app.slice` holding the given Livecraft scopes and members. */
async function fakeScopes(scopes: Array<{ unit: string; pids: number[] }>): Promise<string> {
  const scopeDirectory = await mkdtemp(join(tmpdir(), 'agent-scopes '))
  for (const scope of scopes) {
    await mkdir(join(scopeDirectory, scope.unit), { recursive: true })
    await writeFile(
      join(scopeDirectory, scope.unit, 'cgroup.procs'),
      `${scope.pids.join('\n')}\n`,
    )
  }
  return scopeDirectory
}

const sessionA = { PATH: '/usr/bin', PI_SESSION_FILE: '/sessions/a.jsonl', PI_SESSION_ID: 'a' }
const sessionB = { PI_SESSION_FILE: '/sessions/b.jsonl', PI_SESSION_ID: 'b' }

test('reads only the session marker out of an environment', () => {
  assert.deepEqual(
    parseSessionMarker('HOME=/h\0SECRET_TOKEN=x\0PI_SESSION_FILE=/s/a.jsonl\0PI_SESSION_ID=a\0'),
    { sessionFile: '/s/a.jsonl', sessionId: 'a' },
  )
  assert.deepEqual(parseSessionMarker('PI_SESSION_ID=b\0'), { sessionId: 'b' })
  assert.equal(parseSessionMarker('HOME=/h\0PI_MODEL=x\0'), null)
  assert.equal(parseSessionMarker('PI_SESSION_FILE=\0'), null)
})

test('lists marked processes with their parent and skips unmarked or unreadable ones', async () => {
  const procDirectory = await fakeProc([
    { pid: 1, parentPid: 0, name: 'systemd', argv: ['/sbin/init'] },
    { pid: 50, parentPid: 1, name: 'pi', argv: ['pi'], environ: { PATH: '/usr/bin' } },
    {
      pid: 100,
      parentPid: 1,
      name: 'npm run dev',
      argv: ['npm run dev'],
      environ: sessionA,
      rssKb: 2_000,
    },
    {
      pid: 101,
      parentPid: 100,
      name: 'node',
      argv: ['/usr/bin/node', 'server.js'],
      environ: sessionA,
    },
    // Another user's process: its environment cannot be read, so it is never matched.
    { pid: 200, parentPid: 1, name: 'sshd', argv: ['sshd'] },
    {
      pid: 300,
      parentPid: 50,
      name: 'bash',
      argv: ['/bin/bash', '-c', 'sleep 30'],
      environ: sessionB,
    },
  ])
  const scan = await scanAgentProcesses({ procDirectory, platform: 'linux', cpuWindowMs: 0 })
  await rm(procDirectory, { force: true, recursive: true })

  assert.equal(scan.sampleError, undefined)
  assert.deepEqual(scan.processes.map((record) => record.pid).sort((a, b) => a - b), [
    100,
    101,
    300,
  ])
  const byPid = new Map(scan.processes.map((record) => [record.pid, record]))
  assert.equal(byPid.get(100)?.parentName, 'systemd')
  assert.equal(byPid.get(100)?.rssBytes, 2_000 * 1_024)
  assert.equal(byPid.get(100)?.startedAt, (bootSeconds + 50) * 1_000)
  assert.equal(byPid.get(100)?.cwd, '/work/project')
  // A listed parent needs no name; the Pi process running a command is named.
  assert.equal(byPid.get(101)?.parentName, undefined)
  assert.equal(byPid.get(300)?.parentName, 'pi')
  assert.equal(byPid.get(300)?.sessionFile, '/sessions/b.jsonl')
  assert.equal(byPid.get(101)?.command, '/usr/bin/node server.js')
  assert.equal(byPid.get(101)?.cpuPercent, undefined)
})

test('reports a platform without /proc instead of an empty success', async () => {
  const scan = await scanAgentProcesses({ platform: 'darwin' })
  assert.deepEqual(scan.processes, [])
  assert.match(scan.sampleError ?? '', /\/proc/)
})

const scopeA = 'livecraft-01a26b4b-ce54-70bc-84f9-a44fdd9d41bf-abcd1234.scope'
const scopeA2 = 'livecraft-01a26b4b-ce54-70bc-84f9-a44fdd9d41bf-ffff0001.scope'
const scopeB = 'livecraft-0df43110-2791-42e6-b522-7cc6590bcbb4-abcd5678.scope'
const inScope = (unit: string) =>
  `0::/user.slice/user-1000.slice/user@1000.service/app.slice/${unit}\n`

test('lists scope members the marker misses under the scope\'s session, once each', async (t) => {
  const procDirectory = await fakeProc([
    { pid: 1, parentPid: 0, name: 'systemd', argv: ['/sbin/init'] },
    // Pi itself never carries the marker; the scope still holds it.
    { pid: 50, parentPid: 1, name: 'pi', argv: ['pi', '--mode', 'rpc'], cgroup: inScope(scopeA) },
    {
      pid: 100,
      parentPid: 1,
      name: 'npm run dev',
      argv: ['npm run dev'],
      environ: sessionA,
      cgroup: inScope(scopeA),
    },
    // A daemon that cleared its environment: unreadable `environ`, so the walk never finds it.
    {
      pid: 110,
      parentPid: 1,
      name: 'cliDaemon.js',
      argv: ['node', 'cliDaemon.js', 'x'],
      cgroup: inScope(scopeA),
    },
    { pid: 111, parentPid: 110, name: 'chrome', argv: ['chrome'], cgroup: inScope(scopeA) },
    { pid: 300, parentPid: 50, name: 'bash', argv: ['bash', '-c', 'sleep 30'], environ: sessionB },
  ])
  const scopeDirectory = await fakeScopes([
    { unit: scopeA, pids: [50, 100, 110, 111] },
    { unit: scopeB, pids: [300] },
    { unit: 'app-com.google.Chrome-1845399.scope', pids: [999] },
  ])
  t.after(() => {
    void rm(procDirectory, { force: true, recursive: true })
    void rm(scopeDirectory, { force: true, recursive: true })
  })

  const scan = await scanAgentProcesses({
    procDirectory,
    scopeDirectory,
    platform: 'linux',
    cpuWindowMs: 0,
  })
  assert.equal(scan.sampleError, undefined)
  assert.deepEqual(scan.processes.map((record) => record.pid).sort((a, b) => a - b), [
    50,
    100,
    110,
    111,
    300,
  ])
  const byPid = new Map(scan.processes.map((record) => [record.pid, record]))
  assert.equal(byPid.get(50)?.sessionId, '01a26b4b-ce54-70bc-84f9-a44fdd9d41bf')
  assert.equal(byPid.get(50)?.sessionFile, undefined)
  assert.equal(byPid.get(50)?.scope, scopeA, 'every member carries its scope')
  assert.equal(byPid.get(110)?.sessionId, '01a26b4b-ce54-70bc-84f9-a44fdd9d41bf')
  assert.equal(byPid.get(110)?.scope, scopeA)
  assert.equal(byPid.get(100)?.scope, scopeA, 'a marked member too')
  assert.equal(byPid.get(300)?.scope, scopeB)
  assert.equal(byPid.get(110)?.parentName, 'systemd')
  assert.equal(byPid.get(111)?.parentName, undefined, 'a listed parent needs no name')
  assert.equal(byPid.get(110)?.command, 'node cliDaemon.js x')
  assert.equal(byPid.get(111)?.command, 'chrome')
  // The marker keeps precedence: it names the session that ran the command, which is what
  // makes pool reuse correct.
  assert.equal(byPid.get(100)?.sessionFile, '/sessions/a.jsonl')
  assert.equal(byPid.get(300)?.sessionFile, '/sessions/b.jsonl')

  // Without the unified hierarchy the scan is exactly the marker walk.
  const plain = await scanAgentProcesses({
    procDirectory,
    scopeDirectory: join(scopeDirectory, 'absent'),
    platform: 'linux',
    cpuWindowMs: 0,
  })
  assert.deepEqual(plain.processes.map((record) => record.pid), [100, 300])
})

test('ends everything a session\'s scopes hold, never a live Pi process or Livecraft itself', async (t) => {
  const procDirectory = await fakeProc([
    { pid: 1, parentPid: 0, name: 'systemd', argv: ['/sbin/init'] },
    // Livecraft: the manager (40) owns a Pi process (41); the backend (60) serves the request.
    { pid: 40, parentPid: 1, name: 'node', argv: ['node', 'server/manager.ts'] },
    { pid: 41, parentPid: 40, name: 'pi', argv: ['pi'], cgroup: inScope(scopeA) },
    { pid: 59, parentPid: 1, name: 'npm', argv: ['npm run dev'] },
    { pid: 60, parentPid: 59, name: 'node', argv: ['node', 'server/backend.ts'] },
    {
      pid: 110,
      parentPid: 1,
      name: 'cliDaemon.js',
      argv: ['node', 'cliDaemon.js'],
      cgroup: inScope(scopeA),
    },
    { pid: 111, parentPid: 110, name: 'chrome', argv: ['chrome'], cgroup: inScope(scopeA) },
    {
      pid: 112,
      parentPid: 111,
      name: 'chrome',
      argv: ['chrome --type=renderer'],
      cgroup: inScope(scopeA),
    },
    // A leftover from an earlier process of the same session, in its own scope.
    {
      pid: 120,
      parentPid: 1,
      name: 'npm run dev',
      argv: ['npm run dev'],
      cgroup: inScope(scopeA2),
    },
    // A kept subagent run's browser, outside any scope but carrying the session marker.
    {
      pid: 310,
      parentPid: 1,
      name: 'cliDaemon.js',
      argv: ['node', 'cliDaemon.js'],
      environ: { PI_SESSION_ID: '01a26b4b-ce54-70bc-84f9-a44fdd9d41bf' },
    },
    // Another session's scope is untouched.
    {
      pid: 300,
      parentPid: 1,
      name: 'bash',
      argv: ['bash'],
      environ: sessionB,
      cgroup: inScope(scopeB),
    },
  ])
  const scopeDirectory = await fakeScopes([
    { unit: scopeA, pids: [41, 110, 111, 112] },
    { unit: scopeA2, pids: [120] },
    { unit: scopeB, pids: [300] },
  ])
  t.after(() => {
    void rm(procDirectory, { force: true, recursive: true })
    void rm(scopeDirectory, { force: true, recursive: true })
  })
  const signals: Array<[number, string]> = []
  /** Records every signal; every process obeys SIGTERM except the stubborn renderer (112). */
  const signal = (pid: number, signal: NodeJS.Signals): void => {
    signals.push([pid, signal])
    if (pid !== 112 || signal === 'SIGKILL') {
      void rm(join(procDirectory, String(pid)), { force: true, recursive: true })
    }
  }
  const options = {
    selfPid: 60,
    runtimePids: [40],
    piPids: [41],
    procDirectory,
    scopeDirectory,
    terminateGraceMs: 200,
    killGraceMs: 200,
    signal,
  }

  const ended = await killSessionProcesses(
    { sessionId: '01a26b4b-ce54-70bc-84f9-a44fdd9d41bf' },
    options,
  )
  assert.ok(ended.ok)
  assert.deepEqual(ended.result, {
    signalled: [110, 111, 112, 120, 310],
    ended: [110, 111, 112, 120, 310],
    survived: [],
  })
  assert.deepEqual(signals, [
    [110, 'SIGTERM'],
    [111, 'SIGTERM'],
    [112, 'SIGTERM'],
    [120, 'SIGTERM'],
    [310, 'SIGTERM'],
    [112, 'SIGKILL'],
  ])

  const none = await killSessionProcesses(
    { sessionId: '00000000-0000-0000-0000-000000000000' },
    options,
  )
  assert.deepEqual(none.ok ? null : none.status, 404)
  assert.ok(existsSync(join(procDirectory, '300')), 'another session\'s process stays')

  // A session without any scope still ends its marked processes.
  const marked = await fakeProc([
    {
      pid: 310,
      parentPid: 1,
      name: 'cliDaemon.js',
      argv: ['node', 'cliDaemon.js'],
      environ: sessionB,
    },
    { pid: 311, parentPid: 310, name: 'chrome', argv: ['chrome'] },
  ])
  signals.length = 0
  const outside = await killSessionProcesses(
    { sessionId: 'b' },
    {
      ...options,
      procDirectory: marked,
      scopeDirectory: join(scopeDirectory, 'absent'),
      signal: (pid, sent) => {
        signals.push([pid, sent])
        void rm(join(marked, String(pid)), { force: true, recursive: true })
      },
    },
  )
  assert.deepEqual(
    outside.ok ? outside.result : outside,
    { signalled: [310, 311], ended: [310, 311], survived: [] },
    'the marker reaches what no scope holds, and what it started goes with it',
  )
  await rm(marked, { force: true, recursive: true })

  // One scoped process without a marker can be ended on its own, as a tree.
  const scoped = await fakeProc([
    {
      pid: 110,
      parentPid: 1,
      name: 'cliDaemon.js',
      argv: ['node', 'cliDaemon.js'],
      cgroup: inScope(scopeA),
    },
    { pid: 111, parentPid: 110, name: 'chrome', argv: ['chrome'] },
  ])
  signals.length = 0
  const tree = await killAgentProcessTree({ pid: 110, startTicks: 5_000 }, {
    ...options,
    procDirectory: scoped,
    signal: (pid, sent) => {
      signals.push([pid, sent])
      void rm(join(scoped, String(pid)), { force: true, recursive: true })
    },
  })
  assert.ok(tree.ok)
  assert.deepEqual(tree.result, { signalled: [110, 111], ended: [110, 111], survived: [] })
  await rm(scoped, { force: true, recursive: true })
})

function record(overrides: Partial<AgentProcessRecord> & { pid: number }): AgentProcessRecord {
  return {
    parentPid: 1,
    startTicks: overrides.pid,
    startedAt: 0,
    state: 'S',
    name: 'node',
    command: 'node',
    sessionFile: '/sessions/a.jsonl',
    rssBytes: 1_000,
    cpuSeconds: 1,
    cpuPercent: 0,
    ...overrides,
  }
}

test('groups by session and nests trees, splitting where the session changes', () => {
  const groups = groupAgentProcesses({
    processes: [
      record({ pid: 10, parentName: 'systemd', command: '/bin/bash -c npm run dev &' }),
      record({ pid: 11, parentPid: 10, rssBytes: 5_000, cpuPercent: 60 }),
      record({ pid: 12, parentPid: 11 }),
      // Started by session A's process tree, but by another session's bash tool.
      record({ pid: 20, parentPid: 11, sessionFile: '/sessions/b.jsonl', parentName: undefined }),
      record({ pid: 30, parentPid: 999, parentName: 'pi', sessionFile: '/sessions/b.jsonl' }),
    ],
    sessions: [
      {
        id: 'a',
        cwd: '/work/a',
        name: 'Build the website',
        sessionPath: '/sessions/a.jsonl',
        updatedAt: 0,
      },
    ],
  })

  assert.deepEqual(groups.map((group) => group.title), ['Build the website', 'b'])
  const [first, second] = groups
  assert.equal(first?.cwd, '/work/a')
  assert.deepEqual(
    first?.trees[0]?.members.map(({ depth, record }) => [record.pid, depth]),
    [[10, 0], [11, 1], [12, 2]],
  )
  assert.equal(first?.trees[0]?.orphaned, true)
  assert.equal(first?.trees[0]?.rssBytes, 7_000)
  assert.equal(first?.trees[0]?.cpuPercent, 60)
  assert.deepEqual(second?.trees.map((tree) => tree.root.pid).sort(), [20, 30])
  assert.equal(second?.trees.find((tree) => tree.root.pid === 30)?.orphaned, false)
  assert.deepEqual(summarizeAgentProcesses(groups), {
    processes: 5,
    trees: 3,
    sessions: 2,
    orphanedTrees: 1,
    rssBytes: 9_000,
    cpuPercent: 60,
  })
})

test('drops the Pi process from the scan and files unmarked scope members under the session it serves now', () => {
  // The Pi process (50) was started for session `a`, so its scope is named for `a`; the pool has
  // since moved it to session `b`. The daemon (51) and the Chrome helper under it (53) cleared
  // their environments and are known only through the scope; the bash command (52) carries the
  // marker of the session that ran it.
  const reused = record({
    pid: 50,
    parentPid: 1,
    name: 'pi',
    command: 'pi',
    sessionFile: undefined,
    sessionId: 'a',
    scope: 'scope-a1',
  })
  const daemon = record({
    pid: 51,
    parentPid: 50,
    name: 'cliDaemon.js',
    sessionFile: undefined,
    sessionId: 'a',
    scope: 'scope-a1',
  })
  const helper = record({
    pid: 53,
    parentPid: 51,
    name: 'chrome',
    sessionFile: undefined,
    sessionId: 'a',
    scope: 'scope-a1',
  })
  const command = record({
    pid: 52,
    parentPid: 50,
    name: 'bash',
    sessionFile: '/sessions/b.jsonl',
    sessionId: 'b',
    scope: 'scope-a1',
  })
  const live = [{ pid: 50, sessionId: 'b', sessionPath: '/sessions/b.jsonl' }]
  const groups = groupAgentProcesses(
    { processes: [reused, daemon, helper, command], sessions: [] },
    live,
  )
  assert.deepEqual(groups.map((group) => group.key), ['file:/sessions/b.jsonl'], 'one session')
  assert.deepEqual(
    groups[0]?.trees.map((tree) => tree.root.pid),
    [51, 52],
    'the Pi process is not a tree',
  )
  assert.deepEqual(
    groups[0]?.trees[0]?.members.map(({ record: member }) => member.pid),
    [51, 53],
    'the helper nests under its re-attributed parent',
  )
  assert.equal(
    groups[0]?.trees[0]?.root.sessionFile,
    '/sessions/b.jsonl',
    'the daemon follows the Pi process',
  )
  assert.equal(groups[0]?.processCount, 3)

  // An MCP server Pi started itself has no marker either; with the session file from the live
  // Pi process its group meets the session row instead of a second, leftover one.
  const mcp = record({
    pid: 61,
    parentPid: 60,
    name: 'dotnet',
    sessionFile: undefined,
    sessionId: 'c',
    scope: 'scope-c1',
  })
  const same = groupAgentProcesses(
    { processes: [{ ...reused, pid: 60, sessionId: 'c', scope: 'scope-c1' }, mcp], sessions: [] },
    [{ pid: 60, sessionId: 'c', sessionPath: '/sessions/c.jsonl' }],
  )
  assert.deepEqual(same.map((group) => group.key), ['file:/sessions/c.jsonl'])
  assert.equal(same[0]?.trees[0]?.root.sessionFile, '/sessions/c.jsonl')

  // Without the inventory nothing is dropped or moved, so a scope whose Pi process is gone
  // keeps the session it was named for.
  const plain = groupAgentProcesses({ processes: [reused, daemon, helper, command], sessions: [] })
  assert.deepEqual(plain.flatMap((group) => group.trees.map((tree) => tree.root.pid)), [50, 52])
  assert.deepEqual(plain.map((group) => group.key), ['id:a', 'file:/sessions/b.jsonl'])
})

test('shows the script a shell wraps and shortens interpreter paths', () => {
  assert.equal(
    displayCommand(record({ pid: 1, command: '/bin/bash -c cd /x && npm run dev' })),
    'npm run dev',
  )
  assert.equal(
    displayCommand(record({ pid: 1, command: '/bin/bash -c cd "/a b" && sleep 1 &' })),
    'sleep 1 &',
  )
  assert.equal(
    displayCommand(record({ pid: 1, command: '/usr/bin/node-22 /srv/app/server.js --port 1' })),
    'node-22 …/server.js --port 1',
  )
  assert.equal(displayCommand(record({ pid: 1, command: 'sleep 900' })), 'sleep 900')
})

test('kills a marked tree but never a reused pid, an unmarked one, or Livecraft itself', async () => {
  const procDirectory = await fakeProc([
    { pid: 1, parentPid: 0, name: 'systemd', argv: ['/sbin/init'] },
    // Livecraft: the manager (40) owns a Pi process (41); the backend (60) serves the request.
    { pid: 40, parentPid: 1, name: 'node', argv: ['node', 'server/manager.ts'], environ: sessionA },
    { pid: 41, parentPid: 40, name: 'pi', argv: ['pi'], environ: sessionA },
    { pid: 59, parentPid: 1, name: 'npm', argv: ['npm run dev'], environ: sessionA },
    { pid: 60, parentPid: 59, name: 'node', argv: ['node', 'server/backend.ts'] },
    { pid: 100, parentPid: 1, name: 'npm', argv: ['npm', 'start'], environ: sessionA },
    { pid: 101, parentPid: 100, name: 'node', argv: ['node', 'a.js'], environ: sessionA },
    { pid: 102, parentPid: 101, name: 'esbuild', argv: ['esbuild'], environ: {} },
    { pid: 103, parentPid: 1, name: 'node', argv: ['node', 'b.js'], environ: sessionA },
    { pid: 104, parentPid: 1, name: 'vim', argv: ['vim'], environ: {} },
  ])
  const signals: Array<[number, string]> = []
  const options = {
    selfPid: 60,
    runtimePids: [40],
    procDirectory,
    terminateGraceMs: 200,
    killGraceMs: 200,
    signal: (pid: number, signal: NodeJS.Signals) => {
      signals.push([pid, signal])
      // Every process obeys SIGTERM except the stubborn esbuild, which needs SIGKILL.
      if (pid !== 102 || signal === 'SIGKILL') {
        void rm(join(procDirectory, String(pid)), { force: true, recursive: true })
      }
    },
  }

  const reused = await killAgentProcessTree({ pid: 100, startTicks: 1 }, options)
  assert.deepEqual(reused.ok ? null : reused.status, 404)
  const unmarked = await killAgentProcessTree({ pid: 104, startTicks: 5_000 }, options)
  assert.deepEqual(unmarked.ok ? null : unmarked.status, 409)
  const manager = await killAgentProcessTree({ pid: 40, startTicks: 5_000 }, options)
  assert.deepEqual(manager.ok ? null : manager.status, 409)
  const managedPi = await killAgentProcessTree({ pid: 41, startTicks: 5_000 }, options)
  assert.deepEqual(managedPi.ok ? null : managedPi.status, 409)
  const backendAncestor = await killAgentProcessTree({ pid: 59, startTicks: 5_000 }, options)
  assert.deepEqual(backendAncestor.ok ? null : backendAncestor.status, 409)
  assert.deepEqual(signals, [])

  const killed = await killAgentProcessTree({ pid: 100, startTicks: 5_000 }, options)
  await rm(procDirectory, { force: true, recursive: true })
  assert.ok(killed.ok)
  assert.deepEqual(killed.result, {
    signalled: [100, 101, 102],
    ended: [100, 101, 102],
    survived: [],
  })
  assert.deepEqual(signals, [
    [100, 'SIGTERM'],
    [101, 'SIGTERM'],
    [102, 'SIGTERM'],
    [102, 'SIGKILL'],
  ])
})

test(
  'finds and kills a real background process that kept the marker after its shell exited',
  { skip: process.platform !== 'linux' },
  async () => {
    const marker = `/tmp/agent-processes-test-${process.pid}-${Date.now()}.jsonl`
    // Like Pi's bash tool: a detached shell starts a background job and exits at once.
    const shell = spawn('/bin/sh', ['-c', 'sleep 60 & echo $!'], {
      detached: true,
      env: { ...process.env, PI_SESSION_FILE: marker },
      stdio: ['ignore', 'pipe', 'ignore'],
    })
    const sleepPid = await new Promise<number>((resolve) => {
      shell.stdout.once('data', (chunk: Buffer) => resolve(Number(String(chunk).trim())))
    })
    try {
      const scan = await scanAgentProcesses({ cpuWindowMs: 0 })
      const found = scan.processes.find((candidate) => candidate.pid === sleepPid)
      assert.ok(found)
      assert.equal(found.sessionFile, marker)
      assert.equal(found.name, 'sleep')

      const outcome = await killAgentProcessTree(
        { pid: sleepPid, startTicks: found.startTicks },
        { selfPid: process.pid, runtimePids: [] },
      )
      assert.ok(outcome.ok)
      assert.deepEqual(outcome.result.ended, [sleepPid])
    } finally {
      try {
        process.kill(sleepPid, 'SIGKILL')
      } catch {
        // Already ended by the test.
      }
    }
  },
)
