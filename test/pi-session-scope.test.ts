import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import {
  createSessionScope,
  listSessionScopes,
  parseSessionScopeUnit,
  probeSessionScopes,
  scopedLauncher,
  sessionScopesAvailable,
  sessionScopeUnit,
  userScopeDirectory,
} from '../server/pi-session-scope.ts'

const sessionA = '01a26b4b-ce54-70bc-84f9-a44fdd9d41bf'

async function until(condition: () => Promise<boolean>, timeoutMs = 3_000): Promise<void> {
  const deadline = performance.now() + timeoutMs
  while (!(await condition())) {
    if (performance.now() > deadline) assert.fail('condition not reached in time')
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
}

test('names one scope per Pi process and reads the session back out of it', () => {
  const unit = sessionScopeUnit(sessionA, 'abcd1234')
  assert.equal(unit, `livecraft-${sessionA}-abcd1234.scope`)
  assert.deepEqual(parseSessionScopeUnit(unit), { sessionId: sessionA })
  const first = createSessionScope(sessionA, 1000, '/cg')
  assert.equal(
    first.cgroupDirectory,
    `/cg/user.slice/user-1000.slice/user@1000.service/app.slice/${first.unit}`,
  )
  assert.deepEqual(parseSessionScopeUnit(first.unit), { sessionId: sessionA })
  assert.notEqual(first.unit, createSessionScope(sessionA, 1000, '/cg').unit, 'one per process')
  assert.equal(
    userScopeDirectory(1000),
    '/sys/fs/cgroup/user.slice/user-1000.slice/user@1000.service/app.slice',
  )
  for (
    const foreign of [
      'app-com.google.Chrome-1845399.scope',
      'livecraft-probe.scope',
      'livecraft-a-zz.scope',
      'livecraft-a-abcd123.service',
    ]
  ) {
    assert.equal(parseSessionScopeUnit(foreign), null, foreign)
  }
})

test('starts the resolved Pi invocation inside the scope with systemd-run', () => {
  const scoped = scopedLauncher({ command: 'pi', argsPrefix: [] }, 'livecraft-a-abcd1234.scope')
  assert.deepEqual(scoped, {
    command: 'systemd-run',
    argsPrefix: [
      '--user',
      '--quiet',
      '--scope',
      '--unit=livecraft-a-abcd1234.scope',
      '--',
      'pi',
    ],
  })
  assert.deepEqual(
    scopedLauncher({ command: process.execPath, argsPrefix: ['/cli.mjs'] }, 'u').argsPrefix,
    ['--user', '--quiet', '--scope', '--unit=u', '--', process.execPath, '/cli.mjs'],
    'the package entry point stays what systemd-run starts',
  )
})

test('scopes need Linux, a user manager socket, and a scope systemd actually creates', async () => {
  const linux = { XDG_RUNTIME_DIR: '/run/user/1000' }
  const ok = { env: linux, platform: 'linux' as const, uid: 1000, socketExists: () => true }
  assert.equal(await probeSessionScopes({ ...ok, runScope: () => Promise.resolve() }), true)
  assert.equal(
    await probeSessionScopes({ ...ok, runScope: () => Promise.reject(new Error('Unit exists')) }),
    false,
  )
  assert.equal(
    await probeSessionScopes({ ...ok, platform: 'darwin', runScope: () => Promise.resolve() }),
    false,
    'not Linux',
  )
  assert.equal(await probeSessionScopes({ ...ok, uid: undefined }), false, 'no uid')
  assert.equal(await probeSessionScopes({ ...ok, env: {} }), false, 'no runtime directory')
  assert.equal(await probeSessionScopes({ ...ok, socketExists: () => false }), false, 'no socket')
  assert.equal(
    await probeSessionScopes({
      ...ok,
      env: { ...linux, PI_LIVECRAFT_SESSION_SCOPES: ' OFF ' },
      runScope: () => Promise.resolve(),
    }),
    false,
    'the override forces the plain launcher',
  )
})

test('lists only Livecraft scopes of the app slice, each with its session', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'session-scope '))
  t.after(() => rm(root, { force: true, recursive: true }))
  const scope = createSessionScope(sessionA, 1000, join(root, 'cg'))
  await mkdir(scope.cgroupDirectory, { recursive: true })
  const directory = join(scope.cgroupDirectory, '..')
  for (
    const other of [
      'app-com.google.Chrome-1845399.scope',
      'livecraft-probe.scope',
      'session-1.scope',
    ]
  ) {
    await mkdir(join(directory, other))
  }
  await writeFile(join(directory, 'stray-file.scope'), '')
  assert.deepEqual(
    (await listSessionScopes(directory)).map((
      listed,
    ) => [listed.unit, listed.sessionId, listed.cgroupDirectory]),
    [[scope.unit, sessionA, scope.cgroupDirectory]],
  )
  assert.deepEqual(await listSessionScopes(join(root, 'absent')), [])
})

test('a real scoped process: the spawned pid is the member, SIGTERM ends it, the scope goes away', async (t) => {
  if (!(await sessionScopesAvailable())) {
    t.skip('no systemd user session here')
    return
  }
  const scope = createSessionScope(sessionA)
  const launcher = scopedLauncher(
    { command: process.execPath, argsPrefix: ['-e', 'setInterval(() => {}, 1000)'] },
    scope.unit,
  )
  const child = spawn(launcher.command, launcher.argsPrefix, { stdio: 'ignore' })
  t.after(() => child.kill('SIGKILL'))
  const pid = child.pid
  if (pid === undefined) assert.fail('spawn failed')
  const exited = new Promise<void>((resolve) => child.once('exit', () => resolve()))

  // `systemd-run --scope` execs the command: the child itself is the process in the cgroup.
  const members = async () =>
    (await readFile(join(scope.cgroupDirectory, 'cgroup.procs'), 'utf8').catch(() => ''))
      .split('\n')
      .filter(Boolean)
      .map(Number)
  await until(async () => (await members()).includes(pid))
  assert.equal(
    (await readFile(`/proc/${pid}/cgroup`, 'utf8')).trim().split(':').pop()?.split('/').pop(),
    scope.unit,
  )
  assert.equal(
    (await listSessionScopes()).find((entry) => entry.unit === scope.unit)?.sessionId,
    sessionA,
  )

  child.kill('SIGTERM')
  await exited
  assert.equal(child.signalCode, 'SIGTERM', 'the signal reached the process directly')
  await until(async () => !(await readdir(join(scope.cgroupDirectory, '..'))).includes(scope.unit))
})
