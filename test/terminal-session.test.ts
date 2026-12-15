import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import test from 'node:test'
import { TerminalMetrics } from '../server/features/terminal/metrics.ts'
import { attachTerminalSocket } from '../server/features/terminal/socket.ts'
import { parseSseLastEventId } from '../server/sse-response.ts'
import type { TerminalSessionStatus } from '../shared/types.ts'
import {
  parseTerminalId,
  parseTerminalName,
  parseTerminalInput,
  parseTerminalResize,
  TerminalChunkBuffer,
  TerminalService,
  TerminalSession,
  wireOutputChunk,
  WatermarkGate,
  type TerminalPty,
  type TerminalSubscription,
} from '../server/features/terminal/session.ts'
import xtermHeadless from '@xterm/headless'
import {
  encodeTerminalKey,
  encodeTerminalText,
  isTerminalKeyName,
  parseScreenScrollback,
  parseTerminalAgentInput,
  readTerminalScreen,
  sendTerminalInput,
} from '../server/features/terminal/screen.ts'

test('validates terminal ids, input payloads, and resize bounds', () => {
  assert.equal(parseTerminalId('main'), 'main')
  assert.equal(parseTerminalId('ab-_09'), 'ab-_09')
  assert.equal(parseTerminalId(''), null)
  assert.equal(parseTerminalId('-lead'), null)
  assert.equal(parseTerminalId('x'.repeat(65)), null)

  assert.equal(parseTerminalInput({ data: 'ls -la\r' }), 'ls -la\r')
  assert.equal(parseTerminalInput({ data: '' }), null)
  assert.equal(parseTerminalInput({ data: 'x'.repeat(10_001) }), null)
  assert.equal(parseTerminalInput({ data: 42 }), null)
  assert.equal(parseTerminalInput('nonsense'), null)

  assert.deepEqual(parseTerminalResize({ cols: 120, rows: 40 }), { cols: 120, rows: 40 })
  assert.equal(parseTerminalResize({ cols: 0, rows: 24 }), null)
  assert.equal(parseTerminalResize({ cols: 1001, rows: 24 }), null)
  assert.equal(parseTerminalResize({ cols: 80.5, rows: 24 }), null)
  assert.equal(parseTerminalResize({ cols: '80', rows: 24 }), null)
})

test('chunks carry cumulative offsets and resume from exclusive ids', () => {
  const buffer = new TerminalChunkBuffer()
  const first = buffer.push(Buffer.from('hello '))
  const second = buffer.push(Buffer.from('world'))
  assert.equal(first.start, 0)
  assert.equal(second.start, 6)
  assert.equal(buffer.endOffset, 11)

  // A fresh subscriber gets everything; a reconnect resumes past its last id.
  assert.deepEqual(buffer.resumeAfter(undefined).map((chunk) => chunk.start), [0, 6])
  assert.deepEqual(buffer.resumeAfter(6).map((chunk) => chunk.start), [6])
  assert.deepEqual(buffer.resumeAfter(3).map((chunk) => chunk.start), [0, 6])
  assert.deepEqual(buffer.resumeAfter(11), [])
  assert.deepEqual(buffer.resumeAfter(999), [])
})

test('the ring buffer drops whole oldest chunks and stays bounded', () => {
  const buffer = new TerminalChunkBuffer(100)
  for (let index = 0; index < 20; index++) {
    buffer.push(Buffer.alloc(20, index))
  }
  // A whole chunk drops at a time; a single oversized chunk is kept whole.
  assert.ok(buffer.totalBytes <= 120, `bounded, was ${buffer.totalBytes}`)
  assert.ok(buffer.totalBytes > 80, 'keeps the newest chunk even over target')
})

test('wire output serializes base64 once with the chunk-end id', () => {
  const wired = wireOutputChunk({ start: 2, bytes: Buffer.from('hi') })
  assert.equal(wired.id, 4)
  assert.deepEqual(JSON.parse(wired.json), { data: Buffer.from('hi').toString('base64') })
})

test('last-event-id parsing accepts only non-negative safe integers', () => {
  assert.equal(parseSseLastEventId('17'), 17)
  assert.equal(parseSseLastEventId('0'), 0)
  assert.equal(parseSseLastEventId(''), undefined)
  assert.equal(parseSseLastEventId('-1'), undefined)
  assert.equal(parseSseLastEventId('2.5'), undefined)
  assert.equal(parseSseLastEventId('abc'), undefined)
  assert.equal(parseSseLastEventId(undefined), undefined)
})

test('the watermark gate pauses past high and resumes below low', () => {
  const gate = new WatermarkGate(100, 40)
  assert.equal(gate.noteProduced(60), null)
  assert.equal(gate.noteProduced(60), 'pause')
  assert.equal(gate.noteFlushed(70), null) // 50 pending: above low
  assert.equal(gate.noteFlushed(20), 'resume') // 30 pending: below low
  assert.equal(gate.paused, false)
})

test('the watermark gate blocks on congested subscribers until drained', () => {
  const gate = new WatermarkGate(100, 40)
  assert.equal(gate.noteProduced(60), null)
  assert.equal(gate.noteBlocked(), 'pause')
  assert.equal(gate.noteUnblocked(), null) // 60 pending: above low, stays paused
  assert.equal(gate.noteFlushed(30), 'resume') // 30 pending: below low
})

class FakePty implements TerminalPty {
  readonly process = 'fake-shell'
  paused = false
  killed = false
  written: string[] = []
  resized: Array<[number, number]> = []
  readonly #dataListeners = new Set<(data: string) => void>()
  readonly #exitListeners = new Set<(event: { exitCode: number; signal?: number }) => void>()

  write(data: string): void {
    this.written.push(data)
  }

  resize(columns: number, rows: number): void {
    this.resized.push([columns, rows])
  }

  pause(): void {
    this.paused = true
  }

  resume(): void {
    this.paused = false
  }

  kill(): void {
    this.killed = true
  }

  onData(listener: (data: string) => void): { dispose(): void } {
    this.#dataListeners.add(listener)
    return { dispose: () => this.#dataListeners.delete(listener) }
  }

  onExit(listener: (event: { exitCode: number; signal?: number }) => void): {
    dispose(): void
  } {
    this.#exitListeners.add(listener)
    return { dispose: () => this.#exitListeners.delete(listener) }
  }

  emitData(data: string): void {
    for (const listener of [...this.#dataListeners]) listener(data)
  }

  emitExit(event: { exitCode: number; signal?: number }): void {
    for (const listener of [...this.#exitListeners]) listener(event)
  }
}

function sessionWithFake(): { pty: FakePty; session: TerminalSession } {
  const pty = new FakePty()
  const session = new TerminalSession({
    workspacePath: '/tmp/demo',
    spawnPty: () => pty,
  })
  return { pty, session }
}

class ViewerSocket extends EventEmitter {
  bufferedAmount = 0
  messages: string[] = []
  send(data: string): void {
    this.messages.push(data)
  }
  close(): void {
    this.emit('close')
  }
  ping(): void {}
}

test('terminal metrics distinguish unwatched output, replay, live fan-out and pressure across windows', async () => {
  let now = 0
  const metrics = new TerminalMetrics(() => now)
  const pty = new FakePty()
  const session = new TerminalSession({ workspacePath: '', spawnPty: () => pty, metrics })
  const first = new ViewerSocket()
  const second = new ViewerSocket()
  try {
    await session.start()
    pty.emitData('ø')
    await session.settledMirror()
    const idle = metrics.drain()
    assert.equal(idle.live, 1)
    assert.equal(idle.unwatched, 1)
    assert.equal(idle.ptyBytes, 2)
    assert.equal(idle.ptyChunks, 1)
    assert.equal(idle.unwatchedBytes, 2)
    assert.equal(idle.mirrorPeakBytes, 2)
    assert.equal(idle.mirrorPendingBytes, 0)
    assert.equal(idle.outputMessages, 0)
    attachTerminalSocket(first, session, { lastEventId: 0 })
    attachTerminalSocket(second, session)
    const replay = metrics.drain()
    assert.equal(replay.live, 1)
    assert.equal(replay.unwatched, 0)
    assert.equal(replay.restores, 1)
    assert.equal(replay.resumes, 1)
    assert.equal(replay.replayBytes, first.messages[1].length + second.messages[1].length)
    assert.deepEqual(JSON.parse(first.messages[1]), { type: 'output', id: 2, data: 'w7g=' })
    first.bufferedAmount = 600_000
    pty.emitData('abc')
    await session.settledMirror()
    assert.ok(pty.paused)
    const output = first.messages.at(-1)!
    assert.equal(second.messages.at(-1), output)
    assert.deepEqual(JSON.parse(output), { type: 'output', id: 5, data: 'YWJj' })
    now = 50
    const live = metrics.drain()
    assert.equal(live.liveEncodes, 1)
    assert.equal(live.outputBytes, output.length * 2)
    assert.equal(live.outputMessages, 2)
    assert.equal(live.replayBytes, 0)
    assert.equal(live.unwatchedBytes, 0)
    assert.equal(live.socketPeakBytes, 600_000)
    assert.equal(live.congestions, 1)
    assert.equal(live.socketPauses, 1)
    assert.equal(live.pausedMs, 50)
    now = 65
    first.close()
    assert.ok(!pty.paused)
    assert.equal(metrics.drain().pausedMs, 15)
    assert.equal(metrics.drain().pausedMs, 0)
    second.close()
    assert.equal(metrics.drain().unwatched, 1)
    session.stop()
    const stopped = metrics.drain()
    assert.equal(stopped.live, 0)
    assert.equal(stopped.unwatched, 0)
  } finally {
    first.close()
    second.close()
    session.stop()
  }
})

test('stopping a flooded shell clears queued mirror bytes and ends just one pause', async () => {
  let now = 0
  const metrics = new TerminalMetrics(() => now)
  const pty = new FakePty()
  const session = new TerminalSession({ workspacePath: '', spawnPty: () => pty, metrics })
  await session.start()
  const size = 600_000
  pty.emitData('x'.repeat(size))
  const draining = session.settledMirror()
  const viewer = session.subscribe(() => {})
  viewer.setCongested(true)
  now = 12
  const start = metrics.drain()
  assert.equal(start.mirrorPendingBytes, size)
  assert.equal(start.backlogPauses, 1)
  assert.equal(start.socketPauses, 0)
  assert.equal(start.congestions, 1)
  assert.equal(start.pausedMs, 12)
  now = 20
  session.stop()
  await draining
  now = 40
  viewer.unsubscribe()
  const end = metrics.drain()
  assert.equal(end.mirrorPeakBytes, size)
  assert.equal(end.mirrorPendingBytes, 0)
  assert.equal(end.pausedMs, 8)
  assert.equal(metrics.drain().mirrorPeakBytes, 0)
})

function collect(): {
  outputs: Array<{ json: string; id?: number }>
  statuses: string[]
  subscription: (session: TerminalSession) => TerminalSubscription
} {
  const outputs: Array<{ json: string; id?: number }> = []
  const statuses: string[] = []
  return {
    outputs,
    statuses,
    subscription: (session) =>
      session.subscribe((event, json, id) => {
        if (event === 'output') outputs.push({ json, id })
        else statuses.push(json)
      }),
  }
}

test('a session starts, forwards write and resize, and reports live', async () => {
  const { pty, session } = sessionWithFake()
  const start = session.start()
  const status = await start
  assert.equal(status.state, 'live')
  assert.equal(status.shell, 'fake-shell')
  assert.equal(pty.process, 'fake-shell')

  session.write('echo hi\r')
  assert.deepEqual(pty.written, ['echo hi\r'])

  session.resize(100, 30)
  assert.deepEqual(pty.resized, [[100, 30]])
  assert.equal(session.status().cols, 100)
  assert.equal(session.status().rows, 30)

  // Concurrent and repeated starts are idempotent while live.
  assert.deepEqual(await session.start(), await session.start())
})

test('output chunks reach subscribers once with increasing ids', async () => {
  const { pty, session } = sessionWithFake()
  await session.start()
  const collected = collect()
  collected.subscription(session)

  pty.emitData('hello ')
  pty.emitData('world')
  await new Promise((resolve) => setTimeout(resolve, 30))

  assert.equal(collected.outputs.length, 1, 'bursts coalesce into one chunk')
  assert.equal(collected.outputs[0]?.id, 11)
  assert.deepEqual(
    JSON.parse(collected.outputs[0]?.json ?? '{}'),
    { data: Buffer.from('hello world').toString('base64') },
  )
})

test('congestion pauses the PTY and drain resumes it', async () => {
  const { pty, session } = sessionWithFake()
  await session.start()
  const collected = collect()
  const subscription = collected.subscription(session)

  subscription.setCongested(true)
  assert.equal(pty.paused, true)
  subscription.setCongested(false)
  assert.equal(pty.paused, false)

  // Unsubscribe while congested must not leak the block.
  subscription.setCongested(true)
  assert.equal(pty.paused, true)
  subscription.unsubscribe()
  assert.equal(pty.paused, false)
})

test('exit marks the session ended and a restart spawns a fresh epoch', async () => {
  const { pty, session } = sessionWithFake()
  await session.start()
  pty.emitData('stale output')
  await new Promise((resolve) => setTimeout(resolve, 30))
  pty.emitExit({ exitCode: 0 })
  assert.equal(session.status().state, 'exited')

  const start = session.start()
  assert.equal((await start).state, 'live')
  const replayed = session.replay()
  assert.deepEqual(replayed.filter((item) => item.name === 'output'), [])
  assert.equal(replayed[0]?.name, 'status')
})

test('a signal kill is reported as crashed; signal 0 is a normal exit; stop is off', async () => {
  const { pty, session } = sessionWithFake()
  await session.start()
  pty.emitExit({ exitCode: 1, signal: 9 })
  assert.equal(session.status().state, 'crashed')
  assert.match(session.status().error ?? '', /signal 9/)

  await session.start()
  pty.emitExit({ exitCode: 0, signal: 0 })
  assert.equal(session.status().state, 'exited')

  await session.start()
  session.stop()
  assert.equal(session.status().state, 'off')
  assert.equal(pty.killed, true)
  session.stop()
})

/** Decodes one wire output item back into text. */
function outputText(item: { json: string } | undefined): string {
  return Buffer.from((JSON.parse(item?.json ?? '{}') as { data: string }).data, 'base64').toString()
}

/** Plain-text screen of `bytes` written into a fresh headless terminal of the given size. */
async function renderInFreshTerminal(bytes: string, cols = 80, rows = 24): Promise<string[]> {
  const terminal = new xtermHeadless.Terminal({ cols, rows, allowProposedApi: true })
  await new Promise<void>((resolve) => terminal.write(bytes, resolve))
  const buffer = terminal.buffer.active
  const lines: string[] = []
  for (let y = 0; y < rows; y++) {
    lines.push(buffer.getLine(buffer.baseY + y)?.translateToString(true) ?? '')
  }
  terminal.dispose()
  return lines.filter(Boolean)
}

test('a fresh viewer starts from the mirror state; a resume gets only later chunks', async () => {
  const { pty, session } = sessionWithFake()
  await session.start()
  pty.emitData('abcdef')
  await new Promise((resolve) => setTimeout(resolve, 30))
  pty.emitData('ghijkl')
  await session.settledMirror()

  const full = session.replay()
  assert.deepEqual(full.map((item) => item.name), ['status', 'output'])
  assert.equal(full[1]?.id, 12)
  assert.deepEqual(await renderInFreshTerminal(outputText(full[1])), ['abcdefghijkl'])

  const resumed = session.replay(6)
  assert.deepEqual(resumed.map((item) => item.id), [undefined, 12])
  assert.equal(outputText(resumed[1]), 'ghijkl')
})

test('a full-screen program stays readable after its first paint left the replay buffer', async () => {
  const { pty, session } = sessionWithFake()
  await session.start()
  session.resize(40, 5)
  pty.emitData('$ mc\r\n\x1b[?1h\x1b[?1049h\x1b[2J\x1b[H\x1b[1;31mLeft  File\x1b[0m\r\n/..\r\n/src')
  await session.settledMirror()
  // Hundreds of KB of in-place redraws push the first paint out of the 256 KB buffer.
  for (let index = 0; index < 40; index++) {
    pty.emitData('\x1b[5;1Hclock 12:00\x1b[K'.repeat(400))
    await session.settledMirror()
  }

  const screen = await readTerminalScreen(session, { scrollback: 0 })
  assert.equal(screen.alternateScreen, true)
  assert.deepEqual(screen.screen.slice(0, 3), ['Left  File', '/..', '/src'])

  const restored = session.replay()
  assert.deepEqual(
    (await renderInFreshTerminal(outputText(restored[1]), 40, 5)).slice(0, 3).map((line) =>
      line.trimEnd()
    ),
    ['Left  File', '/..', '/src'],
  )
})

test('a flood stays paused until the mirror has parsed it, and a restart releases it', async () => {
  const { pty, session } = sessionWithFake()
  await session.start()
  pty.emitData('x'.repeat(600 * 1024))
  assert.equal(pty.paused, true)
  await session.settledMirror()
  assert.equal(pty.paused, false, 'resumes once the mirror catches up')

  pty.emitData('y'.repeat(600 * 1024))
  await new Promise((resolve) => setTimeout(resolve, 10))
  session.stop()
  await session.start()
  pty.paused = false
  pty.emitData('z'.repeat(600 * 1024))
  assert.equal(pty.paused, true, 'flow control still pauses after a restart')
})

test('the mirror answers terminal queries only while no viewer is attached', async () => {
  const { pty, session } = sessionWithFake()
  await session.start()
  pty.emitData('$ ')
  await session.settledMirror()
  const viewer = collect()
  const subscription = viewer.subscription(session)
  pty.emitData('\x1b[6n')
  await session.settledMirror()
  assert.deepEqual(pty.written, [], 'an attached viewer answers instead')

  subscription.unsubscribe()
  pty.emitData('\x1b[6n')
  await session.settledMirror()
  assert.deepEqual(pty.written, ['\x1b[1;3R'])

  // A viewer resuming from before the answered query is reset and restored, not replayed.
  const resumed = session.replay(2)
  assert.ok(outputText(resumed[1]).startsWith('\x1bc'))
  assert.ok(!resumed.some((item) => item.name === 'output' && outputText(item).includes('\x1b[6n')))
})

test('agent keys and text are encoded for the modes the program set', () => {
  const normal = { applicationCursorKeys: false, bracketedPaste: false }
  const program = { applicationCursorKeys: true, bracketedPaste: true }
  assert.equal(encodeTerminalKey('Up', normal), '\x1b[A')
  assert.equal(encodeTerminalKey('Up', program), '\x1bOA')
  assert.equal(encodeTerminalKey('End', program), '\x1bOF')
  assert.equal(encodeTerminalKey('Enter', program), '\r')
  assert.equal(encodeTerminalKey('C-c', normal), '\x03')
  assert.equal(encodeTerminalKey('C-D', normal), '\x04')
  assert.equal(isTerminalKeyName('F13'), false)

  assert.equal(encodeTerminalText('ls -la', program), 'ls -la')
  assert.equal(encodeTerminalText('a\nb\r\nc', normal), 'a\rb\rc')
  assert.equal(encodeTerminalText('a\nb\x1b[201~c', program), '\x1b[200~a\rbc\x1b[201~')
})

test('agent input is validated, typed, and answered once output settles', async () => {
  assert.deepEqual(parseTerminalAgentInput({ text: 'ls', keys: ['Enter'] }), {
    text: 'ls',
    keys: ['Enter'],
    scrollback: 0,
    waitMs: 2000,
  })
  const capped = parseTerminalAgentInput({ keys: ['C-c'], waitMs: 99_999 })
  assert.equal(typeof capped === 'object' && capped.waitMs, 30_000)
  assert.match(String(parseTerminalAgentInput({ keys: ['F99'] })), /Unknown key "F99"/)
  assert.equal(parseTerminalAgentInput({}), 'Send text or keys')
  assert.equal(typeof parseTerminalAgentInput({ text: 'ls', waitMs: -1 }), 'string')
  assert.equal(typeof parseTerminalAgentInput({ text: 'ls', scrollback: 1.5 }), 'string')
  assert.equal(parseScreenScrollback(null), 0)
  assert.equal(parseScreenScrollback('5000'), 1000)
  assert.equal(parseScreenScrollback('x'), null)

  const { pty, session } = sessionWithFake()
  const input = { text: 'ls', keys: ['Enter'], waitMs: 2000, scrollback: 0 }
  assert.equal(await sendTerminalInput(session, { ...input, waitMs: 50 }), null)
  assert.equal((await readTerminalScreen(session, { scrollback: 0 })).state, 'off')
  await session.start()
  pty.write = (data) => {
    pty.written.push(data)
    setTimeout(() => pty.emitData('$ ls\r\nREADME.md\r\n$ '), 20)
  }
  const screen = await sendTerminalInput(session, input)
  assert.deepEqual(pty.written, ['ls\r'])
  assert.equal(screen?.state, 'live')
  assert.deepEqual(screen?.screen, ['$ ls', 'README.md', '$'])

  pty.emitData('\x1b[?1h')
  await sendTerminalInput(session, { ...input, text: '', keys: ['Up'], waitMs: 0 })
  assert.equal(pty.written.at(-1), '\x1bOA')
})

test('terminals get free default names, list in creation order, and close for good', () => {
  const service = new TerminalService()
  const first = service.create('/w')
  const second = service.create('/w')
  assert.equal(first?.name, 'Terminal 1')
  assert.equal(second?.name, 'Terminal 2')
  assert.equal(first?.shared, false, 'agents get no access until the user shares a terminal')
  assert.equal(
    service.session('/w', 'main')?.name,
    'Terminal 3',
    'a terminal opened by ID is named too',
  )

  service.remove('/w', first!.id)
  assert.deepEqual(service.list('/w').map((terminal) => terminal.name), [
    'Terminal 2',
    'Terminal 3',
  ])
  assert.equal(service.existing('/w', first!.id), undefined)
  assert.equal(service.create('/w')?.name, 'Terminal 1', 'a freed name is reused')
  assert.deepEqual(service.list('/other'), [])

  for (let index = 0; index < 5; index++) service.create('/w')
  assert.equal(service.create('/w'), null, 'eight terminals per workspace at most')
})

test('names, sharing, and agent activity reach every viewer', async () => {
  const { session } = sessionWithFake()
  await session.start()
  const viewer = collect()
  viewer.subscription(session)
  session.setName('Dev server')
  session.setShared(true)
  session.noteAgentActivity('typed', 'session-1')
  const last = JSON.parse(viewer.statuses.at(-1) ?? '{}') as TerminalSessionStatus
  assert.equal(last.name, 'Dev server')
  assert.equal(last.shared, true)
  assert.equal(last.agentActivity?.action, 'typed')
  assert.equal(last.agentActivity?.sessionId, 'session-1')

  assert.equal(parseTerminalName('  Dev server  '), 'Dev server')
  assert.equal(parseTerminalName(''), null)
  assert.equal(parseTerminalName('x'.repeat(41)), null)
  assert.equal(parseTerminalName('bad\u001b[31m'), null)
})

test('the foreground program is reported only when it is not the shell', async () => {
  const { pty, session } = sessionWithFake()
  assert.equal(session.foregroundProcess(), undefined)
  await session.start()
  assert.equal(session.foregroundProcess(), undefined)
  Object.defineProperty(pty, 'process', { value: 'mc' })
  assert.equal(session.foregroundProcess(), 'mc')
})
