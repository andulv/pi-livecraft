import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  parsePiProcessInventory,
  parseProcStatCpuSeconds,
  parseProcStatusRssBytes,
  unavailablePiProcessSnapshot,
  withProcessUsage,
} from '../server/features/pi-processes/process-snapshot.ts'
import { scanLivecraftProcesses } from '../server/features/pi-processes/livecraft-processes.ts'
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

const bootSeconds = 1_700_000_000

/** Builds a `/proc`-shaped tree: one directory per pid with the files the scan reads. */
async function fakeProc(
  entries: Array<{ pid: string; argv: string[]; cwd: string; rssKb?: number }>,
): Promise<string> {
  const procDirectory = await mkdtemp(join(tmpdir(), 'pi-proc '))
  await writeFile(join(procDirectory, 'stat'), `cpu 1 2 3 4\nbtime ${bootSeconds}\n`)
  for (const entry of entries) {
    const pidDirectory = join(procDirectory, entry.pid)
    await mkdir(pidDirectory, { recursive: true })
    await writeFile(join(pidDirectory, 'cmdline'), `${entry.argv.join('\0')}\0`)
    await symlink(entry.cwd, join(pidDirectory, 'cwd'))
    await symlink('/usr/bin/node', join(pidDirectory, 'exe'))
    // Field 4 is the parent pid and field 22 the start time in clock ticks since boot.
    await writeFile(
      join(pidDirectory, 'stat'),
      `${entry.pid} (livecraft (dev) server) S 4242 4242 4242 0 -1 0 1000 2000 3000 4000 100 50 `
        + `0 0 0 0 20 0 5000 1234 0 0 0 0\n`,
    )
    await writeFile(
      join(pidDirectory, 'status'),
      `Name:\t node\nState:\t S (sleeping)\nVmRSS:\t   ${entry.rssKb ?? 20_000} kB\n`,
    )
  }
  return procDirectory
}

test('discovers the Livecraft processes of this checkout by their entry files', async () => {
  const checkout = await realpath(await mkdtemp(join(tmpdir(), 'pi-livecraft-checkout ')))
  const other = await realpath(await mkdtemp(join(tmpdir(), 'pi-other-checkout ')))
  const procDirectory = await fakeProc([
    { pid: '101', argv: ['/usr/bin/node', 'server/manager.ts'], cwd: checkout },
    {
      pid: '100',
      argv: ['/usr/bin/node', '/repo/server/manager-supervisor.ts'],
      cwd: checkout,
    },
    // npm runs scripts through a shell, so the entry arrives inside one argument.
    { pid: '103', argv: ['/bin/sh', '-c', 'node server/backend.ts'], cwd: checkout },
    // The watch runner shares the backend entry file but is not the process serving requests.
    { pid: '105', argv: ['/usr/bin/node', '--watch', 'server/backend.ts'], cwd: checkout },
    // The development watcher that replaced it starts the backend as its child.
    { pid: '106', argv: ['/bin/sh', '-c', 'node server/dev-watcher.ts'], cwd: checkout },
    { pid: '104', argv: ['/usr/bin/node', 'node_modules/vite/bin/vite.js'], cwd: checkout },
    // Same entry file, another checkout: not this application.
    { pid: '201', argv: ['/usr/bin/node', 'server/manager.ts'], cwd: other },
    // An unrelated process that happens to run in the checkout directory.
    { pid: '202', argv: ['/usr/bin/node', 'scripts/seed.js'], cwd: checkout },
  ])

  const scan = await scanLivecraftProcesses({
    repoRoot: checkout,
    procDirectory,
    platform: 'linux',
  })
  await Promise.all([
    rm(checkout, { force: true, recursive: true }),
    rm(other, { force: true, recursive: true }),
    rm(procDirectory, { force: true, recursive: true }),
  ])

  // Manager first, then its supervisor, then the backend, its watcher, then the dev server.
  assert.deepEqual(scan.processes.map((record) => [record.pid, record.role]), [
    [101, 'manager'],
    [100, 'supervisor'],
    [103, 'backend'],
    [105, 'backend-watcher'],
    [106, 'backend-watcher'],
    [104, 'dev-server'],
  ])
  assert.equal(scan.sampleError, undefined)
  const [manager] = scan.processes
  assert.equal(manager.parentPid, 4242)
  assert.equal(manager.executable, '/usr/bin/node')
  assert.equal(manager.entry, 'server/manager.ts')
  assert.equal(manager.cwd, checkout)
  assert.equal(manager.startedAt, (bootSeconds + 50) * 1000)
  assert.equal(manager.cpuSeconds, 1.5)
  assert.equal(manager.rssBytes, 20_000 * 1024)
})

test('a platform without /proc reports why Livecraft processes are absent', async () => {
  const scan = await scanLivecraftProcesses({ platform: 'darwin' })
  assert.deepEqual(scan.processes, [])
  assert.match(scan.sampleError ?? '', /this platform does not provide/)
})
