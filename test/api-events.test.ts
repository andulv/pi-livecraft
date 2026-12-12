import assert from 'node:assert/strict'
import test from 'node:test'
import {
  answerBrowserDialog,
  managerEventStreamState,
  parseManagerEvent,
  sendBrowserInput,
  subscribeBrowserEvents,
  subscribeManagerEvents,
  subscribeTerminalOutput,
  sendTerminalInput,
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

test('browser viewer socket streams status, forwards input, and reports closes', async () => {
  class FakeWebSocket {
    static latest: FakeWebSocket | undefined
    readyState = 0
    binaryType = 'blob'
    onopen: (() => void) | null = null
    onclose: ((event: { code: number }) => void) | null = null
    onmessage: ((event: { data: unknown }) => void) | null = null
    readonly sent: string[] = []
    readonly url: string

    constructor(url: string) {
      this.url = url
      FakeWebSocket.latest = this
    }

    send(data: string): void {
      this.sent.push(data)
    }

    close(): void {
      this.readyState = 3
      this.onclose?.({ code: 1006 })
    }
  }

  const originalWebSocket = (globalThis as { WebSocket?: unknown }).WebSocket
  const originalLocation = (globalThis as { location?: unknown }).location
  const originalFetch = globalThis.fetch
  const logs: Array<{ source: string; message: string }> = []
  ;(globalThis as { WebSocket?: unknown }).WebSocket = FakeWebSocket
  ;(globalThis as { location?: unknown }).location = {
    protocol: 'http:',
    host: '127.0.0.1:5173',
  }
  globalThis.fetch = (async (_input, init) => {
    logs.push(JSON.parse(String(init?.body)))
    return new Response(null, { status: 202 })
  }) as typeof fetch

  try {
    const statuses: string[] = []
    const uis: unknown[] = []
    const target = { browserId: 'main', pageId: 'page-1', workspacePath: '/workspace' }
    const unsubscribe = subscribeBrowserEvents(target, {
      onStatus: (status) => statuses.push(status.state),
      onUi: (ui) => uis.push(ui),
    })
    const ws = FakeWebSocket.latest!
    assert.equal(
      ws.url,
      'ws://127.0.0.1:5173/api/browser/sessions/main/tabs/page-1/socket?workspacePath=%2Fworkspace',
    )

    ws.readyState = 1
    ws.onopen?.()
    ws.onmessage?.({ data: JSON.stringify({ type: 'status', status: { state: 'live' } }) })
    assert.deepEqual(statuses, ['live'])

    sendBrowserInput(target, { type: 'insertText', text: 'hi' })
    assert.deepEqual(ws.sent, ['{"type":"input","event":{"type":"insertText","text":"hi"}}'])

    const ui = { loading: false, dialog: { id: 3, type: 'alert', message: 'Saved' } }
    ws.onmessage?.({ data: JSON.stringify({ type: 'ui', ui }) })
    assert.deepEqual(uis, [ui])
    answerBrowserDialog(target, { dialogId: 3, accept: true })
    assert.equal(ws.sent.pop(), '{"type":"dialog","answer":{"dialogId":3,"accept":true}}')

    ws.close()
    await new Promise<void>((resolve) => setImmediate(resolve))
    const drops = logs.filter(({ source }) => source === 'sse-drop')
    assert.equal(drops.length, 1)
    assert.match(drops[0]!.message, /browser socket closed \(code 1006\); streams=/)

    // Input while disconnected is dropped, but the sender is restored on reconnect.
    sendBrowserInput(target, { type: 'insertText', text: 'dropped' })
    assert.equal(ws.sent.length, 1)
    await new Promise((resolve) => setTimeout(resolve, 650))
    const reopened = FakeWebSocket.latest!
    assert.notEqual(reopened, ws)
    reopened.readyState = 1
    reopened.onopen?.()
    sendBrowserInput(target, { type: 'insertText', text: 'after reconnect' })
    assert.equal(reopened.sent.length, 1)
    unsubscribe()
  } finally {
    ;(globalThis as { WebSocket?: unknown }).WebSocket = originalWebSocket
    ;(globalThis as { location?: unknown }).location = originalLocation
    globalThis.fetch = originalFetch
  }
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

test('terminal viewer socket resumes from the last id and buffers input while closed', async () => {
  class FakeWebSocket {
    static latest: FakeWebSocket | undefined
    readyState = 0
    binaryType = 'blob'
    onopen: (() => void) | null = null
    onclose: ((event: { code: number }) => void) | null = null
    onmessage: ((event: { data: unknown }) => void) | null = null
    readonly sent: string[] = []
    readonly url: string

    constructor(url: string) {
      this.url = url
      FakeWebSocket.latest = this
    }

    send(data: string): void {
      this.sent.push(data)
    }

    close(): void {
      this.readyState = 3
      this.onclose?.({ code: 1000 })
    }
  }

  const originalWebSocket = (globalThis as { WebSocket?: unknown }).WebSocket
  const originalLocation = (globalThis as { location?: unknown }).location
  const originalFetch = globalThis.fetch
  ;(globalThis as { WebSocket?: unknown }).WebSocket = FakeWebSocket
  ;(globalThis as { location?: unknown }).location = {
    protocol: 'http:',
    host: '127.0.0.1:5173',
  }
  globalThis.fetch = (async () => new Response(null, { status: 202 })) as typeof fetch

  const page = Object.assign(new EventTarget(), { hidden: false })
  const originalDocument = Object.getOwnPropertyDescriptor(globalThis, 'document')
  Object.defineProperty(globalThis, 'document', { configurable: true, value: page })
  try {
    const outputs: string[] = []
    const target = { terminalId: 'main', workspacePath: '/workspace' }
    const unsubscribe = subscribeTerminalOutput(target, {
      onOutput: (base64) => outputs.push(base64),
      onStatus: () => undefined,
    })

    // Reopen after a seen id resumes from the exclusive offset.
    const first = FakeWebSocket.latest!
    assert.equal(
      first.url,
      'ws://127.0.0.1:5173/api/terminal/instances/main/socket?workspacePath=%2Fworkspace',
    )
    first.onmessage?.({
      data: JSON.stringify({ type: 'output', id: 41, data: 'aGk=' }),
    })
    assert.deepEqual(outputs, ['aGk='])

    first.close()
    await new Promise<void>((resolve) => setImmediate(resolve))
    // Input typed while reconnecting waits in the bounded queue.
    sendTerminalInput(target, 'ls\r')
    assert.deepEqual(first.sent, [])

    // The backoff-scheduled reopen creates a fresh socket that resumes from the last id.
    let second = FakeWebSocket.latest!
    const startedAt = Date.now()
    while (second === first && Date.now() - startedAt < 2000) {
      await new Promise<void>((resolve) => setImmediate(resolve))
      second = FakeWebSocket.latest!
    }
    assert.notEqual(second, first)
    second.readyState = 1
    second.onopen?.()
    assert.deepEqual(JSON.parse(second.sent[0]!), { type: 'input', data: 'ls\r' })
    assert.match(
      second.url,
      /lastEventId=41$/,
      'the reconnect resumes after the last seen output id',
    )
    page.hidden = true
    page.dispatchEvent(new Event('visibilitychange'))
    assert.equal(second.readyState, 3)
    second.onmessage?.({ data: JSON.stringify({ type: 'output', id: 42, data: 'YQ==' }) })
    assert.deepEqual(outputs, ['aGk='])
    page.hidden = false
    page.dispatchEvent(new Event('visibilitychange'))
    const resumed = FakeWebSocket.latest!
    assert.notEqual(resumed, second)
    assert.match(resumed.url, /lastEventId=41$/)
    second.onclose?.({ code: 1000 })
    resumed.onmessage?.({ data: JSON.stringify({ type: 'output', id: 42, data: 'YQ==' }) })
    assert.deepEqual(outputs, ['aGk=', 'YQ=='])
    unsubscribe()
    page.dispatchEvent(new Event('visibilitychange'))
    assert.equal(FakeWebSocket.latest, resumed)
  } finally {
    if (originalDocument) Object.defineProperty(globalThis, 'document', originalDocument)
    else Reflect.deleteProperty(globalThis, 'document')
    ;(globalThis as { WebSocket?: unknown }).WebSocket = originalWebSocket
    ;(globalThis as { location?: unknown }).location = originalLocation
    globalThis.fetch = originalFetch
  }
})

test('builds an image URL without a request or a session identifier', () => {
  assert.equal(sessionImageUrl('a'.repeat(64)), `/api/images/${'a'.repeat(64)}`)
})
