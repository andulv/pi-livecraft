import assert from 'node:assert/strict'
import { chmod, mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import { spawn } from 'node:child_process'
import { connect, type Socket } from 'node:net'
import test from 'node:test'
import { isObject } from '../shared/is-object.ts'
import type { OperationsSnapshot } from '../shared/types.ts'

// The fake Pi binaries these managers start must behave the same on every host, so no scope
// is created for them even where systemd would allow one.
process.env.PI_LIVECRAFT_SESSION_SCOPES = '0'

test(
  'keeps supervision alive without relaunching a manager that crashes',
  { timeout: 10_000 },
  async (t) => {
    const supervisor = spawn(process.execPath, ['server/manager-supervisor.ts'], {
      cwd: process.cwd(),
      env: { ...process.env, PI_LIVECRAFT_MANAGER_PORT: 'invalid' },
      stdio: ['ignore', 'ignore', 'pipe'],
    })
    t.after(() => stopProcess(supervisor))
    let errors = ''
    supervisor.stderr.on('data', (chunk: Buffer) => {
      errors += chunk.toString('utf8')
    })

    await waitFor(() => errors.includes('PI_LIVECRAFT_MANAGER_PORT must be a valid port'))
    await new Promise((resolve) => setTimeout(resolve, 200))
    assert.equal(supervisor.exitCode, null)
    assert.equal(errors.match(/PI_LIVECRAFT_MANAGER_PORT must be a valid port/g)?.length, 1)

    await stopProcess(supervisor)
  },
)

test(
  'restarts a supervised manager only after an explicit request',
  { timeout: 10_000 },
  async (t) => {
    const port = 45_000 + (process.pid % 10_000)
    const supervisor = spawn(process.execPath, ['server/manager-supervisor.ts'], {
      cwd: process.cwd(),
      env: { ...process.env, PI_LIVECRAFT_MANAGER_PORT: String(port) },
      stdio: 'ignore',
    })
    // Guaranteed cleanup: a leaked supervisor keeps the shared test port occupied,
    // fails every later test in this file, and keeps node --test alive indefinitely.
    t.after(() => stopProcess(supervisor))
    const firstClient = await connectManager(port)
    try {
      const firstStatus = await firstClient.request('status', {})
      assert.equal(firstStatus.ok, true)
      assert.equal(isObject(firstStatus.data) && firstStatus.data.supervised, true)
      const firstInstanceId = isObject(firstStatus.data) ? firstStatus.data.instanceId : undefined
      assert.equal(typeof firstInstanceId, 'string')

      const restart = await firstClient.request('restart', {})
      assert.equal(restart.ok, true)
      firstClient.close()
      await new Promise((resolve) => setTimeout(resolve, 200))

      const secondClient = await connectManager(port)
      try {
        const secondStatus = await secondClient.request('status', {})
        const secondInstanceId = isObject(secondStatus.data)
          ? secondStatus.data.instanceId
          : undefined
        assert.equal(typeof secondInstanceId, 'string')
        assert.notEqual(secondInstanceId, firstInstanceId)
      } finally {
        secondClient.close()
      }
    } finally {
      firstClient.close()
      await stopProcess(supervisor)
    }
  },
)

test('reconciles live Pi work before restarting the manager', { timeout: 10_000 }, async () => {
  const directory = await mkdtemp(join(tmpdir(), 'pi-manager-'))
  const port = 45_000 + (process.pid % 10_000)
  await writeFakePi(directory)
  const manager = spawn(process.execPath, ['server/manager.ts'], {
    cwd: process.cwd(),
    env: {
      ...process.env,
      PATH: `${fakePiBin(directory)}${delimiter}${process.env.PATH}`,
      PI_LIVECRAFT_MANAGER_PORT: String(port),
      PI_LIVECRAFT_MANAGER_RESTART_EXIT_CODE: '75',
      PI_LIVECRAFT_MANAGER_RUNTIME_REVISION: 'test-revision',
      PI_LIVECRAFT_MANAGER_SUPERVISED: '1',
    },
    stdio: 'ignore',
  })
  const client = await connectManager(port)
  try {
    const opened = await client.request('open', {
      cwd: process.cwd(),
      name: 'Active',
      sessionPath: join(directory, 'active.jsonl'),
    })
    assert.equal(
      (await client.request('command', {
        sessionId: sessionId(opened),
        command: { type: 'prompt', message: '/select' },
      }))
        .ok,
      true,
    )
    const waitingSessions = await client.request('list', {})
    assert.equal(sessionStatus(waitingSessions, sessionId(opened)), 'idle')
    assert.ok(
      sessionPendingUi(waitingSessions, sessionId(opened)).some(
        (r) => isObject(r) && r.id === 'select-test',
      ),
      'Agent selector should appear in pendingUi after /select',
    )
    assert.equal(
      (await client.request('command', {
        sessionId: sessionId(opened),
        command: { type: 'extension_ui_response', id: 'select-test', value: 'worker' },
      }))
        .ok,
      true,
    )
    const clearedUi = sessionPendingUi(
      await client.request('list', {}),
      sessionId(opened),
    )
    assert.equal(
      clearedUi.filter((r) => isObject(r) && r.method === 'select').length,
      0,
      'Agent selector should be cleared from pendingUi after response',
    )

    const pendingCommand = client.request('command', {
      sessionId: sessionId(opened),
      command: { type: 'hold_test' },
    })
    await new Promise((resolve) => setTimeout(resolve, 25))

    const restart = await client.request('restart', {})
    assert.equal(restart.ok, false)
    assert.match(restart.error ?? '', /Active Pi work/)
    assert.equal((await pendingCommand).ok, true)

    assert.equal(
      (await client.request('command', {
        sessionId: sessionId(opened),
        command: { type: 'prompt', message: 'Test' },
      }))
        .ok,
      true,
    )
    const activeSessions = await client.request('list', {})
    assert.equal(sessionStatus(activeSessions, sessionId(opened)), 'running')
    const activeRestart = await client.request('restart', {})
    assert.equal(activeRestart.ok, false)
    assert.match(activeRestart.error ?? '', /Active Pi work/)

    assert.equal(
      (await client.request('command', {
        sessionId: sessionId(opened),
        command: { type: 'prompt', message: '/handled' },
      }))
        .ok,
      true,
    )
    const settledSessions = await client.request('list', {})
    assert.equal(sessionStatus(settledSessions, sessionId(opened)), 'idle')
    const settledRestart = await client.request('restart', {})
    assert.equal(settledRestart.ok, true)
    await once(manager, 'exit')
    assert.equal(manager.exitCode, 75)
  } finally {
    client.close()
    if (manager.exitCode === null) {
      await stopProcess(manager)
    }
    await rm(directory, { force: true, recursive: true })
  }
})

test('keeps the session list working when one Pi process fails state reconciliation', {
  timeout: 10_000,
}, async () => {
  const directory = await mkdtemp(join(tmpdir(), 'pi-manager-'))
  const port = 45_000 + (process.pid % 10_000)
  await writeFakePi(directory)
  const manager = spawn(process.execPath, ['server/manager.ts'], {
    cwd: process.cwd(),
    env: {
      ...process.env,
      PATH: `${fakePiBin(directory)}${delimiter}${process.env.PATH}`,
      PI_LIVECRAFT_MANAGER_PORT: String(port),
      PI_LIVECRAFT_MANAGER_RESTART_EXIT_CODE: '75',
      PI_LIVECRAFT_MANAGER_RUNTIME_REVISION: 'test-revision',
      PI_LIVECRAFT_MANAGER_SUPERVISED: '1',
    },
    stdio: 'ignore',
  })
  const client = await connectManager(port)
  try {
    const good = await client.request('open', {
      cwd: process.cwd(),
      name: 'Good',
      sessionPath: join(directory, 'good.jsonl'),
    })
    assert.equal(good.ok, true)
    // A session path containing 'broken' makes the fake Pi answer get_state with an unusable
    // payload — the same rejection a five-second timeout produces, without waiting it out.
    const broken = await client.request('open', {
      cwd: process.cwd(),
      name: 'Broken',
      sessionPath: join(directory, 'broken-run.jsonl'),
    })
    assert.equal(broken.ok, true)

    const list = await client.request('list', {})
    assert.equal(list.ok, true, `list must survive one failed session: ${list.error}`)
    assert.equal(sessionStatus(list, sessionId(good)), 'idle')
    assert.equal(sessionStatus(list, sessionId(broken)), 'idle')

    // Unknown state must keep the restart gate fail-closed, exactly like the failure it isolates.
    const restart = await client.request('restart', {})
    assert.equal(restart.ok, false)
    assert.match(restart.error ?? '', /unknown/)
  } finally {
    client.close()
    if (manager.exitCode === null) {
      await stopProcess(manager)
    }
    await rm(directory, { force: true, recursive: true })
  }
})

test(
  'accepts commands after an event emitted before Pi finishes starting',
  { timeout: 10_000 },
  async () => {
    const directory = await mkdtemp(join(tmpdir(), 'pi-manager-'))
    const port = 45_000 + (process.pid % 10_000)
    await writeFakePi(directory, true)
    const manager = spawn(process.execPath, ['server/manager.ts'], {
      cwd: process.cwd(),
      env: {
        ...process.env,
        PATH: `${fakePiBin(directory)}${delimiter}${process.env.PATH}`,
        PI_LIVECRAFT_MANAGER_PORT: String(port),
      },
      stdio: 'ignore',
    })
    const client = await connectManager(port)
    try {
      const startupEvent = client.waitForEvent((event) => event.event === 'pi')
      const opening = client.request('open', {
        cwd: process.cwd(),
        name: 'Archived',
        sessionPath: join(directory, 'archived.jsonl'),
      })
      const event = await startupEvent
      const command = await client.request('command', {
        sessionId: event.sessionId,
        command: { type: 'get_commands' },
      })
      assert.equal(command.ok, true)
      await opening
    } finally {
      client.close()
      await stopProcess(manager)
      await rm(directory, { force: true, recursive: true })
    }
  },
)

test('deduplicates concurrent opens for one session path', { timeout: 10_000 }, async () => {
  const directory = await mkdtemp(join(tmpdir(), 'pi-manager-'))
  const port = 45_000 + (process.pid % 10_000)
  await writeFakePi(directory)
  const manager = spawn(process.execPath, ['server/manager.ts'], {
    cwd: process.cwd(),
    env: {
      ...process.env,
      PATH: `${fakePiBin(directory)}${delimiter}${process.env.PATH}`,
      PI_LIVECRAFT_MANAGER_PORT: String(port),
    },
    stdio: 'ignore',
  })
  const client = await connectManager(port)
  try {
    const sessionPath = join(directory, 'concurrent.jsonl')
    const [first, second] = await Promise.all([
      client.request('open', { cwd: process.cwd(), name: 'First', sessionPath }),
      client.request('open', { cwd: process.cwd(), name: 'Second', sessionPath }),
    ])
    const firstId = sessionId(first)
    assert.equal(second.ok, true)
    assert.equal(sessionId(second), firstId)
    const sessions = await client.request('list', {})
    assert.equal(
      Array.isArray(sessions.data)
        ? sessions
          .data
          .filter((session) => isObject(session) && session.sessionPath === sessionPath)
          .length
        : 0,
      1,
    )
  } finally {
    client.close()
    await stopProcess(manager)
    await rm(directory, { force: true, recursive: true })
  }
})

test(
  'keeps three Pi processes and does not reuse a recently idle one',
  { timeout: 10_000 },
  async () => {
    const directory = await mkdtemp(join(tmpdir(), 'pi-manager-'))
    const port = 45_000 + (process.pid % 10_000)
    await writeFakePi(directory)
    const manager = spawn(process.execPath, ['server/manager.ts'], {
      cwd: process.cwd(),
      env: {
        ...process.env,
        PATH: `${fakePiBin(directory)}${delimiter}${process.env.PATH}`,
        PI_LIVECRAFT_MANAGER_PORT: String(port),
      },
      stdio: 'ignore',
    })
    const client = await connectManager(port)
    try {
      const first = await client.request('open', {
        cwd: process.cwd(),
        name: 'First',
        sessionPath: join(directory, 'first.jsonl'),
      })
      const firstId = sessionId(first)
      const firstPid = processId(
        await client.request('command', {
          sessionId: firstId,
          command: { type: 'process_id_test' },
        }),
      )

      const second = await client.request('create', { cwd: process.cwd() })
      const secondId = sessionId(second)
      const secondPid = processId(
        await client.request('command', {
          sessionId: secondId,
          command: { type: 'process_id_test' },
        }),
      )
      assert.notEqual(secondPid, firstPid)

      const third = await client.request('create', { cwd: process.cwd() })
      const thirdId = sessionId(third)
      const thirdPid = processId(
        await client.request('command', {
          sessionId: thirdId,
          command: { type: 'process_id_test' },
        }),
      )
      assert.notEqual(thirdPid, firstPid)
      assert.notEqual(thirdPid, secondPid)

      const fourth = await client.request('open', {
        cwd: process.cwd(),
        name: 'Fourth',
        sessionPath: join(directory, 'fourth.jsonl'),
      })
      const fourthId = sessionId(fourth)
      const fourthPid = processId(
        await client.request('command', {
          sessionId: fourthId,
          command: { type: 'process_id_test' },
        }),
      )
      assert.notEqual(fourthPid, firstPid)
      assert.notEqual(fourthPid, secondPid)
      assert.notEqual(fourthPid, thirdPid)
      assert.notEqual(sessionStatus(await client.request('list', {}), firstId), undefined)

      for (const id of [firstId, secondId, thirdId, fourthId]) {
        assert.equal(
          (await client.request('command', {
            sessionId: id,
            command: { type: 'prompt', message: `Keep working: ${id}` },
          }))
            .ok,
          true,
        )
      }

      const fifth = await client.request('open', {
        cwd: process.cwd(),
        name: 'Fifth',
        sessionPath: join(directory, 'fifth.jsonl'),
      })
      const fifthPid = processId(
        await client.request('command', {
          sessionId: sessionId(fifth),
          command: { type: 'process_id_test' },
        }),
      )
      assert.notEqual(fifthPid, firstPid)
      assert.notEqual(fifthPid, secondPid)
      assert.notEqual(fifthPid, thirdPid)
      assert.notEqual(fifthPid, fourthPid)
    } finally {
      client.close()
      await stopProcess(manager)
      await rm(directory, { force: true, recursive: true })
    }
  },
)

test(
  'reuses a long-idle Pi process and routes switch events to its new session',
  { timeout: 10_000 },
  async () => {
    const directory = await mkdtemp(join(tmpdir(), 'pi-manager-'))
    const port = 45_000 + (process.pid % 10_000)
    await writeFakePi(directory, false, true)
    const manager = spawn(process.execPath, ['server/manager.ts'], {
      cwd: process.cwd(),
      env: {
        ...process.env,
        PATH: `${fakePiBin(directory)}${delimiter}${process.env.PATH}`,
        PI_LIVECRAFT_MANAGER_PORT: String(port),
        PI_LIVECRAFT_IDLE_REUSE_AFTER_MS: '0',
      },
      stdio: 'ignore',
    })
    const client = await connectManager(port)
    try {
      const first = await client.request('open', {
        cwd: process.cwd(),
        name: 'First',
        sessionPath: join(directory, 'first.jsonl'),
      })
      const firstId = sessionId(first)
      const firstPid = processId(
        await client.request('command', {
          sessionId: firstId,
          command: { type: 'process_id_test' },
        }),
      )
      await client.request('create', { cwd: process.cwd() })
      await client.request('create', { cwd: process.cwd() })
      await new Promise((resolve) => setTimeout(resolve, 10))

      const reassignedEvent = client.waitForEvent(
        (event) => event.event === 'session_reassigned' && event.sessionId === firstId,
      )
      const switchEvent = client.waitForEvent(
        (event) =>
          event.event === 'pi'
          && isObject(event.data)
          && event.data.type === 'extension_ui_request'
          && event.data.message === 'Switched',
      )
      const fourth = await client.request('open', {
        cwd: process.cwd(),
        name: 'Fourth',
        sessionPath: join(directory, 'fourth.jsonl'),
      })
      const fourthId = sessionId(fourth)
      const fourthPid = processId(
        await client.request('command', {
          sessionId: fourthId,
          command: { type: 'process_id_test' },
        }),
      )
      const reassigned = await reassignedEvent
      const switched = await switchEvent

      assert.equal(fourthPid, firstPid)
      assert.equal(
        isObject(reassigned.data) && reassigned.data.newSessionId === fourthId,
        true,
      )
      assert.equal(switched.sessionId, fourthId)
      assert.equal(sessionStatus(await client.request('list', {}), firstId), undefined)
      assert.equal(sessionStatus(await client.request('list', {}), fourthId), 'idle')
    } finally {
      client.close()
      await stopProcess(manager)
      await rm(directory, { force: true, recursive: true })
    }
  },
)

test(
  'releases idle Pi processes past the horizon regardless of the workspace floor',
  { timeout: 10_000 },
  async () => {
    const directory = await mkdtemp(join(tmpdir(), 'pi-manager-'))
    const port = 45_000 + (process.pid % 10_000)
    await writeFakePi(directory)
    const manager = spawn(process.execPath, ['server/manager.ts'], {
      cwd: process.cwd(),
      env: {
        ...process.env,
        PATH: `${fakePiBin(directory)}${delimiter}${process.env.PATH}`,
        PI_LIVECRAFT_MANAGER_PORT: String(port),
        PI_LIVECRAFT_IDLE_SHUTDOWN_AFTER_MS: '0',
      },
      stdio: 'ignore',
    })
    const client = await connectManager(port)
    try {
      const sessionIds: string[] = []
      for (let index = 0; index < 3; index += 1) {
        const opened = await client.request('open', {
          cwd: process.cwd(),
          name: `Floor ${index}`,
          sessionPath: join(directory, `floor-${index}.jsonl`),
        })
        assert.equal(opened.ok, true)
        sessionIds.push(sessionId(opened))
      }

      // The floor never protects an idle process: all three sessions are reaped.
      for (let attempt = 0; attempt < 100; attempt += 1) {
        const listed = await client.request('list', {})
        if (sessionIds.every((id) => sessionStatus(listed, id) === 'exited')) break
        await new Promise((resolve) => setTimeout(resolve, 50))
      }
      const listed = await client.request('list', {})
      assert.deepEqual(
        sessionIds.map((id) => sessionStatus(listed, id)),
        ['exited', 'exited', 'exited'],
      )

      const inventory = await client.request('pi_processes', {})
      if (!isObject(inventory.data)) throw new Error('Invalid process inventory')
      assert.equal(inventory.data.closed, 3)
      // Released children leave the process registry instead of lingering unattached.
      assert.deepEqual(inventory.data.children, [])

      // A reaped session reopens on demand exactly like a closed one: the reopened process is a
      // live pool member again, so the zero horizon reclaims it once more like any other.
      const reopened = await client.request('open', {
        cwd: process.cwd(),
        name: 'Floor 0',
        sessionPath: join(directory, 'floor-0.jsonl'),
      })
      assert.equal(reopened.ok, true)
      const reopenedId = sessionId(reopened)
      const reopenedExit = await client.waitForEvent(
        (event) =>
          event.event === 'session_exited'
          && event.sessionId === reopenedId
          && isObject(event.data)
          && event.data.reason === 'idle_reaped',
      )
      assert.equal(reopenedExit.sessionId, reopenedId)
    } finally {
      client.close()
      await stopProcess(manager)
      await rm(directory, { force: true, recursive: true })
    }
  },
)

test(
  'never releases a Pi process whose session has running work',
  { timeout: 10_000 },
  async () => {
    const directory = await mkdtemp(join(tmpdir(), 'pi-manager-'))
    const port = 45_000 + (process.pid % 10_000)
    await writeFakePi(directory)
    const manager = spawn(process.execPath, ['server/manager.ts'], {
      cwd: process.cwd(),
      env: {
        ...process.env,
        PATH: `${fakePiBin(directory)}${delimiter}${process.env.PATH}`,
        PI_LIVECRAFT_MANAGER_PORT: String(port),
        PI_LIVECRAFT_IDLE_SHUTDOWN_AFTER_MS: '0',
      },
      stdio: 'ignore',
    })
    const client = await connectManager(port)
    try {
      // The zero-horizon sweep runs on a one-second cadence; start just after a tick so the
      // running session is prompted before the next tick can release it as idle.
      await new Promise((resolve) => setTimeout(resolve, 1_100))
      const working = sessionId(
        await client.request('open', {
          cwd: process.cwd(),
          name: 'Work 0',
          sessionPath: join(directory, 'work-0.jsonl'),
        }),
      )
      // The fake Pi reports isStreaming until aborted, so this session keeps running work.
      const prompted = await client.request('command', {
        sessionId: working,
        command: { type: 'prompt', message: 'Keep working' },
      })
      assert.equal(prompted.ok, true)
      const sessionIds: string[] = [working]
      for (let index = 1; index < 3; index += 1) {
        const opened = await client.request('open', {
          cwd: process.cwd(),
          name: `Work ${index}`,
          sessionPath: join(directory, `work-${index}.jsonl`),
        })
        assert.equal(opened.ok, true)
        sessionIds.push(sessionId(opened))
      }

      for (let attempt = 0; attempt < 100; attempt += 1) {
        const listed = await client.request('list', {})
        if (sessionIds.slice(1).every((id) => sessionStatus(listed, id) === 'exited')) break
        await new Promise((resolve) => setTimeout(resolve, 50))
      }
      // Two further sweeps pass on the one-second cadence while the running session stays.
      await new Promise((resolve) => setTimeout(resolve, 2_500))
      const listed = await client.request('list', {})
      assert.equal(sessionStatus(listed, sessionIds[0]), 'running')
      assert.equal(sessionStatus(listed, sessionIds[1]), 'exited')
      assert.equal(sessionStatus(listed, sessionIds[2]), 'exited')

      const inventory = await client.request('pi_processes', {})
      if (!isObject(inventory.data)) throw new Error('Invalid process inventory')
      assert.equal(inventory.data.closed, 2)
      // The running session keeps the only live process; nothing lingers unattached.
      assert.equal(liveProcesses(inventory), 1)
      assert.equal(liveStatuses(inventory)[0], 'running')
      assert.deepEqual(inventory.data.children, [])
    } finally {
      client.close()
      await stopProcess(manager)
      await rm(directory, { force: true, recursive: true })
    }
  },
)

test('reloads a session in a fresh Pi process', { timeout: 15_000 }, async () => {
  const directory = await mkdtemp(join(tmpdir(), 'pi-manager-'))
  const port = 45_000 + (process.pid % 10_000)
  await writeFakePi(directory)
  const manager = spawn(process.execPath, ['server/manager.ts'], {
    cwd: process.cwd(),
    env: {
      ...process.env,
      PATH: `${fakePiBin(directory)}${delimiter}${process.env.PATH}`,
      PI_LIVECRAFT_MANAGER_PORT: String(port),
      // Long enough for the four sessions below to start before any process becomes reusable.
      PI_LIVECRAFT_IDLE_REUSE_AFTER_MS: '500',
    },
    stdio: 'ignore',
  })
  const client = await connectManager(port)
  try {
    const sessionsWithProcesses: { id: string; pid: number }[] = []
    for (let index = 0; index < 4; index += 1) {
      const opened = await client.request('open', {
        cwd: process.cwd(),
        name: `Reload ${index}`,
        sessionPath: join(directory, `reload-${index}.jsonl`),
      })
      assert.equal(opened.ok, true)
      const id = sessionId(opened)
      const pid = processId(
        await client.request('command', {
          sessionId: id,
          command: { type: 'process_id_test' },
        }),
      )
      sessionsWithProcesses.push({ id, pid })
    }
    assert.equal(new Set(sessionsWithProcesses.map(({ pid }) => pid)).size, 4)
    const target = sessionsWithProcesses[3]

    // Four sessions keep three idle processes reusable, so a reload must not settle for one.
    await new Promise((resolve) => setTimeout(resolve, 550))
    const reloaded = await client.request('reload', { sessionId: target.id })
    assert.equal(reloaded.ok, true)
    assert.equal(sessionId(reloaded), target.id)
    const reloadedPid = processId(
      await client.request('command', {
        sessionId: target.id,
        command: { type: 'process_id_test' },
      }),
    )
    assert.notEqual(reloadedPid, target.pid)
    assert.equal(sessionsWithProcesses.some(({ pid }) => pid === reloadedPid), false)
    const listed = await client.request('list', {})
    assert.equal(sessionStatus(listed, target.id), 'idle')
    assert.equal(sessionPath(listed, target.id), join(directory, 'reload-3.jsonl'))

    const prompted = await client.request('command', {
      sessionId: target.id,
      command: { type: 'prompt', message: 'Keep working' },
    })
    assert.equal(prompted.ok, true)
    const refused = await client.request('reload', { sessionId: target.id })
    assert.equal(refused.ok, false)
    assert.match(refused.error ?? '', /settle/)
  } finally {
    client.close()
    await stopProcess(manager)
    await rm(directory, { force: true, recursive: true })
  }
})

test(
  'resumes an idle-closed session under the same id on reopen or prompt',
  { timeout: 10_000 },
  async () => {
    const directory = await mkdtemp(join(tmpdir(), 'pi-manager-'))
    const port = 45_000 + (process.pid % 10_000)
    await writeFakePi(directory)
    const manager = spawn(process.execPath, ['server/manager.ts'], {
      cwd: process.cwd(),
      env: {
        ...process.env,
        PATH: `${fakePiBin(directory)}${delimiter}${process.env.PATH}`,
        PI_LIVECRAFT_MANAGER_PORT: String(port),
        PI_LIVECRAFT_IDLE_SHUTDOWN_AFTER_MS: '0',
      },
      stdio: 'ignore',
    })
    const client = await connectManager(port)
    const waitForExit = async (id: string): Promise<void> => {
      for (let attempt = 0; attempt < 100; attempt += 1) {
        if (sessionStatus(await client.request('list', {}), id) === 'exited') return
        await new Promise((resolve) => setTimeout(resolve, 50))
      }
      assert.fail('Session was not released by the idle sweep')
    }
    try {
      const path = join(directory, 'resumed.jsonl')
      const opened = await client.request('open', {
        cwd: process.cwd(),
        name: 'Resumed',
        sessionPath: path,
      })
      const id = sessionId(opened)
      await waitForExit(id)

      // Reads still fail fast, so no read path can respawn the released process.
      const read = await client.request('command', {
        sessionId: id,
        command: { type: 'get_commands' },
      })
      assert.equal(read.ok, false)
      assert.equal(liveProcesses(await client.request('pi_processes', {})), 0)

      // Reopening resumes the persisted history under the same id.
      const reopened = await client.request('open', {
        cwd: process.cwd(),
        name: 'Resumed',
        sessionPath: path,
      })
      assert.equal(reopened.ok, true)
      assert.equal(sessionId(reopened), id)
      await waitForExit(id)

      // A prompt to the closed session resumes it before the command is delivered.
      const prompted = await client.request('command', {
        sessionId: id,
        command: { type: 'prompt', message: 'Continue after automatic close' },
      })
      assert.equal(prompted.ok, true)
      const listed = await client.request('list', {})
      assert.equal(sessionStatus(listed, id), 'running')
      assert.equal(sessionPath(listed, id), path)
    } finally {
      client.close()
      await stopProcess(manager)
      await rm(directory, { force: true, recursive: true })
    }
  },
)

test('tracks the new Pi session file after forking', { timeout: 10_000 }, async () => {
  const directory = await mkdtemp(join(tmpdir(), 'pi-manager-'))
  const port = 45_000 + (process.pid % 10_000)
  await writeFakePi(directory)
  const manager = spawn(process.execPath, ['server/manager.ts'], {
    cwd: process.cwd(),
    env: {
      ...process.env,
      PATH: `${fakePiBin(directory)}${delimiter}${process.env.PATH}`,
      PI_LIVECRAFT_MANAGER_PORT: String(port),
    },
    stdio: 'ignore',
  })
  const client = await connectManager(port)
  try {
    const originalPath = join(directory, 'original.jsonl')
    const opened = await client.request('open', {
      cwd: process.cwd(),
      name: 'Original',
      sessionPath: originalPath,
    })
    const id = sessionId(opened)

    const forked = await client.request('command', {
      sessionId: id,
      command: { type: 'fork', entryId: 'user-1' },
    })

    assert.equal(forked.ok, true)
    const forkedPath = sessionPath(await client.request('list', {}), id)
    assert.equal(typeof forkedPath, 'string')
    assert.notEqual(forkedPath, originalPath)
  } finally {
    client.close()
    await stopProcess(manager)
    await rm(directory, { force: true, recursive: true })
  }
})

test('completes a manual compact without timeout', { timeout: 10_000 }, async () => {
  const directory = await mkdtemp(join(tmpdir(), 'pi-manager-'))
  const port = 45_000 + (process.pid % 10_000)
  await writeFakePi(directory)
  const manager = spawn(process.execPath, ['server/manager.ts'], {
    cwd: process.cwd(),
    env: {
      ...process.env,
      PATH: `${fakePiBin(directory)}${delimiter}${process.env.PATH}`,
      PI_LIVECRAFT_MANAGER_PORT: String(port),
    },
    stdio: 'ignore',
  })
  const client = await connectManager(port)
  try {
    const opened = await client.request('open', {
      cwd: process.cwd(),
      name: 'Active',
      sessionPath: join(directory, 'active.jsonl'),
    })
    const compactionStart = client.waitForEvent((event) => event.event === 'pi')
    const compactResponse = await client.request('command', {
      sessionId: sessionId(opened),
      command: { type: 'compact' },
    })
    assert.equal(compactResponse.ok, true)
    const startEvent = await compactionStart
    assert.equal(isObject(startEvent.data) && startEvent.data.type, 'compaction_start')
  } finally {
    client.close()
    await stopProcess(manager)
    await rm(directory, { force: true, recursive: true })
  }
})

test(
  'keeps a successful threshold compaction active until Pi settles',
  { timeout: 10_000 },
  async () => {
    const directory = await mkdtemp(join(tmpdir(), 'pi-manager-'))
    const port = 45_000 + (process.pid % 10_000)
    await writeFakePi(directory)
    const manager = spawn(process.execPath, ['server/manager.ts'], {
      cwd: process.cwd(),
      env: {
        ...process.env,
        PATH: `${fakePiBin(directory)}${delimiter}${process.env.PATH}`,
        PI_LIVECRAFT_MANAGER_PORT: String(port),
      },
      stdio: 'ignore',
    })
    const client = await connectManager(port)
    try {
      const opened = await client.request('open', {
        cwd: process.cwd(),
        name: 'Continuing',
        sessionPath: join(directory, 'continuing.jsonl'),
      })
      const id = sessionId(opened)
      const continued = await client.request('command', {
        sessionId: id,
        command: { type: 'compaction_continuation_test' },
      })
      assert.equal(continued.ok, true)
      assert.equal(sessionStatus(await client.request('list', {}), id), 'running')

      const settled = await client.request('command', {
        sessionId: id,
        command: { type: 'compaction_settled_test' },
      })
      assert.equal(settled.ok, true)
      assert.equal(sessionStatus(await client.request('list', {}), id), 'idle')
    } finally {
      client.close()
      await stopProcess(manager)
      await rm(directory, { force: true, recursive: true })
    }
  },
)

test('closes a Pi session without deleting its manager summary', { timeout: 10_000 }, async () => {
  const directory = await mkdtemp(join(tmpdir(), 'pi-manager-'))
  const port = 45_000 + (process.pid % 10_000)
  await writeFakePi(directory)
  const manager = spawn(process.execPath, ['server/manager.ts'], {
    cwd: process.cwd(),
    env: {
      ...process.env,
      PATH: `${fakePiBin(directory)}${delimiter}${process.env.PATH}`,
      PI_LIVECRAFT_MANAGER_PORT: String(port),
    },
    stdio: 'ignore',
  })
  const client = await connectManager(port)
  try {
    const opened = await client.request('open', {
      cwd: process.cwd(),
      name: 'Closable',
      sessionPath: join(directory, 'closable.jsonl'),
    })
    const exited = client.waitForEvent(
      (event) => event.event === 'session_exited' && event.sessionId === sessionId(opened),
    )
    const closed = await client.request('close', { sessionId: sessionId(opened) })
    assert.equal(closed.ok, true)
    await exited
    assert.equal(sessionStatus(await client.request('list', {}), sessionId(opened)), 'exited')
  } finally {
    client.close()
    await stopProcess(manager)
    await rm(directory, { force: true, recursive: true })
  }
})

test(
  'reports every Pi process, its pool state, and its RPC counters',
  { timeout: 10_000 },
  async () => {
    const directory = await mkdtemp(join(tmpdir(), 'pi-manager-'))
    const port = 45_000 + (process.pid % 10_000)
    await writeFakePi(directory)
    const manager = spawn(process.execPath, ['server/manager.ts'], {
      cwd: process.cwd(),
      env: {
        ...process.env,
        PATH: `${fakePiBin(directory)}${delimiter}${process.env.PATH}`,
        PI_LIVECRAFT_MANAGER_PORT: String(port),
      },
      stdio: 'ignore',
    })
    const client = await connectManager(port)
    try {
      const opened = await client.request('open', {
        cwd: process.cwd(),
        name: 'Reportable',
        sessionPath: join(directory, 'reportable.jsonl'),
      })
      assert.equal(opened.ok, true, JSON.stringify(opened))
      const inventory = await client.request('pi_processes', {})
      assert.equal(inventory.ok, true)
      if (!isObject(inventory.data) || !Array.isArray(inventory.data.processes)) {
        throw new Error('Invalid process inventory')
      }
      assert.equal(inventory.data.processes.length, 1)
      const record = inventory.data.processes[0]
      assert.ok(isObject(record))
      assert.equal(record.sessionId, sessionId(opened))
      assert.equal(record.sessionName, 'Reportable')
      assert.ok(Number.isInteger(record.pid) && (record.pid as number) > 0)
      assert.equal(record.status, 'idle')
      assert.equal(record.cwd, process.cwd())
      assert.equal(record.switching, false)
      assert.equal(record.inFlightRequests, 0)
      assert.equal(record.switches, 0)
      assert.ok(typeof record.idleSince === 'number')
      // Opening a session always performs one get_state, so the ledger cannot be empty.
      assert.ok(
        Array.isArray(record.rpcTotals)
          && record.rpcTotals.some((row: unknown) =>
            isObject(row) && row.command === 'get_state'
            && typeof row.count === 'number' && row.count >= 1
          ),
      )

      assert.equal(inventory.data.spawned, 1)
      assert.equal(inventory.data.reused, 0)
      assert.equal(inventory.data.closed, 0)
      // The session claims its own child, so nothing is reported as unattached.
      assert.deepEqual(inventory.data.children, [])

      const exited = client.waitForEvent(
        (event) => event.event === 'session_exited' && event.sessionId === sessionId(opened),
      )
      await client.request('close', { sessionId: sessionId(opened) })
      await exited
      const afterClose = await client.request('pi_processes', {})
      if (!isObject(afterClose.data) || !Array.isArray(afterClose.data.processes)) {
        throw new Error('Invalid process inventory')
      }
      // Exited session records stay resumable in the manager, but there is no process left to
      // inventory, so neither a normal row nor an unattached child is reported.
      assert.deepEqual(afterClose.data.processes, [])
      assert.equal(afterClose.data.closed, 1)
      assert.deepEqual(afterClose.data.children, [])
    } finally {
      client.close()
      await stopProcess(manager)
      await rm(directory, { force: true, recursive: true })
    }
  },
)

test('renames a persisted session through Pi RPC', { timeout: 10_000 }, async () => {
  const directory = await mkdtemp(join(tmpdir(), 'pi-manager-'))
  const port = 45_000 + (process.pid % 10_000)
  await writeFakePi(directory)
  const manager = spawn(process.execPath, ['server/manager.ts'], {
    cwd: process.cwd(),
    env: {
      ...process.env,
      PATH: `${fakePiBin(directory)}${delimiter}${process.env.PATH}`,
      PI_LIVECRAFT_MANAGER_PORT: String(port),
    },
    stdio: 'ignore',
  })
  const client = await connectManager(port)
  try {
    const renamed = await client.request('rename', {
      cwd: process.cwd(),
      name: 'Renamed session',
      sessionPath: join(directory, 'archived.jsonl'),
    })
    assert.equal(renamed.ok, true)
    assert.deepEqual(renamed.data, { name: 'Renamed session' })
  } finally {
    client.close()
    await stopProcess(manager)
    await rm(directory, { force: true, recursive: true })
  }
})

test('attributes Pi processes and RPCs to the forwarded request origin', {
  timeout: 10_000,
}, async () => {
  const directory = await mkdtemp(join(tmpdir(), 'pi-manager-'))
  const port = 45_000 + (process.pid % 10_000)
  await writeFakePi(directory)
  const manager = spawn(process.execPath, ['server/manager.ts'], {
    cwd: process.cwd(),
    env: {
      ...process.env,
      PATH: `${fakePiBin(directory)}${delimiter}${process.env.PATH}`,
      PI_LIVECRAFT_MANAGER_PORT: String(port),
    },
    stdio: 'ignore',
  })
  const client = await connectManager(port)
  try {
    const renamed = await client.request('rename', {
      cwd: process.cwd(),
      name: 'Renamed session',
      sessionPath: join(directory, 'archived.jsonl'),
      origin: { route: 'sessions/rename', cause: 'test:rename' },
    })
    assert.equal(renamed.ok, true)

    const diagnostics = await client.request('diagnostics', {})
    assert.equal(diagnostics.ok, true)
    const operations = diagnostics.data as OperationsSnapshot
    assert.equal(operations.totals['pi-process:session']?.count, 1)
    assert.equal(operations.totals['pi-rpc:set_session_name']?.count, 1)
    assert.deepEqual(operations.triggers['sessions/rename \u2190 test:rename'], {
      requests: 1,
      operations: 2,
    })
  } finally {
    client.close()
    await stopProcess(manager)
    await rm(directory, { force: true, recursive: true })
  }
})

test('renames a live session through its managed Pi process', { timeout: 10_000 }, async () => {
  const directory = await mkdtemp(join(tmpdir(), 'pi-manager-'))
  const port = 45_000 + (process.pid % 10_000)
  await writeFakePi(directory)
  const manager = spawn(process.execPath, ['server/manager.ts'], {
    cwd: process.cwd(),
    env: {
      ...process.env,
      PATH: `${fakePiBin(directory)}${delimiter}${process.env.PATH}`,
      PI_LIVECRAFT_MANAGER_PORT: String(port),
    },
    stdio: 'ignore',
  })
  const client = await connectManager(port)
  try {
    const opened = await client.request('open', {
      cwd: process.cwd(),
      name: 'Original session',
      sessionPath: join(directory, 'live.jsonl'),
    })
    const id = sessionId(opened)
    const renamedEvent = client.waitForEvent(
      (event) =>
        event.event === 'pi' && event.sessionId === id
        && isObject(event.data) && event.data.type === 'session_info_changed'
        && event.data.name === 'Renamed session',
    )
    const renamed = await client.request('rename', {
      cwd: process.cwd(),
      name: 'Renamed session',
      sessionPath: join(directory, 'live.jsonl'),
    })
    assert.equal(renamed.ok, true)
    await renamedEvent
    assert.equal(sessionName(await client.request('list', {}), id), 'Renamed session')
  } finally {
    client.close()
    await stopProcess(manager)
    await rm(directory, { force: true, recursive: true })
  }
})

test('persists a fallback title once for unnamed sessions', { timeout: 10_000 }, async () => {
  const directory = await mkdtemp(join(tmpdir(), 'pi-manager-'))
  const port = 45_000 + (process.pid % 10_000)
  await writeFakePi(directory)
  const manager = spawn(process.execPath, ['server/manager.ts'], {
    cwd: process.cwd(),
    env: {
      ...process.env,
      PATH: `${fakePiBin(directory)}${delimiter}${process.env.PATH}`,
      PI_LIVECRAFT_MANAGER_PORT: String(port),
    },
    stdio: 'ignore',
  })
  const client = await connectManager(port)
  const prompt = (id: string, message: string): Promise<ManagerResponse> =>
    client.request('command', { sessionId: id, command: { type: 'prompt', message } })
  const names = (id: string): unknown[] =>
    client
      .takeEvents((event) =>
        event.event === 'pi' && event.sessionId === id
        && isObject(event.data) && event.data.type === 'session_info_changed'
      )
      .map((event) => isObject(event.data) ? event.data.name : undefined)
  try {
    const created = sessionId(await client.request('create', { cwd: process.cwd() }))
    // Slash commands and image-only prompts carry no title text.
    assert.equal((await prompt(created, '/handled')).ok, true)
    assert.equal((await prompt(created, '  ')).ok, true)
    assert.deepEqual(names(created), [])
    assert.equal((await prompt(created, 'Fix the flaky login test in the auth suite')).ok, true)
    assert.deepEqual(names(created), ['Fix the flaky login test in the auth…'])
    assert.equal((await prompt(created, 'A later prompt must not rename')).ok, true)
    assert.deepEqual(names(created), [])
    assert.equal(
      sessionName(await client.request('list', {}), created),
      'Fix the flaky login test in the auth…',
    )

    // A reopened unnamed session persists the title the session scan already shows.
    const reopened = sessionId(
      await client.request('open', {
        cwd: process.cwd(),
        name: 'Original first prompt',
        sessionPath: join(directory, 'unnamed.jsonl'),
      }),
    )
    assert.equal((await prompt(reopened, 'Continue')).ok, true)
    assert.deepEqual(names(reopened), ['Original first prompt'])

    // A session Pi already named is left alone.
    const named = sessionId(
      await client.request('open', {
        cwd: process.cwd(),
        name: 'Persisted name',
        sessionPath: join(directory, 'persisted-name.jsonl'),
      }),
    )
    assert.equal((await prompt(named, 'Continue')).ok, true)
    assert.deepEqual(names(named), [])
  } finally {
    client.close()
    await stopProcess(manager)
    await rm(directory, { force: true, recursive: true })
  }
})

test(
  'restarts an exited Pi session under the same id when reopening it',
  { timeout: 10_000 },
  async () => {
    const directory = await mkdtemp(join(tmpdir(), 'pi-manager-'))
    const port = 45_000 + (process.pid % 10_000)
    await writeFakePi(directory)
    const manager = spawn(process.execPath, ['server/manager.ts'], {
      cwd: process.cwd(),
      env: {
        ...process.env,
        PATH: `${fakePiBin(directory)}${delimiter}${process.env.PATH}`,
        PI_LIVECRAFT_MANAGER_PORT: String(port),
      },
      stdio: 'ignore',
    })
    const client = await connectManager(port)
    try {
      const first = await client.request('open', {
        cwd: process.cwd(),
        name: 'Archived',
        sessionPath: join(directory, 'archived.jsonl'),
      })
      assert.equal(first.ok, true)

      const stopped = await client.request('command', {
        sessionId: sessionId(first),
        command: { type: 'quit_test' },
      })
      assert.equal(stopped.ok, false)

      const reopened = await client.request('open', {
        cwd: process.cwd(),
        name: 'Archived',
        sessionPath: join(directory, 'archived.jsonl'),
      })
      assert.equal(reopened.ok, true)
      // The browser's selection and remembered ids stay valid across the restart.
      assert.equal(sessionId(reopened), sessionId(first))
    } finally {
      client.close()
      await stopProcess(manager)
      await rm(directory, { force: true, recursive: true })
    }
  },
)

test('improves a prompt with the isolated profile default model', { timeout: 10_000 }, async () => {
  const directory = await mkdtemp(join(tmpdir(), 'pi-manager-'))
  const port = 45_000 + (process.pid % 10_000)
  await writeFakePi(directory)
  const profile = await writeIsolatedProfile(directory, 'cheap')
  const manager = spawn(process.execPath, ['server/manager.ts'], {
    cwd: process.cwd(),
    env: {
      ...process.env,
      PATH: `${fakePiBin(directory)}${delimiter}${process.env.PATH}`,
      PI_LIVECRAFT_MANAGER_PORT: String(port),
      PI_LIVECRAFT_ISOLATED_AGENT_DIR: profile,
    },
    stdio: 'ignore',
  })
  const client = await connectManager(port)
  try {
    const opened = await client.request('open', {
      cwd: process.cwd(),
      name: 'Active',
      sessionPath: join(directory, 'active.jsonl'),
    })
    const improved = await client.request('improve_prompt', {
      sessionId: sessionId(opened),
      prompt: 'Fix it',
    })
    assert.deepEqual(improved.data, {
      prompt: 'Fix the failing behavior and validate the result.',
      cost: 0.0042,
    })
  } finally {
    client.close()
    await stopProcess(manager)
    await rm(directory, { force: true, recursive: true })
  }
})

test('improves a prompt with a direction preset', { timeout: 10_000 }, async () => {
  const directory = await mkdtemp(join(tmpdir(), 'pi-manager-'))
  const port = 45_000 + (process.pid % 10_000)
  // The profile default is the costlier model, so selecting it proves the profile default wins over the cheapest fallback.
  await writeFakePi(directory, false, false, 'expensive')
  const profile = await writeIsolatedProfile(directory, 'expensive')
  const manager = spawn(process.execPath, ['server/manager.ts'], {
    cwd: process.cwd(),
    env: {
      ...process.env,
      PATH: `${fakePiBin(directory)}${delimiter}${process.env.PATH}`,
      PI_LIVECRAFT_MANAGER_PORT: String(port),
      PI_LIVECRAFT_ISOLATED_AGENT_DIR: profile,
    },
    stdio: 'ignore',
  })
  const client = await connectManager(port)
  try {
    const opened = await client.request('open', {
      cwd: process.cwd(),
      name: 'Active',
      sessionPath: join(directory, 'active.jsonl'),
    })
    const improved = await client.request('improve_prompt', {
      sessionId: sessionId(opened),
      prompt: 'Fix it',
      direction: 'ideate',
    })
    assert.deepEqual(improved.data, {
      prompt: 'Fix the failing behavior and validate the result.',
      cost: 0.0042,
    })
  } finally {
    client.close()
    await stopProcess(manager)
    await rm(directory, { force: true, recursive: true })
  }
})

async function writeFakePi(
  directory: string,
  emitStartupEvent = false,
  emitSwitchEvent = false,
  expectedIsolatedModel = 'cheap',
): Promise<void> {
  const source = `#!/usr/bin/env node
import readline from 'node:readline'
const isolated = process.argv.includes('--no-session')
const sessionDirectory = ${JSON.stringify(directory)}
const sessionArgument = process.argv.indexOf('--session')
const sessionIdArgument = process.argv.indexOf('--session-id')
let sessionPath = sessionArgument !== -1
  ? process.argv[sessionArgument + 1]
  : sessionIdArgument !== -1
  ? sessionDirectory + '/' + process.argv[sessionIdArgument + 1] + '.jsonl'
  : ''
let createdSessionCount = 0
// A path containing 'persisted-name' models a session file that already carries a name.
const persistedName = (path) => path.includes('persisted-name') ? 'Persisted name' : undefined
let sessionName = persistedName(sessionPath)
const expectedExtensions = ${
    JSON.stringify([
      join(process.cwd(), 'pi-extensions/ask-user-question.ts'),
      join(process.cwd(), 'pi-extensions/quotas.ts'),
      join(process.cwd(), 'pi-extensions/basalt/index.ts'),
      join(process.cwd(), 'pi-extensions/copilot-rate-limits.ts'),
      join(process.cwd(), 'pi-extensions/compaction-telemetry.ts'),
      join(process.cwd(), 'pi-extensions/shub-agents/index.ts'),
      join(process.cwd(), 'pi-extensions/response-controls.ts'),
      join(process.cwd(), 'pi-extensions/session-environment.ts'),
      join(process.cwd(), 'pi-extensions/browser-session.ts'),
    ])
  }
const extensionPaths = process.argv.flatMap((argument, index) =>
  argument === '--extension' ? [process.argv[index + 1]] : []
)
if (isolated) {
  const agentDir = process.env.PI_CODING_AGENT_DIR
  if (!agentDir || !agentDir.includes('livecraft-isolated')) throw new Error('PI_CODING_AGENT_DIR must point to an isolated profile, got ' + agentDir)
  for (const flag of ['--no-tools', '--no-extensions', '--no-skills', '--no-prompt-templates', '--no-themes', '--no-context-files']) {
    if (!process.argv.includes(flag)) throw new Error('Missing isolation flag: ' + flag)
  }
  // The built-in llama.cpp extension is the only one an isolated process may load: it registers
  // the provider whose models a running llama.cpp router publishes.
  const unexpectedExtensions = extensionPaths.filter((path) => path !== 'builtin:llama.cpp')
  if (unexpectedExtensions.length > 0) {
    throw new Error('Invalid isolated extension: ' + JSON.stringify(unexpectedExtensions))
  }
  if (!extensionPaths.includes('builtin:llama.cpp')) throw new Error('Missing built-in provider extension')
  if (process.argv[process.argv.indexOf('--thinking') + 1] !== 'off') throw new Error('Thinking is enabled')
  const systemPrompt = process.argv[process.argv.indexOf('--system-prompt') + 1]
  if (!systemPrompt.includes('task editor')) throw new Error('Missing task editor system prompt')
  if (!systemPrompt.includes('Add no new facts')) throw new Error('Missing no-invention rule')
  if (!systemPrompt.includes('direct instructions')) throw new Error('Missing actionable-rewrite rule')
  if (!systemPrompt.includes('return it unchanged')) throw new Error('Missing unchanged-prompt rule')
} else {
  if (process.argv.includes('--no-extensions')) {
    throw new Error('Persistent sessions must allow ambient extension discovery')
  }
  if (JSON.stringify(extensionPaths) !== JSON.stringify(expectedExtensions)) {
    throw new Error('Unexpected persistent extensions: ' + JSON.stringify(extensionPaths))
  }
}
const emitStartupEvent = ${emitStartupEvent}
const emitSwitchEvent = ${emitSwitchEvent}
let streaming = false
readline.createInterface({ input: process.stdin }).on('line', (line) => {
  const command = JSON.parse(line)
  if (command.type === 'quit_test') process.exit(0)
  if (!isolated && command.type === 'process_id_test') {
    console.log(JSON.stringify({ type: 'response', id: command.id, success: true, data: { pid: process.pid } }))
    return
  }
  if (!isolated && command.type === 'new_session') {
    createdSessionCount += 1
    sessionPath = sessionDirectory + '/new-' + process.pid + '-' + createdSessionCount + '.jsonl'
    sessionName = undefined
    streaming = false
    console.log(JSON.stringify({ type: 'response', id: command.id, success: true, data: { cancelled: false } }))
    return
  }
  if (!isolated && command.type === 'switch_session') {
    sessionPath = command.sessionPath
    sessionName = persistedName(sessionPath)
    streaming = false
    if (emitSwitchEvent) {
      console.log(JSON.stringify({ type: 'extension_ui_request', method: 'notify', message: 'Switched' }))
    }
    console.log(JSON.stringify({ type: 'response', id: command.id, success: true, data: { cancelled: false } }))
    return
  }
  if (!isolated && command.type === 'fork') {
    if (command.entryId !== 'user-1') throw new Error('Unexpected fork entry ID')
    createdSessionCount += 1
    sessionPath = sessionDirectory + '/fork-' + process.pid + '-' + createdSessionCount + '.jsonl'
    console.log(JSON.stringify({ type: 'response', id: command.id, success: true, data: { text: 'Original prompt', cancelled: false } }))
    return
  }
  if (!isolated && command.type === 'set_session_name') {
    sessionName = command.name
    console.log(JSON.stringify({ type: 'session_info_changed', name: command.name }))
    console.log(JSON.stringify({ type: 'response', id: command.id, success: true, data: {} }))
    return
  }
  if (!isolated && command.type === 'hold_test') {
    setTimeout(() => console.log(JSON.stringify({ type: 'response', id: command.id, success: true, data: {} })), 150)
    return
  }
  if (!isolated && command.type === 'compaction_continuation_test') {
    console.log(JSON.stringify({ type: 'compaction_start', reason: 'threshold' }))
    console.log(JSON.stringify({ type: 'compaction_end', reason: 'threshold', aborted: false, willRetry: false, result: { summary: 'Checkpoint' } }))
    console.log(JSON.stringify({ type: 'response', id: command.id, success: true, data: {} }))
    return
  }
  if (!isolated && command.type === 'compaction_settled_test') {
    console.log(JSON.stringify({ type: 'agent_settled', aborted: false }))
    console.log(JSON.stringify({ type: 'response', id: command.id, success: true, data: {} }))
    return
  }
  if (!isolated && command.type === 'compact') {
    console.log(JSON.stringify({ type: 'compaction_start' }))
    setTimeout(() => {
      console.log(JSON.stringify({ type: 'response', id: command.id, success: true, data: {} }))
      setTimeout(() => console.log(JSON.stringify({ type: 'compaction_end' })), 5)
    }, 50)
    return
  }
  if (isolated && command.type === 'get_available_models') {
    console.log(JSON.stringify({ type: 'response', id: command.id, success: true, data: { models: [
      { id: 'expensive', provider: 'test', reasoning: false, cost: { input: 1, output: 5 } },
      { id: 'cheap', provider: 'test', reasoning: false, cost: { input: 2, output: 1 } }
    ] } }))
    return
  }
  if (isolated && command.type === 'set_model' && command.modelId !== ${
    JSON.stringify(expectedIsolatedModel)
  }) throw new Error('Wrong model selected')
  if (isolated && command.type === 'prompt') {
    if (command.message !== '<user_prompt>\\nFix it\\n</user_prompt>') throw new Error('Prompt was not delimited')
    console.log(JSON.stringify({ type: 'response', id: command.id, success: true }))
    setTimeout(() => console.log(JSON.stringify({ type: 'agent_settled' })), 5)
    return
  }
  if (isolated && command.type === 'get_session_stats') {
    console.log(JSON.stringify({ type: 'response', id: command.id, success: true, data: { cost: 0.0042 } }))
    return
  }
  if (isolated && command.type === 'get_messages') {
    console.log(JSON.stringify({ type: 'response', id: command.id, success: true, data: { messages: [
      { role: 'assistant', content: [{ type: 'text', text: 'Fix the failing behavior and validate the result.' }] }
    ] } }))
    return
  }
  if (!isolated && command.type === 'prompt') {
    if (command.message === '/select') {
      console.log(JSON.stringify({ type: 'extension_ui_request', id: 'select-test', method: 'select', title: 'Select an agent', options: ['worker'] }))
    } else {
      streaming = command.message !== '/handled'
    }
    console.log(JSON.stringify({ type: 'response', id: command.id, success: true, data: {} }))
    return
  }
  const brokenState = sessionPath.includes('broken')
  const data = command.type === 'get_state'
    ? (brokenState
      ? {}
      : { sessionFile: sessionPath, sessionName, isStreaming: streaming, isCompacting: false, pendingMessageCount: 0 })
    : {}
  if (command.type === 'get_state' && emitStartupEvent) {
    console.log(JSON.stringify({ type: 'extension_ui_request', method: 'notify', message: 'Starting' }))
    setTimeout(() => console.log(JSON.stringify({ type: 'response', id: command.id, success: true, data })), 100)
    return
  }
  console.log(JSON.stringify({ type: 'response', id: command.id, success: true, data }))
})
`
  if (process.platform === 'win32') {
    const packageRoot = join(directory, 'node_modules', '@earendil-works', 'pi-coding-agent')
    const bin = fakePiBin(directory)
    await mkdir(join(packageRoot, 'dist'), { recursive: true })
    await mkdir(bin, { recursive: true })
    await writeFile(
      join(packageRoot, 'package.json'),
      JSON.stringify({ bin: { pi: 'dist/cli.mjs' } }),
    )
    await writeFile(join(packageRoot, 'dist', 'cli.mjs'), source)
    await writeFile(join(bin, 'pi.cmd'), '@echo off')
    return
  }
  const path = join(directory, 'pi')
  await writeFile(path, source)
  await chmod(path, 0o755)
}

/** Writes an isolated Pi profile whose default model is `defaultModelId`, keeping prompts independent of the developer's profile. */
async function writeIsolatedProfile(directory: string, defaultModelId: string): Promise<string> {
  const profile = join(directory, 'livecraft-isolated-profile')
  await mkdir(profile, { recursive: true })
  await writeFile(
    join(profile, 'settings.json'),
    JSON.stringify({ defaultProvider: 'test', defaultModel: defaultModelId }),
  )
  return profile
}

function fakePiBin(directory: string): string {
  return process.platform === 'win32' ? join(directory, 'node_modules', '.bin') : directory
}

interface ManagerResponse {
  kind: 'response'
  id: string
  ok: boolean
  data?: unknown
  error?: string
}

interface ManagerEvent {
  kind: 'event'
  event: string
  sessionId: string
  data?: unknown
}

async function connectManager(
  port: number,
): Promise<
  {
    request: (action: string, fields: Record<string, unknown>) => Promise<ManagerResponse>
    waitForEvent: (predicate: (event: ManagerEvent) => boolean) => Promise<ManagerEvent>
    /** Removes and returns every already received event that matches. */
    takeEvents: (predicate: (event: ManagerEvent) => boolean) => ManagerEvent[]
    close: () => void
  }
> {
  const socket = await connectWithRetry(port)
  let buffer = ''
  let requestId = 0
  const pending = new Map<string, (response: ManagerResponse) => void>()
  const events: ManagerEvent[] = []
  const eventWaiters = new Set<() => void>()
  socket.on('data', (chunk) => {
    buffer += chunk.toString('utf8')
    const lines = buffer.split('\n')
    buffer = lines.pop() ?? ''
    for (const line of lines) {
      if (!line) continue
      const response: unknown = JSON.parse(line)
      if (isManagerResponse(response)) {
        pending.get(response.id)?.(response)
        pending.delete(response.id)
        continue
      }
      if (isManagerEvent(response)) {
        events.push(response)
        for (const notify of eventWaiters) notify()
      }
    }
  })

  return {
    request(action, fields) {
      const id = String(++requestId)
      return new Promise((resolve) => {
        pending.set(id, resolve)
        socket.write(`${JSON.stringify({ id, action, ...fields })}\n`)
      })
    },
    waitForEvent(predicate) {
      return new Promise((resolve, reject) => {
        const timeout = setTimeout(() => {
          eventWaiters.delete(check)
          reject(new Error('Timed out waiting for manager event'))
        }, 5_000)
        function check(): void {
          const index = events.findIndex(predicate)
          if (index === -1) return
          clearTimeout(timeout)
          eventWaiters.delete(check)
          resolve(events.splice(index, 1)[0])
        }
        eventWaiters.add(check)
        check()
      })
    },
    takeEvents(predicate) {
      const taken = events.filter(predicate)
      for (const event of taken) events.splice(events.indexOf(event), 1)
      return taken
    },
    close: () => socket.end(),
  }
}

/** Waits for asynchronous process output without relying on a fixed startup duration. */
async function waitFor(predicate: () => boolean): Promise<void> {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    if (predicate()) return
    await new Promise((resolve) => setTimeout(resolve, 25))
  }
  throw new Error('Timed out waiting for condition')
}

async function connectWithRetry(port: number): Promise<Socket> {
  // Manager startup competes with parallel integration workers on CI and developer machines.
  for (let attempt = 0; attempt < 100; attempt += 1) {
    try {
      return await new Promise<Socket>((resolve, reject) => {
        const socket = connect({ host: '127.0.0.1', port })
        socket.once('connect', () => resolve(socket))
        socket.once('error', reject)
      })
    } catch {
      await new Promise((resolve) => setTimeout(resolve, 25))
    }
  }
  throw new Error('Pi manager did not start')
}

function sessionId(response: ManagerResponse): string {
  if (!isObject(response.data) || typeof response.data.id !== 'string')
    throw new Error('Invalid session response')
  return response.data.id
}

function sessionStatus(response: ManagerResponse, id: string): unknown {
  if (!Array.isArray(response.data)) throw new Error('Invalid sessions response')
  const session = response.data.find((value) => isObject(value) && value.id === id)
  return isObject(session) ? session.status : undefined
}

function sessionName(response: ManagerResponse, id: string): unknown {
  if (!Array.isArray(response.data)) throw new Error('Invalid sessions response')
  const session = response.data.find((value) => isObject(value) && value.id === id)
  return isObject(session) ? session.name : undefined
}

function sessionPath(response: ManagerResponse, id: string): unknown {
  if (!Array.isArray(response.data)) throw new Error('Invalid sessions response')
  const session = response.data.find((value) => isObject(value) && value.id === id)
  return isObject(session) ? session.sessionPath : undefined
}

function processId(response: ManagerResponse): number {
  if (!isObject(response.data) || !isObject(response.data.data))
    throw new Error('Invalid Pi response')
  const pid = response.data.data.pid
  if (typeof pid !== 'number') throw new Error('Invalid Pi process id')
  return pid
}

/** Statuses of the inventory entries that still own a live Pi process, exited ones excluded. */
function liveStatuses(inventory: ManagerResponse): unknown[] {
  if (!isObject(inventory.data) || !Array.isArray(inventory.data.processes))
    throw new Error('Invalid process inventory')
  return inventory
    .data
    .processes
    .filter((process) => isObject(process) && process.status !== 'exited')
    .map((process) => (isObject(process) ? process.status : undefined))
}

function liveProcesses(inventory: ManagerResponse): number {
  return liveStatuses(inventory).length
}

function sessionPendingUi(response: ManagerResponse, id: string): unknown[] {
  if (!Array.isArray(response.data)) throw new Error('Invalid sessions response')
  const session = response.data.find((value) => isObject(value) && value.id === id)
  if (!isObject(session) || !Array.isArray(session.pendingUi)) return []
  return session.pendingUi
}

function isManagerResponse(value: unknown): value is ManagerResponse {
  return isObject(value) && value.kind === 'response' && typeof value.id === 'string'
    && typeof value.ok === 'boolean'
}

function isManagerEvent(value: unknown): value is ManagerEvent {
  return isObject(value) && value.kind === 'event' && typeof value.event === 'string'
    && typeof value.sessionId === 'string'
}
async function stopProcess(child: ReturnType<typeof spawn>): Promise<void> {
  if (child.exitCode !== null || !child.pid) return
  if (process.platform === 'win32') {
    const taskkill = spawn('taskkill.exe', ['/pid', String(child.pid), '/t', '/f'], {
      shell: false,
      stdio: 'ignore',
      windowsHide: true,
    })
    await once(taskkill, 'exit')
    return
  }
  child.kill('SIGTERM')
  await once(child, 'exit')
}

function once(process: ReturnType<typeof spawn>, event: 'exit'): Promise<void> {
  return new Promise((resolve) => process.once(event, () => resolve()))
}
