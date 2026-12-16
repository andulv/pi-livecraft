import assert from 'node:assert/strict'
import test from 'node:test'
import type {
  AgentProcessRecord,
  AgentProcessScan,
  BrowserWorkspaceSessions,
  PiProcessRecord,
  PiProcessSnapshot,
} from '../shared/types.ts'
import {
  clampScanSeconds,
  defaultScanSeconds,
  maxScanSeconds,
  readAutoRefresh,
  readScanSeconds,
} from '../src/features/processes/panel-controls.ts'
import {
  cpuPercentFromDelta,
  flattenProcessRows,
  groupProcessPanel,
  matchesQuery,
  sortProcessRows,
  summarizeProcessPanel,
} from '../src/features/processes/process-tree.ts'

const now = 1_700_000_000_000
const livecraftRoot = '/home/dev/livecraft'
const projectRoot = '/home/dev/project'
const sessionFile = '/home/dev/.pi/sessions/2026-10-27T17-28-41_9403.jsonl'

function piProcess(overrides: Partial<PiProcessRecord> = {}): PiProcessRecord {
  return {
    pid: 9403,
    startedAt: now - 60_000,
    sessionId: '9403',
    sessionName: 'Investigate slow startup',
    cwd: projectRoot,
    sessionPath: sessionFile,
    status: 'idle',
    switching: false,
    inFlightRequests: 0,
    pendingUiRequests: 0,
    bufferedEvents: 0,
    idleSince: now - 30_000,
    switches: 0,
    rpcTotals: [{ command: 'get_state', count: 2, totalMs: 20, maxMs: 15 }],
    rssBytes: 300 * 1024 ** 2,
    cpuSeconds: 12,
    ...overrides,
  }
}

function agentProcess(overrides: Partial<AgentProcessRecord> = {}): AgentProcessRecord {
  return {
    pid: 9500,
    parentPid: 9403,
    startTicks: 1_000,
    startedAt: now - 40_000,
    state: 'S',
    name: 'node',
    command: 'bash -c cd /home/dev/project && npm run dev',
    cwd: projectRoot,
    sessionFile,
    sessionId: '9403',
    rssBytes: 120 * 1024 ** 2,
    cpuSeconds: 4,
    cpuPercent: 20,
    parentName: 'node-22',
    ...overrides,
  }
}

const snapshot: PiProcessSnapshot = {
  sampledAt: now,
  processes: [
    piProcess(),
    piProcess({
      pid: 9404,
      sessionId: 'other',
      sessionName: 'Fix the flaky test',
      cwd: livecraftRoot,
      sessionPath: '/home/dev/.pi/sessions/other.jsonl',
      status: 'running',
      rssBytes: 700 * 1024 ** 2,
      cpuSeconds: 90,
    }),
  ],
  children: [{
    pid: 9600,
    startedAt: now - 5_000,
    cwd: projectRoot,
    kind: 'unattached',
    rssBytes: 2_048,
  }],
  spawned: 3,
  reused: 1,
  closed: 0,
  livecraft: [{
    pid: 100,
    parentPid: 99,
    role: 'manager',
    startedAt: now - 90_000,
    executable: '/usr/bin/node-22',
    entry: '/home/dev/livecraft/server/manager.ts',
    cwd: '/home/dev/livecraft',
    rssBytes: 60 * 1024 ** 2,
    cpuSeconds: 4,
  }],
  managerRuntime: { state: 'current', canRestart: false },
}

const scan: AgentProcessScan = {
  sampledAt: now - 1_000,
  durationMs: 1_100,
  cpuWindowMs: 1_000,
  processes: [
    agentProcess(),
    agentProcess({
      pid: 9501,
      parentPid: 9500,
      name: 'esbuild',
      rssBytes: 40 * 1024 ** 2,
      cpuPercent: 0,
    }),
    agentProcess({
      pid: 9700,
      parentPid: 1,
      parentName: 'systemd',
      name: 'chrome',
      command: '/usr/bin/chrome --type=renderer',
      sessionFile: '/home/dev/.pi/sessions/leftover.jsonl',
      sessionId: 'leftover',
      cwd: projectRoot,
      rssBytes: 50 * 1024 ** 2,
      cpuSeconds: 1,
      cpuPercent: 0,
    }),
  ],
  sessions: [],
}

const browsers: BrowserWorkspaceSessions[] = [
  { workspacePath: projectRoot, sessions: [{ id: 'b1', name: 'investigate-slow-startup' }] },
  { workspacePath: '/home/dev/quiet', sessions: [{ id: 'b2', name: 'quiet-session' }] },
]

test('browser groups do not wait for Pi or expose ambiguous scan PIDs before the snapshot', () => {
  const groups = groupProcessPanel({
    browsers,
    piCpuPercent: new Map(),
    scan,
    snapshot: null,
    workspacePath: projectRoot,
  })
  assert.equal(groups.workspaces.length, 2)
  assert.deepEqual(groups.workspaces[0].browsers, browsers[0].sessions)
  assert.ok(groups.workspaces.every(group => !group.sessions.length && !group.children.length))
  assert.deepEqual(groups.livecraft.records, [])
})

test('a Pi session carries its own process and the processes it launched', () => {
  const groups = groupProcessPanel({
    browsers,
    piCpuPercent: new Map([['file:' + sessionFile, 30]]),
    scan,
    snapshot,
    workspacePath: projectRoot,
  })
  const project = groups.workspaces.find((group) => group.cwd === projectRoot)
  assert.ok(project)
  assert.equal(project.current, true)
  assert.equal(
    project.sessions.length,
    2,
    'the live session and the leftover one share the workspace',
  )
  const session = project.sessions[0]
  assert.equal(session.piProcess?.pid, 9403)
  assert.equal(session.subprocessCount, 2, 'the dev server and its child count once each')
  assert.equal(session.rssBytes, (300 + 120 + 40) * 1024 ** 2)
  assert.equal(session.cpuPercent, 30 + 20, 'Pi CPU and subprocess CPU add up')
  assert.equal(
    project.processCount,
    1 + 2 + 1 + 1,
    'Pi process, its tree, the leftover tree, and the unclaimed child',
  )
  assert.equal(project.browsers.length, 1)
  assert.deepEqual(session.trees[0].members.map((member) => member.record.pid), [9500, 9501])
})

test('a session that outlived its Pi process stays visible with what it left behind', () => {
  const groups = groupProcessPanel({
    browsers: [],
    piCpuPercent: new Map(),
    scan,
    snapshot,
    workspacePath: projectRoot,
  })
  const totals = summarizeProcessPanel(groups)
  assert.equal(totals.sessionsWithoutProcess, 1)
  assert.equal(totals.trees, 2, 'one tree per session that launched something')
  assert.equal(totals.orphanedTrees, 1, 'the tree adopted by systemd is flagged')
  const leftovers = groups
    .workspaces
    .flatMap((group) => group.sessions)
    .find((session) => session.piProcess === undefined)
  assert.equal(leftovers?.title, 'leftover')
  assert.equal(leftovers?.subprocessCount, 1)
})

test('a workspace with only a browser still shows, and totals count every kind', () => {
  const groups = groupProcessPanel({
    browsers,
    piCpuPercent: new Map(),
    scan,
    snapshot,
    workspacePath: projectRoot,
  })
  const quiet = groups.workspaces.find((group) => group.cwd === '/home/dev/quiet')
  assert.ok(quiet, 'a browser session is a session the panel must show')
  assert.equal(quiet.browsers.length, 1)
  assert.equal(quiet.processCount, 0)
  const totals = summarizeProcessPanel(groups)
  assert.equal(totals.pi, 2)
  assert.equal(totals.agent, 3)
  assert.equal(totals.children, 1)
  assert.equal(totals.browsers, 2)
  assert.equal(totals.unattached, 1)
  assert.equal(totals.trees, 2)
  assert.equal(
    totals.rssBytes,
    (300 + 700) * 1024 ** 2 + (120 + 40 + 50) * 1024 ** 2 + 2_048,
  )
  assert.equal(totals.largest?.name, 'Fix the flaky test')
  // Livecraft's own runtime keeps its own sums and never joins the totals below its section.
  assert.equal(groups.livecraft.records.length, 1)
  assert.equal(groups.livecraft.rssBytes, 60 * 1024 ** 2)
})

test('the flat grid sorts by cost and keeps unmeasurable rows last', () => {
  const rows = flattenProcessRows(snapshot, scan, new Map([['file:' + sessionFile, 30]]))
  assert.equal(rows.length, 2 + 3 + 1)
  assert.ok(
    rows.every((row) => row.pid !== 100),
    'the Livecraft manager belongs to its own section, not the process list',
  )
  const byMemory = sortProcessRows(rows, 'rss', 'desc')
  assert.equal(byMemory[0].pid, 9404)
  assert.equal(byMemory.at(-1)?.cpuPercent, undefined, 'rows without a reading sink')
  const byCpu = sortProcessRows(rows, 'cpuNow', 'desc')
  assert.equal(byCpu[0].pid, 9403)
  assert.ok(
    byCpu.slice(0, 3).every((row) => row.cpuPercent !== undefined),
    'unmeasured rows never outrank a measured one',
  )
  const byUptime = sortProcessRows(rows, 'uptime', 'desc')
  assert.equal(byUptime[0].pid, 9403, 'the oldest Pi process runs longest')
})

test('the flat grid lists a Pi process once and files unmarked scope members under the live session', () => {
  const scoped: AgentProcessScan = {
    ...scan,
    processes: [
      // The scan lists the Pi process itself as a member of its own scope, without a marker.
      agentProcess({
        pid: 9403,
        parentPid: 1,
        name: 'pi',
        command: 'pi',
        sessionFile: undefined,
        sessionId: 'old',
        parentName: undefined,
        scope: 'scope-1',
      }),
      // An MCP server Pi started itself: no marker, known through the scope, which an earlier
      // session of the same process named.
      agentProcess({
        pid: 9800,
        parentPid: 9403,
        name: 'dotnet',
        command: 'dotnet run',
        sessionFile: undefined,
        sessionId: 'old',
        parentName: undefined,
        scope: 'scope-1',
      }),
      ...scan.processes,
    ],
  }
  const rows = flattenProcessRows(snapshot, scoped, new Map())
  const piRow = rows.find((row) => row.kind === 'pi' && row.pid === 9403)
  assert.equal(
    rows.filter((row) => row.pid === 9403).length,
    1,
    'the inventory row is the only one',
  )
  assert.equal(
    rows.find((row) => row.pid === 9800)?.session,
    piRow?.session,
    'the MCP server sits under the session its Pi process serves now',
  )
  assert.equal(rows.length, 2 + 3 + 1 + 1, 'one row per remaining process')
})

test('a Pi process CPU share needs the same pid in both samples', () => {
  assert.equal(
    cpuPercentFromDelta(
      { at: now - 5_000, cpuSeconds: 1, pid: 9403 },
      { at: now, cpuSeconds: 3.5, pid: 9403 },
    ),
    50,
  )
  assert.equal(cpuPercentFromDelta(undefined, { at: now, cpuSeconds: 3.5, pid: 9403 }), undefined)
  assert.equal(
    cpuPercentFromDelta({ at: now - 5_000, cpuSeconds: 1, pid: 1 }, {
      at: now,
      cpuSeconds: 4,
      pid: 2,
    }),
    undefined,
    'a reused pid is not the same process',
  )
  assert.equal(
    cpuPercentFromDelta({ at: now, cpuSeconds: 1, pid: 9403 }, {
      at: now,
      cpuSeconds: 2,
      pid: 9403,
    }),
    undefined,
  )
})

test('the filter finds a row by command, session, or pid', () => {
  assert.ok(matchesQuery('npm run dev', ['bash -c cd /home/dev/project && npm run dev']))
  assert.ok(matchesQuery('9403', [9403]))
  assert.ok(!matchesQuery('chrome', ['node', '9403']))
  assert.ok(matchesQuery('   ', ['anything']))
})

test('the refresh cadence stays usable and survives a blank input', () => {
  assert.equal(defaultScanSeconds, 5)
  assert.equal(clampScanSeconds(0), 1)
  assert.equal(clampScanSeconds(4.6), 5)
  assert.equal(clampScanSeconds(9_000), maxScanSeconds)
  assert.equal(clampScanSeconds(Number.NaN), defaultScanSeconds)
  assert.equal(readScanSeconds(null), defaultScanSeconds)
  assert.equal(readScanSeconds('15'), 15)
  assert.equal(readScanSeconds('nope'), defaultScanSeconds)
  assert.equal(readAutoRefresh(null), true)
  assert.equal(readAutoRefresh('0'), false)
  assert.equal(readAutoRefresh('1'), true)
})
