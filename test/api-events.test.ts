import assert from 'node:assert/strict'
import { getEventListeners } from 'node:events'
import { encodeTerminalFrame } from '../shared/terminal-output.ts'
import test from 'node:test'
import {
  managerEventStreamState,
  parseManagerEvent,
  subscribeBrowserEvents,
  subscribeManagerEvents,
  subscribeTerminalOutput,
  connectionLoad,
  setManagerEventFocus,
  sessionImageUrl,
} from '../src/api.ts'

test('parses a valid manager event', () => {
  const event = parseManagerEvent(JSON.stringify({
    kind: 'event',
    event: 'pi',
    sessionId: 'session-1',
    data: { type: 'agent_start' },
    sequence: 3,
  }))

  assert.deepEqual(event, {
    kind: 'event',
    event: 'pi',
    sessionId: 'session-1',
    data: { type: 'agent_start' },
    sequence: 3,
  })
  assert.deepEqual(
    parseManagerEvent(JSON.stringify({
      kind: 'event',
      event: 'session_reassigned',
      sessionId: 'session-1',
      data: { newSessionId: 'session-2' },
    })),
    {
      kind: 'event',
      event: 'session_reassigned',
      sessionId: 'session-1',
      data: { newSessionId: 'session-2' },
    },
  )
})

class FakeManagerSocket {
  static readonly instances: FakeManagerSocket[] = []
  onopen: ((event: Event) => void) | null = null
  onmessage: ((event: MessageEvent) => void) | null = null
  onclose: ((event: Event) => void) | null = null
  readyState = 0
  closed = false
  readonly sent: string[] = []

  readonly url: string

  constructor(url: string) {
    this.url = url
    FakeManagerSocket.instances.push(this)
  }

  send(data: string): void {
    this.sent.push(data)
  }

  close(): void {
    this.closed = true
    this.readyState = 3
  }
}

function fakeManagerSockets() {
  const originalWebSocket = globalThis.WebSocket
  const originalLocation = (globalThis as { location?: unknown }).location
  const originalFetch = globalThis.fetch
  const logs: Array<{ source: string; message: string }> = []
  FakeManagerSocket.instances.length = 0
  globalThis.WebSocket = FakeManagerSocket as unknown as typeof WebSocket
  ;(globalThis as { location?: unknown }).location = { protocol: 'http:', host: '127.0.0.1:5173' }
  globalThis.fetch = (async (_input, init) => {
    logs.push(JSON.parse(String(init?.body)))
    return new Response(null, { status: 202 })
  }) as typeof fetch
  return {
    logs,
    restore() {
      globalThis.WebSocket = originalWebSocket
      ;(globalThis as { location?: unknown }).location = originalLocation
      globalThis.fetch = originalFetch
    },
  }
}

test('reports one manager stream drop and its recovery per outage, and stops after unsubscribe', async () => {
  const fake = fakeManagerSockets()
  let unsubscribe: (() => void) | undefined
  try {
    const events: string[] = []
    let errors = 0
    let opens = 0
    unsubscribe = subscribeManagerEvents(
      (event) => events.push(event.event),
      () => errors += 1,
      () => opens += 1,
      () => false,
    )
    const first = FakeManagerSocket.instances[0]!
    assert.equal(first.url, 'ws://127.0.0.1:5173/api/events')
    assert.equal(managerEventStreamState(), 'connecting')
    first.readyState = 1
    first.onopen?.(new Event('open'))
    assert.equal(opens, 1)
    assert.equal(managerEventStreamState(), 'open')
    first.onmessage?.({
      data: JSON.stringify({ kind: 'event', event: 'manager_connected', sessionId: '' }),
    } as MessageEvent)
    assert.deepEqual(events, ['manager_connected'])

    first.readyState = 3
    first.onclose?.(new Event('close'))
    assert.equal(errors, 1)
    assert.equal(managerEventStreamState(), 'closed')
    assert.equal(fake.logs[0]?.source, 'sse-drop')
    assert.match(
      fake.logs[0]?.message ?? '',
      /^view=[a-f0-9]{8} manager event stream closed; silenceMs=\d+; hidden=false; state=closed; streams=e\d\/f\d\/t\d; pending=\d+; oldestPendingMs=\d+$/,
    )

    // A WebSocket has no native retry: the closed stream is reopened with backoff.
    await new Promise((resolve) => setTimeout(resolve, 550))
    assert.equal(FakeManagerSocket.instances.length, 2)
    const second = FakeManagerSocket.instances[1]!
    assert.equal(managerEventStreamState(), 'connecting')
    second.readyState = 1
    second.onopen?.(new Event('open'))
    assert.equal(opens, 2)
    assert.equal(fake.logs[1]?.source, 'sse-reopen')
    assert.match(
      fake.logs[1]?.message ?? '',
      /^view=[a-f0-9]{8} manager event stream recovered after \d+ ms; silenceMs=\d+; hidden=false; state=open; streams=e\d\/f\d\/t\d; pending=\d+; oldestPendingMs=\d+$/,
    )

    unsubscribe()
    unsubscribe = undefined
    assert.equal(second.closed, true)
    assert.equal(managerEventStreamState(), 'none')
    second.readyState = 3
    second.onclose?.(new Event('close')) // after unsubscribe: neither reported nor reopened
    assert.equal(errors, 1)
    await new Promise((resolve) => setTimeout(resolve, 550))
    assert.equal(FakeManagerSocket.instances.length, 2)
  } finally {
    unsubscribe?.()
    fake.restore()
  }
})

test('retries the manager event socket every 500 ms through a short outage', async () => {
  const fake = fakeManagerSockets()
  let unsubscribe: (() => void) | undefined
  try {
    unsubscribe = subscribeManagerEvents(() => undefined, () => undefined)
    const first = FakeManagerSocket.instances[0]!
    first.readyState = 1
    first.onopen?.(new Event('open'))
    first.readyState = 3
    first.onclose?.(new Event('close'))
    // Each attempt fails while the backend restarts; none may wait longer than the first.
    for (let attempt = 1; attempt <= 3; attempt++) {
      await new Promise((resolve) => setTimeout(resolve, 550))
      assert.equal(FakeManagerSocket.instances.length, attempt + 1, `attempt ${attempt}`)
      const failed = FakeManagerSocket.instances[attempt]!
      failed.readyState = 3
      failed.onclose?.(new Event('close'))
    }
    unsubscribe()
    unsubscribe = undefined
  } finally {
    unsubscribe?.()
    fake.restore()
  }
})

test('names the sessions the tab shows, on change and whenever its stream opens', async () => {
  const fake = fakeManagerSockets()
  let unsubscribe: (() => void) | undefined
  try {
    setManagerEventFocus(['session-1'])
    setManagerEventFocus(['session-1']) // unchanged: nothing to send
    unsubscribe = subscribeManagerEvents(() => undefined, () => undefined)
    const first = FakeManagerSocket.instances[0]!
    assert.deepEqual(first.sent, []) // the socket is not open yet
    first.readyState = 1
    first.onopen?.(new Event('open'))
    assert.deepEqual(first.sent, [JSON.stringify({ type: 'focus', sessionIds: ['session-1'] })])

    setManagerEventFocus(['session-1']) // unchanged: not sent again
    assert.equal(first.sent.length, 1)
    setManagerEventFocus([])
    assert.deepEqual(
      first.sent.map((sent) => JSON.parse(sent)),
      [{ type: 'focus', sessionIds: ['session-1'] }, { type: 'focus', sessionIds: [] }],
    )

    // A reopened stream, for example after a backend restart, names the sessions again.
    first.readyState = 3
    first.onclose?.(new Event('close'))
    await new Promise((resolve) => setTimeout(resolve, 550))
    const second = FakeManagerSocket.instances[1]!
    second.readyState = 1
    second.onopen?.(new Event('open'))
    assert.deepEqual(second.sent, [JSON.stringify({ type: 'focus', sessionIds: [] })])
    setManagerEventFocus(['session-1'], true)
    assert.deepEqual(JSON.parse(second.sent[1]!), {
      type: 'focus',
      sessionIds: ['session-1'],
      resume: true,
    })
    const frame = { kind: 'event', event: 'stream_resume', sessionId: 'session-1', data: [] }
    assert.equal(parseManagerEvent(JSON.stringify(frame)), null)
    assert.equal(parseManagerEvent(JSON.stringify({ ...frame, sequence: 3, data: [3] })), null)
    assert.deepEqual(parseManagerEvent(JSON.stringify({ ...frame, sequence: 3 })), {
      ...frame,
      sequence: 3,
    })
    unsubscribe()
    unsubscribe = undefined
  } finally {
    unsubscribe?.()
    fake.restore()
  }
})

const pageTarget = { browserId: 'main', pageId: 'page-1', workspacePath: '/workspace' }

test('same-page viewers own their input, controls, retries and stream lifetimes', t => {
  const { sockets, logs } = viewerSockets(t)
  const statuses: string[] = []
  const uis: unknown[] = []
  const a = subscribeBrowserEvents(pageTarget, {
    onStatus: status => statuses.push(status.state),
    onUi: ui => uis.push(ui),
  })
  const b = subscribeBrowserEvents(pageTarget, {})
  t.after(a.dispose)
  t.after(b.dispose)
  const [first, second] = sockets
  assert.equal(
    first.url,
    'ws://127.0.0.1:5173/api/browser/sessions/main/tabs/page-1/socket?workspacePath=%2Fworkspace',
  )
  assert.equal(second.url, first.url)
  second.open()
  const event = { type: 'insertText', text: 'hi' } as const
  a.sendInput(event) // Still connecting, must not reach b.
  first.open()
  first.receive({ type: 'status', status: { state: 'live' } })
  const ui = { loading: false, dialog: { id: 3, type: 'alert', message: 'Saved' } }
  first.receive({ type: 'ui', ui })
  assert.deepEqual(statuses, ['live'])
  assert.deepEqual(uis, [ui])
  const answer = { dialogId: 3, accept: true }
  a.sendInput(event)
  b.answerDialog(answer)
  b.hover(4, 7)
  assert.deepEqual(first.sent, [{ type: 'input', event }])
  assert.deepEqual(second.sent, [{ type: 'dialog', answer }, { type: 'hover', x: 4, y: 7 }])

  first.close()
  assert.equal(logs.length, 1)
  assert.equal(logs[0].source, 'sse-drop')
  assert.match(logs[0].message, /browser socket closed .*; streams=/)
  a.sendInput(event)
  a.hover(1, 2)
  a.answerDialog(answer)
  t.mock.timers.tick(600)
  const reopened = sockets[2]
  reopened.open()
  assert.deepEqual(reopened.sent, [])
  first.open() // Late callbacks from the replaced socket cannot steal the viewer.
  first.receive({ type: 'status', status: { state: 'crashed' } })
  first.close()
  assert.deepEqual(statuses, ['live'])
  a.sendInput(event)
  assert.deepEqual(reopened.sent, [{ type: 'input', event }])
  assert.equal(second.sent.length, 2)
  a.dispose()
  a.dispose()
  a.sendInput(event)
  assert.equal(reopened.readyState, 3)
  b.sendInput(event)
  assert.equal(second.sent.length, 3)
  assert.match(connectionLoad(), /\/f1\//)
  second.close()
  b.dispose()
  t.mock.timers.tick(60_000)
  assert.equal(sockets.length, 3)
  assert.match(connectionLoad(), /\/f0\//)
})

test('frame URLs and decode callbacks cannot outlive their socket or grant credit twice', t => {
  const { sockets } = viewerSockets(t)
  const urls: string[] = []
  const released: string[] = []
  t.mock.method(URL, 'revokeObjectURL', (src: string) => released.push(src))
  const received: Blob[] = []
  t.mock.method(URL, 'createObjectURL', (data: Blob) => {
    received.push(data)
    return 'blob:' + urls.length
  })
  const acks: ((decoded?: boolean) => boolean)[] = []
  const viewer = subscribeBrowserEvents(pageTarget, {
    onFrame: (src, ack) => {
      urls.push(src)
      acks.push(ack)
    },
  })
  t.after(viewer.dispose)
  const [old] = sockets
  old.open()
  assert.equal(old.binaryType, 'blob')
  const jpeg = old.frame()
  assert.equal(received[0], jpeg, 'the socket Blob is used directly, without rewrapping')
  assert.equal(acks[0](), true)
  old.frame()
  assert.equal(acks[0](), false)
  assert.deepEqual(old.sent, [{ type: 'frameAck' }])
  old.close()
  assert.deepEqual(released, urls)
  t.mock.timers.tick(600)
  const current = sockets[1]
  current.open()
  assert.equal(current.binaryType, 'blob')
  current.frame()
  assert.equal(acks[1](), false)
  assert.equal(acks[1](false), false)
  assert.equal(current.readyState, 1)
  assert.deepEqual(current.sent, [])
  assert.equal(acks[2](), true)
  current.frame()
  assert.equal(acks[3](false), false)
  assert.equal(current.readyState, 3)
  assert.deepEqual(current.sent, [{ type: 'frameAck' }])
  t.mock.timers.tick(600)
  sockets[2].open()
  sockets[2].frame()
  viewer.dispose()
  assert.equal(acks[4](), false)
  assert.deepEqual(sockets[2].sent, [])
  assert.deepEqual(released, urls)
})

test('heartbeats keep only their viewer alive and every retry gets a fresh deadline', t => {
  const { sockets } = viewerSockets(t)
  const a = subscribeBrowserEvents(pageTarget, {})
  const b = subscribeBrowserEvents(pageTarget, {})
  t.after(a.dispose)
  t.after(b.dispose)
  sockets[0].open()
  sockets[1].open()
  t.mock.timers.tick(25_000)
  sockets[0].receive({ type: 'heartbeat' })
  t.mock.timers.tick(5_000)
  assert.equal(sockets[0].readyState, 1)
  assert.equal(sockets[1].readyState, 3)
  t.mock.timers.tick(2_000)
  assert.equal(sockets[2].readyState, 0)
  sockets[2].open()
  a.dispose()
  b.dispose()
  t.mock.timers.tick(60_000)
  assert.equal(sockets.length, 3)
})

test('rejects malformed or unknown manager events', () => {
  assert.equal(parseManagerEvent('{'), null)
  assert.equal(
    parseManagerEvent(JSON.stringify({ kind: 'response', event: 'pi', sessionId: 'session-1' })),
    null,
  )
  assert.equal(
    parseManagerEvent(JSON.stringify({ kind: 'event', event: 'unknown', sessionId: 'session-1' })),
    null,
  )
  assert.equal(
    parseManagerEvent(JSON
      .stringify({ kind: 'event', event: 'pi', sessionId: 'session-1', sequence: -1 })),
    null,
  )
})

test('accepts a provider_failure event carrying the session and safe failure detail', () => {
  const event = parseManagerEvent(JSON.stringify({
    kind: 'event',
    event: 'provider_failure',
    sessionId: 'session-1',
    data: { model: 'claude', errorMessage: 'usage limit reached' },
  }))
  assert.equal(event?.event, 'provider_failure')
  assert.equal(event?.sessionId, 'session-1')
})

function viewerSockets(t: test.TestContext) {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'] })
  const logs: { source: string; message: string }[] = []
  const sockets: FakeWebSocket[] = []
  class FakeWebSocket {
    readyState = 0
    binaryType = ''
    onopen: (() => void) | null = null
    onclose: ((event: { code: number }) => void) | null = null
    onmessage: ((event: { data: unknown }) => void) | null = null
    readonly sent: unknown[] = []
    readonly url: string

    constructor(url: string) {
      this.url = url
      sockets.push(this)
    }

    open(): void {
      this.readyState = 1
      this.onopen?.()
    }

    receive(message: unknown): void {
      this.onmessage?.({ data: JSON.stringify(message) })
    }

    frame(): Blob {
      const data = new Blob([new Uint8Array([0xff, 0xd8, 0xff])])
      this.onmessage?.({ data })
      return data
    }

    output(id: number, data: string): void {
      this.onmessage?.({ data: encodeTerminalFrame(id, new TextEncoder().encode(data)).buffer })
    }

    send(data: string): void {
      assert.equal(this.readyState, 1)
      this.sent.push(JSON.parse(data))
    }

    close(): void {
      this.readyState = 3
      this.onclose?.({ code: 1000 })
    }
  }

  const page = Object.assign(new EventTarget(), { hidden: false })
  const globals = {
    WebSocket: FakeWebSocket,
    location: { protocol: 'http:', host: '127.0.0.1:5173' },
    document: page,
    fetch: async (_input: unknown, init: RequestInit) => {
      logs.push(JSON.parse(String(init.body)))
      return new Response(null, { status: 202 })
    },
  }
  for (const [key, value] of Object.entries(globals)) {
    const original = Object.getOwnPropertyDescriptor(globalThis, key)
    Object.defineProperty(globalThis, key, { configurable: true, value })
    t.after(() => {
      if (original) Object.defineProperty(globalThis, key, original)
      else Reflect.deleteProperty(globalThis, key)
    })
  }

  return { sockets, page, logs }
}

function terminalSockets(t: test.TestContext) {
  const { sockets, page } = viewerSockets(t)
  function attach(workspacePath = '/workspace') {
    const outputs: Uint8Array[] = []
    const connection = subscribeTerminalOutput({ terminalId: 'main', workspacePath }, {
      onOutput: data => outputs.push(data),
      onStatus: () => undefined,
    })
    t.after(connection.dispose)
    return { connection, outputs }
  }

  function hide(hidden: boolean) {
    page.hidden = hidden
    page.dispatchEvent(new Event('visibilitychange'))
  }

  return { attach, hide, sockets, page }
}

test('two viewers of one terminal own independent senders, offsets and lifetimes', t => {
  const { attach, sockets, hide, page } = terminalSockets(t)
  const a = attach()
  const b = attach()
  const [first, second] = sockets
  a.connection.resize(80, 24)
  b.connection.resize(120, 40)
  second.open()
  first.open()
  a.connection.sendInput('a')
  b.connection.sendInput('b')
  assert.deepEqual(first.sent, [{ type: 'resize', cols: 80, rows: 24 }, {
    type: 'input',
    data: 'a',
  }])
  assert.deepEqual(second.sent, [{ type: 'resize', cols: 120, rows: 40 }, {
    type: 'input',
    data: 'b',
  }])
  first.output(41, 'a')
  second.output(42, 'b')
  hide(true)
  hide(false)
  const [, , resumedA, resumedB] = sockets
  assert.match(resumedA.url, /lastEventId=41$/)
  assert.match(resumedB.url, /lastEventId=42$/)
  resumedB.open()
  a.connection.dispose()
  assert.equal(resumedA.readyState, 3)
  assert.equal(getEventListeners(page, 'visibilitychange').length, 1)
  a.connection.sendInput('discard')
  b.connection.sendInput('\x03')
  assert.deepEqual(resumedB.sent, [{ type: 'input', data: '\x03' }])
  assert.deepEqual(a.outputs, [Uint8Array.of(97)])
  assert.deepEqual(b.outputs, [Uint8Array.of(98)])
  b.connection.dispose()
  assert.equal(getEventListeners(page, 'visibilitychange').length, 0)
  assert.match(connectionLoad(), /t0;/)
})

test('binary terminal output resumes from the last valid offset after a bad frame', t => {
  const { attach, sockets } = terminalSockets(t)
  const { connection, outputs } = attach()
  const first = sockets[0]
  assert.equal(first.binaryType, 'arraybuffer')
  first.open()
  const bytes = Uint8Array.of(0, 255, 13)
  first.onmessage?.({ data: encodeTerminalFrame(900, bytes).buffer })
  first.onmessage?.({ data: new ArrayBuffer(7) })
  assert.equal(first.readyState, 3)
  t.mock.timers.tick(600)
  const second = sockets[1]
  assert.equal(second.binaryType, 'arraybuffer')
  assert.match(second.url, /workspacePath=%2Fworkspace&lastEventId=900$/)
  second.open()
  second.output(901, 'a')
  assert.deepEqual(outputs, [bytes, Uint8Array.of(97)])
  connection.dispose()
})

test('terminal reconnect preserves bounded ordered input and ignores a late close after hiding', t => {
  const { attach, sockets, hide } = terminalSockets(t)
  const { connection, outputs } = attach()
  const first = sockets[0]
  assert.equal(
    first.url,
    'ws://127.0.0.1:5173/api/terminal/instances/main/socket?workspacePath=%2Fworkspace',
  )
  first.open()
  first.output(41, 'hi')
  first.close()
  for (let i = 0; i < 64; i++) connection.sendInput(String(i))
  connection.resize(90, 30)
  connection.sendInput('ls\r')
  assert.deepEqual(first.sent, [])
  t.mock.timers.tick(600)
  const second = sockets[1]
  assert.match(second.url, /lastEventId=41$/)
  second.open()
  assert.deepEqual(second.sent, [
    ...Array.from({ length: 62 }, (_, i) => ({ type: 'input', data: String(i + 2) })),
    { type: 'resize', cols: 90, rows: 30 },
    { type: 'input', data: 'ls\r' },
  ])
  hide(true)
  assert.equal(second.readyState, 3)
  second.output(42, 'a')
  hide(false)
  const resumed = sockets[2]
  assert.match(resumed.url, /lastEventId=41$/)
  resumed.open()
  second.onclose?.({ code: 1000 })
  resumed.output(42, 'a')
  assert.deepEqual(outputs, [Uint8Array.of(104, 105), Uint8Array.of(97)])
  connection.dispose()
  t.mock.timers.tick(30_000)
  assert.equal(sockets.length, 3)
})

test('switching workspaces discards queued input and cancels the previous retry', t => {
  const { attach, sockets, hide, page } = terminalSockets(t)
  const old = attach()
  sockets[0].open()
  sockets[0].output(10, 'a')
  sockets[0].close()
  old.connection.sendInput('discard')
  old.connection.dispose()
  old.connection.dispose()
  hide(true)
  const next = attach('/other')
  assert.equal(sockets.length, 1)
  next.connection.resize(100, 40)
  old.connection.resize(10, 10)
  hide(false)
  assert.match(sockets[1].url, /workspacePath=%2Fother$/)
  sockets[1].open()
  assert.deepEqual(sockets[1].sent, [{ type: 'resize', cols: 100, rows: 40 }])
  next.connection.dispose()
  t.mock.timers.tick(30_000)
  hide(false)
  assert.equal(sockets.length, 2)
  assert.equal(getEventListeners(page, 'visibilitychange').length, 0)
})

test('builds an image URL without a request or a session identifier', () => {
  assert.equal(sessionImageUrl('a'.repeat(64)), `/api/images/${'a'.repeat(64)}`)
})
