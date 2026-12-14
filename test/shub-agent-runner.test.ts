import assert, { deepEqual, equal, ok, rejects } from 'node:assert/strict'
import { test } from 'node:test'
import { chmod, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  applyShubEvent,
  createShubStream,
  namespacedChildCommand,
  pidNamespacesAvailable,
  probePidNamespace,
  progressText,
  runShubChild,
  shubChildArguments,
  shubCloseBrowser,
} from '../pi-extensions/shub-agents/runner.ts'
import { closeBrowserSession } from '../pi-extensions/shub-agents/browser-cleanup.ts'

const baseOptions = {
  extensions: ['/ext/fff.ts', '/ext/budget-guard.ts'],
  tools: ['fffind', 'ffgrep', 'read', 'bash'],
  task: 'Explain the session store',
  files: [],
  images: [],
  ownerSessionId: 'owner-id',
  agentName: 'research',
  sessionName: 'shub-agent/research: Explain the session store',
  systemPrompt: 'PROMPT',
  model: 'openrouter/z-ai/glm-5.3-flash',
  thinking: 'off',
}

test('child arguments persist a named session and load only the given extensions', () => {
  const args = shubChildArguments(baseOptions)

  ok(!args.includes('--no-session'), 'the child must persist its session')
  ok(args.includes('--no-extensions'), 'global extensions must not load into the child')
  ok(args.includes('--no-context-files'), 'child context files must stay disabled')
  deepEqual(args.slice(args.indexOf('--name'), args.indexOf('--name') + 2), [
    '--name',
    'shub-agent/research: Explain the session store',
  ])
  deepEqual(args.filter((_value, index) => args[index - 1] === '--extension'), [
    '/ext/fff.ts',
    '/ext/budget-guard.ts',
  ])
  equal(args[args.indexOf('--tools') + 1], 'fffind,ffgrep,read,bash')
  deepEqual(args.slice(args.indexOf('--print')), ['--print', 'Explain the session store'])
})

test('provider arguments do not change child isolation', () => {
  const args = shubChildArguments({
    ...baseOptions,
    providerArgs: ['--fff-mode', 'tools-only'],
  })

  ok(args.includes('--no-context-files'))
  deepEqual(args.slice(args.indexOf('--fff-mode'), args.indexOf('--fff-mode') + 2), [
    '--fff-mode',
    'tools-only',
  ])
})

test('images are passed as @path arguments before the task', () => {
  const args = shubChildArguments({
    ...baseOptions,
    images: ['/tmp/one.png', '/tmp/two.png'],
  })

  deepEqual(args.slice(args.indexOf('--print')), [
    '--print',
    '@/tmp/one.png',
    '@/tmp/two.png',
    'Explain the session store',
  ])
})

test('files are passed as @path arguments before the task', () => {
  const args = shubChildArguments({
    ...baseOptions,
    files: ['/tmp/one.md', '/tmp/two.md'],
  })

  deepEqual(args.slice(args.indexOf('--print')), [
    '--print',
    '@/tmp/one.md',
    '@/tmp/two.md',
    'Explain the session store',
  ])
})

test('files and images are passed together as @path arguments before the task', () => {
  const args = shubChildArguments({
    ...baseOptions,
    files: ['/tmp/one.md'],
    images: ['/tmp/one.png'],
  })

  deepEqual(args.slice(args.indexOf('--print')), [
    '--print',
    '@/tmp/one.md',
    '@/tmp/one.png',
    'Explain the session store',
  ])
})

test('an omitted model leaves model selection to the child configuration', () => {
  const args = shubChildArguments({ ...baseOptions, model: '' })
  ok(!args.includes('--model'))
})

test('only a run that is torn down closes its browser on exit', () => {
  equal(shubCloseBrowser({ tools: ['bash', 'read'] }), true)
  equal(shubCloseBrowser({ tools: ['bash', 'read'], keepOpen: false }), true)
  equal(
    shubCloseBrowser({ tools: ['bash', 'read'], keepOpen: true }),
    false,
    'a kept browser stays',
  )
  equal(shubCloseBrowser({ tools: ['fffind', 'read'] }), false, 'no shell, no browser')
})

test('a follow-up resumes the child session by id, after its display name', () => {
  const fresh = shubChildArguments(baseOptions)
  ok(!fresh.includes('--session-id'), 'a new run lets Pi choose the session')
  const resumed = shubChildArguments({
    ...baseOptions,
    sessionId: '01a26b4b-ce54-70bc-84f9-a44fdd9d41bf',
  })
  const name = resumed.indexOf('--name')
  deepEqual(resumed.slice(name, name + 4), [
    '--name',
    baseOptions.sessionName,
    '--session-id',
    '01a26b4b-ce54-70bc-84f9-a44fdd9d41bf',
  ])
})

test('the event stream yields the session id, counters, usage, and the answer', () => {
  const stream = createShubStream()

  equal(
    applyShubEvent(stream, JSON.stringify({ type: 'session', version: 3, id: 'abc-123' })),
    'session',
  )
  equal(applyShubEvent(stream, JSON.stringify({ type: 'turn_start' })), 'turn')
  equal(
    applyShubEvent(
      stream,
      JSON.stringify({ type: 'tool_execution_start', toolName: 'ffgrep', args: {} }),
    ),
    'tool',
  )
  applyShubEvent(
    stream,
    JSON.stringify({
      type: 'tool_execution_end',
      toolName: 'ffgrep',
      result: { content: [{ type: 'text', text: 'server/pi-session-store.ts:50' }] },
    }),
  )
  applyShubEvent(
    stream,
    JSON.stringify({
      type: 'message_end',
      message: {
        role: 'assistant',
        content: [{ type: 'text', text: 'The store scans one workspace folder.' }],
        usage: { totalTokens: 673, cost: { total: 0.000051 } },
      },
    }),
  )
  equal(
    applyShubEvent(
      stream,
      JSON.stringify({
        type: 'turn_end',
        message: {
          role: 'assistant',
          content: [{ type: 'text', text: 'The store scans one workspace folder.' }],
        },
        toolResults: [],
      }),
    ),
    'answer',
  )

  equal(stream.sessionId, 'abc-123')
  equal(stream.turnCount, 1)
  equal(stream.toolCount, 1)
  equal(stream.completedToolCount, 1)
  equal(stream.lastTool, 'ffgrep')
  equal(stream.totalTokens, 673)
  equal(stream.costUsd, 0.000051)
  equal(stream.output, 'The store scans one workspace folder.')
  ok(stream.evidence.includes('server/pi-session-store.ts:50'), 'tool evidence is retained')
})

test('keeps intermediate assistant messages out of the parent report', () => {
  const stream = createShubStream()
  applyShubEvent(
    stream,
    JSON.stringify({
      type: 'message_end',
      message: {
        role: 'assistant',
        content: [{ type: 'text', text: 'Let me inspect the files.' }],
      },
    }),
  )
  applyShubEvent(
    stream,
    JSON.stringify({
      type: 'message_end',
      message: {
        role: 'assistant',
        content: [{ type: 'text', text: 'Now I can synthesize this.' }],
      },
    }),
  )
  equal(stream.output, '')
  ok(stream.partialOutput.includes('Let me inspect the files.'))

  applyShubEvent(
    stream,
    JSON.stringify({
      type: 'turn_end',
      message: { role: 'assistant', content: [{ type: 'text', text: 'Final report.' }] },
      toolResults: [],
    }),
  )
  equal(stream.output, 'Final report.')
})

test('usage sums completed turns without counting cumulative streaming updates twice', () => {
  const stream = createShubStream()
  for (const totalTokens of [673, 2000]) {
    const usage = { totalTokens, cost: { total: 0.125 } }
    applyShubEvent(stream, JSON.stringify({ type: 'message_update', usage }))
    applyShubEvent(
      stream,
      JSON.stringify({
        type: 'message_end',
        message: { role: 'assistant', content: [], usage },
      }),
    )
  }
  equal(stream.totalTokens, 2673)
  equal(stream.costUsd, 0.25)
})

test('assistant output and partial diagnostics stay bounded', () => {
  const stream = createShubStream()
  for (let index = 0; index < 30; index++) {
    applyShubEvent(
      stream,
      JSON.stringify({
        type: 'message_end',
        message: {
          role: 'assistant',
          content: [{ type: 'text', text: 'x'.repeat(10_000) }],
        },
      }),
    )
  }
  ok(stream.partialOutput.length <= 100_000, 'partial output must be tail-capped')

  applyShubEvent(
    stream,
    JSON.stringify({
      type: 'turn_end',
      message: { role: 'assistant', content: [{ type: 'text', text: 'x'.repeat(100_001) }] },
      toolResults: [],
    }),
  )
  ok(stream.output.length <= 100_000, 'final output must be capped')
  ok(stream.output.endsWith('x'), 'the final report is preserved')
})

test('an already cancelled call never attempts to spawn a child', async () => {
  await rejects(
    runShubChild({
      ...baseOptions,
      piExecutable: '/nonexistent-pi-shub-agent',
      cwd: process.cwd(),
      effort: 'quick',
      softToolCalls: 6,
      hardToolCalls: 8,
      timeoutMs: 1000,
      maxOutputChars: 1000,
      signal: AbortSignal.abort(),
    }),
    /cancelled/,
  )
})

test('a browser-style cancellation keeps child tool output out of the error', async () => {
  const script = join(tmpdir(), `shub-fake-pi-private-${process.pid}.sh`)
  const evidence = JSON.stringify({
    type: 'tool_execution_end',
    toolName: 'bash',
    result: { content: [{ type: 'text', text: 'private browser snapshot' }] },
  })
  await writeFile(
    script,
    `#!/bin/sh\necho '{"type":"session","id":"fake"}'\necho '${evidence}'\nsleep 10\n`,
  )
  await chmod(script, 0o755)
  const controller = new AbortController()
  await rejects(
    runShubChild({
      ...baseOptions,
      piExecutable: script,
      cwd: process.cwd(),
      effort: 'quick',
      softToolCalls: 6,
      hardToolCalls: 8,
      timeoutMs: 5000,
      maxOutputChars: 1000,
      omitFailureEvidence: true,
      signal: controller.signal,
      onProgress: ({ completedToolCount }) => {
        if (completedToolCount > 0) controller.abort()
      },
    }),
    { message: 'shub-agent cancelled.\nChild session: fake' },
  )
})

test('malformed and unrelated lines are ignored', () => {
  const stream = createShubStream()

  equal(applyShubEvent(stream, 'not json'), undefined)
  equal(applyShubEvent(stream, ''), undefined)
  equal(applyShubEvent(stream, JSON.stringify({ type: 'agent_start' })), undefined)
  equal(stream.turnCount, 0)
})

test('progress reports the agent, tool budget, and soft-target warning', () => {
  const stream = createShubStream()
  stream.turnCount = 1
  const budget = { agentName: 'research', effort: 'standard', softToolCalls: 12, hardToolCalls: 16 }

  equal(progressText(stream, budget), 'research [standard]: turn 1...')

  stream.toolCount = 12
  stream.lastTool = 'read'
  ok(progressText(stream, budget).includes('research [standard]: read (12/12 target, 16 max)'))
  ok(progressText(stream, budget).includes('Target reached'))
})

test('flags a provider error when a child fails without producing a report', async () => {
  const script = join(tmpdir(), `shub-fake-pi-fail-${process.pid}.sh`)
  await writeFile(
    script,
    '#!/bin/sh\necho "{\\"type\\":\\"session\\",\\"id\\":\\"fake\\"}"\nexit 1\n',
  )
  await chmod(script, 0o755)

  const result = await runShubChild({
    ...baseOptions,
    piExecutable: script,
    cwd: process.cwd(),
    effort: 'quick',
    softToolCalls: 6,
    hardToolCalls: 8,
    timeoutMs: 5000,
    maxOutputChars: 1000,
  })

  equal(result.code, 1)
  equal(result.providerError, true)
})

test('a successful report is not a provider error', async () => {
  const script = join(tmpdir(), `shub-fake-pi-ok-${process.pid}.sh`)
  const turnEnd = JSON.stringify({
    type: 'turn_end',
    message: { role: 'assistant', content: [{ type: 'text', text: 'The final report.' }] },
  })
  await writeFile(script, `#!/bin/sh\necho '{"type":"session","id":"fake"}'\necho '${turnEnd}'\n`)
  await chmod(script, 0o755)

  const result = await runShubChild({
    ...baseOptions,
    piExecutable: script,
    cwd: process.cwd(),
    effort: 'quick',
    softToolCalls: 6,
    hardToolCalls: 8,
    timeoutMs: 5000,
    maxOutputChars: 1000,
  })

  equal(result.code, 0)
  equal(result.providerError, false)
  equal(result.text, 'The final report.')
})

test('a child command can be wrapped in its own PID namespace', () => {
  deepEqual(namespacedChildCommand('pi', ['--mode', 'json', '--print'], 1000, 1000), {
    command: 'unshare',
    args: [
      '--user',
      '--map-user=1000',
      '--map-group=1000',
      '--pid',
      '--fork',
      '--mount-proc',
      '--',
      'pi',
      '--mode',
      'json',
      '--print',
    ],
  })
})

test('namespaces need Linux, a uid, and a namespace unshare actually creates', async () => {
  const ok = {
    platform: 'linux' as const,
    env: {},
    uid: 1000,
    gid: 1000,
    run: () => Promise.resolve(),
  }
  equal(await probePidNamespace(ok), true)
  equal(
    await probePidNamespace({
      ...ok,
      run: () => Promise.reject(new Error('unshare failed: Operation not permitted')),
    }),
    false,
  )
  equal(await probePidNamespace({ ...ok, platform: 'darwin' }), false, 'not Linux')
  equal(await probePidNamespace({ ...ok, uid: undefined }), false, 'no uid')
  equal(await probePidNamespace({ ...ok, gid: undefined }), false, 'no gid')
  equal(
    await probePidNamespace({ ...ok, env: { PI_SHUB_PID_NAMESPACE: ' OFF ' } }),
    false,
    'the override forces the plain spawn',
  )
  const seen: string[][] = []
  await probePidNamespace({
    ...ok,
    run: (args) => {
      seen.push(args)
      return Promise.resolve()
    },
  })
  deepEqual(seen, [[
    '--user',
    '--map-user=1000',
    '--map-group=1000',
    '--pid',
    '--fork',
    '--mount-proc',
    '--',
    'true',
  ]], 'the probe is the same wrapper the child gets')
})

test('a child with a shell closes its browser session on exit and ignores one that is gone', () => {
  const calls: string[][] = []
  closeBrowserSession('livecraft-child', (args) => calls.push(args))
  closeBrowserSession(undefined, (args) => calls.push(args))
  assert.doesNotThrow(() =>
    closeBrowserSession('livecraft-child', () => {
      throw new Error('not open')
    })
  )
  deepEqual(calls, [['-s=livecraft-child', 'close']])
})

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

async function gone(pids: number[]): Promise<boolean[]> {
  const deadline = performance.now() + 3_000
  while (pids.some(alive) && performance.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
  return pids.map(alive)
}

test(
  'a run ends the processes it started, including a daemon that left the process group',
  { skip: process.platform !== 'linux' },
  async (t) => {
    if (!(await pidNamespacesAvailable())) {
      t.skip('no PID namespaces here')
      return
    }
    const script = join(tmpdir(), `shub-fake-pi-daemon-${process.pid}.sh`)
    const pidsFile = `${script}.pids`
    t.after(() => rm(script, { force: true }).then(() => rm(pidsFile, { force: true })))
    // Like a browser worker: a daemon that leaves the group, a plain background job, then a report.
    // The pause lets the daemon finish detaching before the child exits, so the fallback claim
    // below is about a daemon that is really outside the group.
    await writeFile(
      script,
      '#!/bin/sh\n'
        + `setsid sleep 60 >/dev/null 2>&1 </dev/null & echo "daemon $!" >> "${pidsFile}"\n`
        + `sleep 60 >/dev/null 2>&1 </dev/null & echo "job $!" >> "${pidsFile}"\n`
        + 'sleep 0.5\n'
        + 'echo \'{"type":"session","id":"fake"}\'\n'
        + 'echo \'{"type":"turn_end","message":{"role":"assistant","content":[{"type":"text","text":"done"}]}}\'\n',
    )
    await chmod(script, 0o755)
    const run = (pidNamespace: boolean) =>
      runShubChild({
        ...baseOptions,
        piExecutable: script,
        cwd: process.cwd(),
        effort: 'quick',
        softToolCalls: 6,
        hardToolCalls: 8,
        timeoutMs: 20_000,
        maxOutputChars: 1000,
        pidNamespace,
      })
    const pidsOf = async (): Promise<number[]> =>
      (await readFile(pidsFile, 'utf8'))
        .trim()
        .split('\n')
        .map((line) => Number(line.split(' ')[1]))

    const namespaced = await run(true)
    equal(namespaced.text, 'done')
    deepEqual(await gone(await pidsOf()), [false, false], 'daemon and job died with the run')

    // Without a namespace the group kill on exit still ends the job, but a daemon that left
    // the group survives: that is the documented fallback, so the test cleans it up itself.
    await rm(pidsFile, { force: true })
    const plain = await run(false)
    equal(plain.text, 'done')
    const [daemon, job] = await pidsOf()
    deepEqual(await gone([job]), [false], 'the background job is reaped')
    equal(alive(daemon), true, 'a daemon outside the group outlives a plain run')
    process.kill(daemon, 'SIGKILL')

    // A kept run is not torn down at all: both the daemon and the job stay for a follow-up.
    await rm(pidsFile, { force: true })
    const kept = await runShubChild({
      ...baseOptions,
      piExecutable: script,
      cwd: process.cwd(),
      effort: 'quick',
      softToolCalls: 6,
      hardToolCalls: 8,
      timeoutMs: 20_000,
      maxOutputChars: 1000,
      keepOpen: true,
    })
    equal(kept.text, 'done')
    const [keptDaemon, keptJob] = await pidsOf()
    deepEqual(await gone([keptDaemon, keptJob]), [true, true], 'a kept run leaves what it started')
    process.kill(keptDaemon, 'SIGKILL')
    process.kill(keptJob, 'SIGKILL')
  },
)
