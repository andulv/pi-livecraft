import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import {
  appLogClientEntryCap,
  AppLog,
  parsePreviousRun,
} from '../server/features/app-log/app-log.ts'

test('parsePreviousRun reports a clean exit shutdown', () => {
  const previous = parsePreviousRun(
    '{"t":1,"kind":"boot"}\n{"t":2,"kind":"shutdown","reason":"exit","uptimeMs":42000}\n',
  )
  assert.deepEqual(previous, { uptimeMs: 42000, clean: true })
})

test('parsePreviousRun treats a crash marker and torn lines as unclean', () => {
  assert.deepEqual(
    parsePreviousRun('{"t":1,"kind":"shutdown","reason":"crash","uptimeMs":10}\n'),
    { uptimeMs: 10, clean: false },
  )
  assert.equal(parsePreviousRun('{"t":1,"kind":"snapshot","mode":"full"}\n'), undefined)
  assert.equal(parsePreviousRun('{"torn":'), undefined)
  assert.equal(parsePreviousRun(''), undefined)
})

test('boot reads the previous run, and the log survives a restart', () => {
  const path = join(mkdtempSync(join(tmpdir(), 'app-log-')), 'app.log')
  const first = new AppLog(path)
  first.boot(111)
  first.shutdown('exit')

  const second = new AppLog(path)
  second.boot(222)
  const lines = readFileSync(path, 'utf8').trim().split('\n').map((line) => JSON.parse(line))

  assert.equal(lines.length, 3)
  assert.equal(lines[0].kind, 'boot')
  assert.equal(lines[0].pid, 111)
  assert.equal(lines[0].previousRun, 'unknown')
  assert.deepEqual(lines[1], {
    t: lines[1].t,
    kind: 'shutdown',
    reason: 'exit',
    uptimeMs: lines[1].uptimeMs,
  })
  assert.equal(lines[2].kind, 'boot')
  assert.deepEqual(lines[2].previousRun, { uptimeMs: lines[1].uptimeMs, clean: true })
})

test('shutdown writes once even when both the crash handler and exit fire', () => {
  const path = join(mkdtempSync(join(tmpdir(), 'app-log-')), 'app.log')
  const log = new AppLog(path)
  log.boot(1)
  log.shutdown('crash')
  log.shutdown('exit')
  const lines = readFileSync(path, 'utf8').trim().split('\n').map((line) => JSON.parse(line))

  assert.equal(lines.filter((line) => line.kind === 'shutdown').length, 1)
  assert.equal(lines.at(-1).reason, 'crash')
})

test('slow snapshots retain their content-free stage breakdown', () => {
  const path = join(mkdtempSync(join(tmpdir(), 'app-log-')), 'app.log')
  const log = new AppLog(path)
  log.slowSnapshot({
    mode: 'delta',
    rpcMs: 1200,
    buildMs: 2,
    templatesMs: 0.03,
    totalMs: 1205,
    bytes: 226_000,
    rpcWaitMs: { state: 300, entries: 1190, thinking: 4 },
    sameSessionInFlight: 2,
    totalInFlight: 4,
  })

  const line = JSON.parse(readFileSync(path, 'utf8').trim())
  assert.deepEqual(line, {
    t: line.t,
    kind: 'slow-snapshot',
    mode: 'delta',
    rpcMs: 1200,
    buildMs: 2,
    templatesMs: 0.03,
    totalMs: 1205,
    bytes: 226_000,
    rpcWaitMs: { state: 300, entries: 1190, thinking: 4 },
    sameSessionInFlight: 2,
    totalInFlight: 4,
  })
})

test('failed snapshots report the first failing RPC without session content', () => {
  const path = join(mkdtempSync(join(tmpdir(), 'app-log-')), 'app.log')
  new AppLog(path).snapshotFailure('entries', 1200, 3)
  const line = JSON.parse(readFileSync(path, 'utf8').trim())
  assert.deepEqual(line, {
    t: line.t,
    kind: 'snapshot-failure',
    rpc: 'entries',
    durationMs: 1200,
    sameSessionInFlight: 3,
  })
})

test('a busy fleet of tabs cannot spend the backend fault reserve on routine metrics', () => {
  const path = join(mkdtempSync(join(tmpdir(), 'app-log-')), 'app.log')
  const log = new AppLog(path, () => 0)
  for (let i = 0; i < appLogClientEntryCap; i++) {
    log.client({ source: 'client-performance', message: 'metrics' })
  }
  assert.equal(log.client({ source: 'client-performance', message: 'overflow' }), false)
  assert.equal(log.client({ source: 'unhandled-rejection', message: 'fault' }), true)
})

test('client entries are capped per minute with a single marker', () => {
  const path = join(mkdtempSync(join(tmpdir(), 'app-log-')), 'app.log')
  const log = new AppLog(path)
  log.boot(1)
  for (let index = 0; index < appLogClientEntryCap; index += 1) {
    assert.equal(log.client({ source: 'window-error', message: `boom ${index}` }), true)
  }
  assert.equal(log.client({ source: 'window-error', message: 'beyond cap' }), false)
  assert.equal(log.client({ source: 'sse-drop', message: 'still beyond cap' }), false)

  const lines = readFileSync(path, 'utf8').trim().split('\n').map((line) => JSON.parse(line))
  const clientLines = lines.filter((line) => line.kind === 'client')
  assert.equal(clientLines.length, appLogClientEntryCap)
  const capLines = lines.filter((line) => line.kind === 'client-cap')
  assert.equal(capLines.length, 1)
})

test('uncaught entries carry safe stack coordinates, not exception or path contents', () => {
  const path = join(mkdtempSync(join(tmpdir(), 'app-log-')), 'app.log')
  const log = new AppLog(path)
  const error = new TypeError('secret')
  error.stack = 'TypeError: secret\n at call (/private/file.ts:123:4)'
  log.uncaught('unhandledRejection', error)

  const raw = readFileSync(path, 'utf8')
  assert.doesNotMatch(raw, /secret|private/)
  const line = JSON.parse(raw)
  assert.equal(line.framesAt, '123:4')
  assert.equal(line.fault, 'type')
})

test('performance summaries record baselines and the cost of logging', () => {
  const path = join(mkdtempSync(join(tmpdir(), 'app-log-')), 'app.log')
  const log = new AppLog(path)
  log.performance({
    windowMs: 60_000,
    requests: {
      'git \u2190 git:tool-end': {
        count: 3,
        failures: 1,
        totalMs: 9,
        maxMs: 5,
        buckets: [1, 2, 0, 0],
      },
    },
    operations: {},
    work: { 'session-metadata-hit': 10 },
    loopMaxMs: 120,
  })
  const line = JSON.parse(readFileSync(path, 'utf8').trim()) as Record<string, unknown>
  assert.equal(line.kind, 'performance-summary')
  assert.equal(line.process, 'backend')
  assert.equal(line.windowMs, 60_000)
  assert.equal(line.loopMaxMs, 120)
  assert.deepEqual(line.work, { 'session-metadata-hit': 10 })
  assert.equal(typeof line.rssBytes, 'number')
  assert.equal(typeof line.heapUsedBytes, 'number')
  // The summary reports earlier append cost; this first write had none before it.
  assert.deepEqual(line.logWrites, { count: 0, failures: 0, totalMs: 0, maxMs: 0 })
  assert.equal(line.clientSuppressed, 0)
})

test('client cap resets each minute instead of blinding the run, and records suppression', () => {
  const path = join(mkdtempSync(join(tmpdir(), 'app-log-')), 'app.log')
  let now = 0
  const log = new AppLog(path, () => now)
  for (let index = 0; index < appLogClientEntryCap; index += 1) {
    assert.equal(log.client({ source: 'window-error', message: `x${index}` }), true)
  }
  assert.equal(log.client({ source: 'window-error', message: 'over the cap' }), false)

  now = 60_000
  assert.equal(log.client({ source: 'sse-drop', message: 'next minute', suppressed: 4 }), true)
  const lines = readFileSync(path, 'utf8').trim().split('\n').map((line) => JSON.parse(line))
  assert.equal(lines.filter((line) => line.kind === 'client-cap').length, 1)
  assert.deepEqual(lines.at(-1), {
    t: lines.at(-1).t,
    kind: 'client',
    source: 'sse-drop',
    message: 'next minute',
    suppressed: 4,
  })
})

test('folds slow browser discovery and Git threshold crossings but retains failures and severe reads', () => {
  const path = join(mkdtempSync(join(tmpdir(), 'app-log-')), 'app.log')
  const log = new AppLog(path)
  for (const durationMs of [1200, 1500, 1700, 5000]) {
    log.operationAnomaly({
      type: 'slow-operation',
      report: {
        operation: 'browser-sessions',
        detail: 'list',
        route: 'browser/sessions',
        cause: 'browser:poll',
        durationMs,
        ok: durationMs !== 1500,
        inFlight: durationMs === 1200 ? 4 : 2,
      },
    })
  }
  for (let i = 0; i < 2; i++) {
    log.operationAnomaly({
      type: 'operation-burst',
      report: {
        operation: 'git',
        count: 40,
        windowMs: 10000,
        topTriggers: [{ trigger: 'git ← git:poll', operations: 30 }],
      },
    })
  }
  log.flushAnomalies()
  log.flushAnomalies()
  const lines = readFileSync(path, 'utf8').trim().split('\n').map(line => JSON.parse(line))
  assert.deepEqual(lines.map(line => line.kind), [
    'slow-operation',
    'slow-operation',
    'operation-summary',
  ])
  assert.equal(lines[0].ok, false)
  assert.equal(lines[1].durationMs, 5000)
  assert.equal(lines[2].gitBursts, 2)
  assert.equal(lines[2].gitBurstTriggers['git ← git:poll'], 60)
  assert.deepEqual(Object.values(lines[2].slowBrowserReads), [{
    count: 2,
    totalMs: 2900,
    maxMs: 1700,
    peakInFlight: 4,
  }])
})

test('operation anomalies keep their log kind and name the operation family separately', () => {
  const path = join(mkdtempSync(join(tmpdir(), 'app-log-')), 'app.log')
  const log = new AppLog(path)
  log.operationAnomaly({
    type: 'slow-operation',
    report: {
      operation: 'git',
      detail: 'status',
      route: 'git',
      cause: 'git:tool-end',
      durationMs: 1200,
      ok: true,
      inFlight: 1,
    },
  })
  log.operationAnomaly(
    {
      type: 'operation-burst',
      report: { operation: 'pi-rpc', count: 150, windowMs: 10_000, topTriggers: [] },
    },
    'manager',
  )
  const lines = readFileSync(path, 'utf8').trim().split('\n').map((line) => JSON.parse(line))

  assert.deepEqual(lines.map(({ kind, operation, process }) => [kind, operation, process]), [
    ['slow-operation', 'git', 'backend'],
    ['operation-burst', 'pi-rpc', 'manager'],
  ])
})
