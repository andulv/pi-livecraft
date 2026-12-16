import assert from 'node:assert/strict'
import { BrowserMetrics } from '../server/features/browser/metrics.ts'
import { EventEmitter } from 'node:events'
import test from 'node:test'
import {
  BrowserService,
  parseBrowserDescriptors,
  parseBrowserId,
} from '../server/features/browser/browser-service.ts'
import {
  BrowserSession,
  pickerProbeDelayMs,
  pickerRecheckIntervalMs,
} from '../server/features/browser/browser-session.ts'
import type {
  PlaywrightBrowser,
  PlaywrightCdpSession,
  PlaywrightDialog,
  PlaywrightPage,
} from '../server/features/browser/playwright-browser.ts'
import type { JsonObject } from '../shared/types.ts'

function descriptor(name: string, workspaceDir = '/workspace/a') {
  return {
    title: name,
    workspaceDir,
    endpoint: `/tmp/${name}.sock`,
    playwrightLib: '/installed/playwright',
    browser: { browserName: 'chromium' },
  }
}

type CdpResponder = (method: string, params?: JsonObject) => JsonObject

class FakeCdp extends EventEmitter implements PlaywrightCdpSession {
  calls: Array<{ method: string; params?: JsonObject }> = []
  detached = false
  readonly respond: CdpResponder
  constructor(respond: CdpResponder = () => ({})) {
    super()
    this.respond = respond
  }
  async send(method: string, params?: JsonObject): Promise<JsonObject> {
    this.calls.push({ method, params })
    return this.respond(method, params)
  }
  async detach(): Promise<void> {
    this.detached = true
  }
}

class FakePage extends EventEmitter implements PlaywrightPage {
  closed = false
  sessions: FakeCdp[] = []
  titleReads = 0
  respond: CdpResponder | undefined
  url(): string {
    return 'https://example.test'
  }
  async title(): Promise<string> {
    this.titleReads++
    return 'Example'
  }
  isClosed(): boolean {
    return this.closed
  }
  async close(): Promise<void> {
    this.closed = true
    this.emit('close')
  }
  context() {
    return {
      newCDPSession: async () => {
        const cdp = new FakeCdp(this.respond)
        this.sessions.push(cdp)
        return cdp
      },
    }
  }
}

class FakeBrowser extends EventEmitter implements PlaywrightBrowser {
  pages = [new FakePage(), new FakePage()]
  connected = true
  contexts() {
    return [{ pages: () => this.pages }]
  }
  isConnected(): boolean {
    return this.connected
  }
  async close(): Promise<void> {
    this.connected = false
    this.emit('disconnected')
  }
}

const settle = () => new Promise<void>((resolve) => setImmediate(resolve))

test('discovery accepts only scoped local Chromium descriptors and uses opaque IDs', () => {
  const good = descriptor('agent-a')
  const parsed = parseBrowserDescriptors({
    servers: [
      good,
      good,
      { ...good, workspaceDir: undefined },
      { ...good, browser: { browserName: 'firefox' } },
      { ...good, endpoint: 'ws://example.test' },
      { ...good, playwrightLib: 'relative' },
      { ...good, title: '--playwright-internal-dashboard' },
      null,
    ],
  })
  assert.equal(parsed.length, 1)
  assert.match(parsed[0].id, /^[a-f0-9]{24}$/)
  assert.equal(parsed[0].name, 'agent-a')
  assert.throws(() => parseBrowserDescriptors({}), /0.1.23/)
  assert.equal(parseBrowserId('../other'), null)
  assert.equal(parseBrowserId('a'.repeat(65)), null)
})

test('shares discovery across workspaces and callers, canonicalizes scope, and never connects just to list', async () => {
  let reads = 0
  let connects = 0
  let now = 0
  const service = new BrowserService({
    readListing: async () => {
      reads++
      await settle()
      return { servers: [descriptor('a', '/alias'), descriptor('b', '/workspace/b')] }
    },
    canonicalize: async (path) => path === '/alias' ? '/workspace/a' : path,
    connect: async () => {
      connects++
      return new FakeBrowser()
    },
    now: () => now,
  })
  const [a, b, inventory] = await Promise.all([
    service.list('/workspace/a'),
    service.list('/workspace/b'),
    service.listWorkspaces(),
  ])
  assert.equal(reads, 1)
  assert.equal(connects, 0)
  assert.deepEqual(a.map((entry) => entry.name), ['a'])
  assert.deepEqual(b.map((entry) => entry.name), ['b'])
  assert.deepEqual(Object.keys(a[0]).sort(), ['id', 'name'])
  assert.deepEqual(inventory, [
    { workspacePath: '/workspace/a', sessions: a },
    { workspacePath: '/workspace/b', sessions: b },
  ])
  await service.listWorkspaces()
  assert.equal(reads, 1)
  now = 3_100
  await service.tabs('/workspace/a', a[0].id)
  assert.equal(reads, 1, 'the next viewed-tab poll must not spawn discovery again')
  now = 6_001
  await service.list('/workspace/a')
  assert.equal(reads, 2)
})

test('unreachable browsers skip repeated connection attempts but can recover', async () => {
  let attempts = 0
  let now = 0
  const service = new BrowserService({
    readListing: async () => ({ servers: [descriptor('a')] }),
    canonicalize: async path => path,
    now: () => now,
    connect: async () => {
      if (++attempts === 1) throw new Error('unreachable')
      return new FakeBrowser()
    },
  })
  const [{ id }] = await service.list('/workspace/a')
  await assert.rejects(service.tabs('/workspace/a', id), /unreachable/)
  now = 3_100
  await assert.rejects(service.tabs('/workspace/a', id), /unreachable/)
  assert.equal(attempts, 1)
  now = 10_001
  assert.equal((await service.tabs('/workspace/a', id)).length, 2)
})

test('scope is checked before connection, concurrent tab reads share work, and tab closure is not browser failure', async () => {
  const browser = new FakeBrowser()
  let connects = 0
  let now = 0
  const service = new BrowserService({
    readListing: async () => ({ servers: [descriptor('a')] }),
    canonicalize: async (path) => path,
    connect: async () => {
      connects++
      return browser
    },
    now: () => now,
  })
  const [{ id }] = await service.list('/workspace/a')
  await assert.rejects(service.tabs('/workspace/b', id), /no longer available/)
  assert.equal(connects, 0)
  const [first, second] = await Promise.all([
    service.tabs('/workspace/a', id),
    service.tabs('/workspace/a', id),
  ])
  assert.deepEqual(first, second)
  assert.equal(connects, 1)
  assert.equal(browser.pages[0].titleReads, 1)
  assert.equal(first.length, 2)
  const session = await service.session('/workspace/a', id, first[0].id)
  assert.equal(service.captureSamples().length, 1)
  browser.pages[0].closed = true
  browser.pages[0].emit('close')
  browser.pages.shift()
  now = 100 // immediate reconciliation inside the cached title window
  const remaining = await service.tabs('/workspace/a', id)
  assert.equal(remaining.length, 1)
  assert.equal(remaining[0].id, first[1].id)
  browser.pages.push(new FakePage())
  const added = await service.tabs('/workspace/a', id)
  assert.equal(added.length, 2)
  assert.equal(added[0].id, remaining[0].id)
  assert.notEqual(added[1].id, first[0].id)
  await service.tabs('/workspace/a', id)
  assert.equal(browser.pages[1].titleReads, 1)
  assert.equal(session.status().state, 'stopped')
  await assert.rejects(service.session('/workspace/a', id, first[0].id), /tab has closed/)
  assert.equal(browser.connected, true)
  await service.disconnectAll()
  assert.equal(browser.pages[0].closed, false)
})

test('connected reads skip expired discovery but never cross workspace scope', async () => {
  let now = 0
  let lists = 0
  let scope = '/workspace/a'
  const browser = new FakeBrowser()
  const service = new BrowserService({
    now: () => now,
    canonicalize: async path => path,
    readListing: async () => {
      lists++
      return { servers: [descriptor('a', scope)] }
    },
    connect: async () => browser,
  })
  const [{ id }] = await service.list(scope)
  const [tab] = await service.tabs(scope, id)
  now = 6_000
  await service.session(scope, id, tab.id)
  await service.tabs(scope, id)
  assert.equal(lists, 1)
  await assert.rejects(service.tabs('/workspace/b', id), /workspace/)
  assert.equal(browser.connected, true)
  scope = '/workspace/b'
  now = 12_000
  await service.list(scope)
  await settle()
  assert.equal(browser.connected, false, 'a changed canonical scope releases the old observer')
  await assert.rejects(service.session('/workspace/a', id, tab.id), /workspace/)
})

test('one unresponsive tab cannot stall the whole tab inventory', async () => {
  const browser = new FakeBrowser()
  const service = new BrowserService({
    readListing: async () => ({ servers: [descriptor('a')] }),
    canonicalize: async (path) => path,
    connect: async () => browser,
    titleTimeoutMs: 50,
  })
  const [{ id }] = await service.list('/workspace/a')
  // A busy or dialog-blocked renderer never answers the title RPC; the inventory must
  // still settle, with the unresponsive tab's title empty and the healthy tab intact.
  browser.pages[0].title = async () => new Promise<string>(() => {})
  const tabs = await service.tabs('/workspace/a', id)
  assert.equal(tabs.length, 2)
  assert.equal(tabs[0].title, '')
  assert.equal(tabs[1].title, 'Example')
})

test('disappearing browsers release observers and failed discovery is bounded', async () => {
  let now = 0
  let exists = true
  const browser = new FakeBrowser()
  const service = new BrowserService({
    readListing: async () => ({ servers: exists ? [descriptor('a')] : [] }),
    canonicalize: async (path) => path,
    connect: async () => browser,
    now: () => now,
  })
  const [{ id }] = await service.list('/workspace/a')
  await service.tabs('/workspace/a', id)
  exists = false
  now = 6_001
  assert.deepEqual(await service.list('/workspace/a'), [])
  await settle()
  assert.equal(browser.connected, false)
  assert.equal(browser.pages.some((page) => page.closed), false)
  let attempts = 0
  const failed = new BrowserService({
    readListing: async () => {
      attempts++
      throw new Error('unavailable')
    },
    now: () => now,
  })
  await assert.rejects(failed.list('/workspace'), /unavailable/)
  await assert.rejects(failed.list('/workspace'), /unavailable/)
  assert.equal(attempts, 1)
})

test('capture starts only for viewers, is shared, forwards input, and detaches without closing pages', async () => {
  const page = new FakePage()
  let now = 0
  const metrics = new BrowserMetrics(() => now)
  const session = new BrowserSession(page, metrics)
  assert.equal(page.sessions.length, 0)
  session.addViewer()
  session.addViewer()
  await settle()
  assert.equal(page.sessions.length, 1)
  const cdp = page.sessions[0]
  assert.equal(cdp.calls.filter((call) => call.method === 'Page.startScreencast').length, 1)
  assert.equal(session.status().state, 'live')
  now = 21
  cdp.emit('Page.screencastFrame', {
    data: Buffer.from('frame').toString('base64'),
    sessionId: 1,
    metadata: { deviceWidth: 1280, deviceHeight: 720 },
  })
  assert.equal(session.currentFrame()?.toString(), 'frame')
  assert.equal(metrics.window.firstFrameMaxMs, 21)
  assert.equal(metrics.window.frames, 1)
  assert.equal(metrics.window.bytes, 5)
  await session.dispatchInput({ type: 'insertText', text: 'hello' })
  assert.equal(cdp.calls.at(-1)?.method, 'Input.insertText')
  session.releaseViewer()
  await settle()
  assert.equal(cdp.detached, false)
  session.releaseViewer()
  await settle()
  assert.equal(cdp.detached, true)
  assert.equal(page.closed, false)
  session.addViewer()
  await settle()
  assert.equal(page.sessions.length, 2)
  session.dispose()
  await settle()
  assert.equal(page.sessions[1].detached, true)
  assert.equal(page.closed, false)
  assert.equal(metrics.window.captureStarts, 2)
  assert.equal(metrics.window.captureRestarts, 1)
  assert.equal(metrics.window.captureStops, 2)
  assert.equal(metrics.window.live, 0)
  await assert.rejects(session.navigate('https://example.test'), /tab has closed/)
})

test('page credits accelerate during responsive input without skipping or duplicating overlapping frames', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] })
  t.mock.method(performance, 'now', () => Date.now())
  const page = new FakePage()
  const session = new BrowserSession(page)
  t.after(() => session.dispose())
  session.addViewer()
  session.addViewer()
  await settle()
  assert.equal(page.sessions.length, 1)
  const cdp = page.sessions[0]
  const tick = (ms: number) => t.mock.timers.tick(ms)
  const frame = (sessionId: number) => cdp.emit('Page.screencastFrame', { sessionId })
  const credits = () =>
    cdp
      .calls
      .filter(call => call.method === 'Page.screencastFrameAck')
      .map(call => call.params?.sessionId)
  const move = {
    type: 'mouseMoved',
    x: 1,
    y: 1,
    button: 'none',
    clickCount: 0,
    modifiers: 0,
  } as const
  const key = { type: 'insertText', text: 'x' } as const

  // Neither plain movement nor typing into an unmeasured or slow viewer should boost.
  frame(1)
  await session.dispatchInput(move, 5)
  await session.dispatchInput(key)
  await session.dispatchInput(key, 50)
  tick(84)
  assert.deepEqual(credits(), [])
  tick(1)
  assert.deepEqual(credits(), [1])

  // Equal IDs still represent separate credits. Multiple viewers' inputs can shorten
  // the first wait but cannot keep postponing it or drain all three credits at once.
  frame(2)
  frame(2)
  frame(3)
  tick(20)
  await session.dispatchInput({ ...move, button: 'left' }, 10)
  tick(21)
  await session.dispatchInput(key, 5)
  assert.deepEqual(credits(), [1])
  tick(1)
  assert.deepEqual(credits(), [1, 2])
  tick(42)
  assert.deepEqual(credits(), [1, 2, 2])
  tick(42)
  assert.deepEqual(credits(), [1, 2, 2, 3])
  tick(300)
  frame(4)
  tick(84)
  assert.deepEqual(credits(), [1, 2, 2, 3])
  tick(1)
  assert.deepEqual(credits(), [1, 2, 2, 3, 4])

  // A wheel extends an active period; detach cancels both its queued credit and demand.
  await session.dispatchInput(key, 4)
  tick(250)
  await session.dispatchInput({
    type: 'mouseWheel',
    x: 1,
    y: 2,
    deltaX: 0,
    deltaY: 4,
    modifiers: 0,
  }, 5)
  tick(100)
  frame(5)
  tick(42)
  assert.deepEqual(credits(), [1, 2, 2, 3, 4, 5])
  frame(6)
  session.releaseViewer()
  session.releaseViewer()
  await settle()
  session.addViewer()
  await settle()
  const restarted = page.sessions[1]
  restarted.emit('Page.screencastFrame', { sessionId: 7 })
  tick(84)
  assert.equal(restarted.calls.some(call => call.method === 'Page.screencastFrameAck'), false)
  assert.deepEqual(credits(), [1, 2, 2, 3, 4, 5])
  tick(1)
  assert.equal(restarted.calls.filter(call => call.method === 'Page.screencastFrameAck').length, 1)
})

test('an explicit resize without a viewer applies without starting capture', async () => {
  const page = new FakePage()
  const session = new BrowserSession(page)
  try {
    await session.setViewport({ width: 800, height: 600, mobile: false })
    await settle()
    assert.equal(page.sessions.length, 1)
    assert.deepEqual(page.sessions[0].calls.map(call => call.method), [
      'Emulation.setDeviceMetricsOverride',
    ])
  } finally {
    session.dispose()
    await settle()
    assert.ok(page.sessions.every(cdp => cdp.detached))
  }
})

test('a rejected resize does not publish or remember unapplied dimensions', async () => {
  const page = new FakePage()
  const session = new BrowserSession(page)
  session.addViewer()
  await settle()
  const cdp = page.sessions[0]
  try {
    cdp.emit('Page.screencastFrame', { metadata: { deviceWidth: 1280, deviceHeight: 900 } })
    page.respond = (method) => {
      if (method === 'Emulation.setDeviceMetricsOverride') throw new Error('resize failed')
      return {}
    }
    await assert.rejects(
      session.setViewport({ width: 390, height: 844, mobile: true }),
      /resize failed/,
    )
    assert.equal(session.status().viewport?.width, 1280)
  } finally {
    session.dispose()
  }
})

test('viewport emulation survives a capture restart and stale frames cannot override it', async () => {
  const page = new FakePage()
  const session = new BrowserSession(page)
  session.addViewer()
  await settle()
  assert.equal(page.sessions.length, 1)
  const cdp = page.sessions[0]
  await session.setViewport({ width: 390, height: 844, mobile: true })
  const override = page.sessions.flatMap(s => s.calls).find((call) =>
    call.method === 'Emulation.setDeviceMetricsOverride'
  )
  assert.ok(override)
  assert.equal(override.params?.width, 390)
  assert.equal(override.params?.deviceScaleFactor, 2)
  assert.equal(session.status().viewport?.width, 390)
  // A frame captured before the override took effect reports the old size; while the
  // emulation is active it must not report the viewport back.
  cdp.emit('Page.screencastFrame', {
    data: Buffer.from('stale').toString('base64'),
    sessionId: 1,
    metadata: { deviceWidth: 1280, deviceHeight: 900 },
  })
  assert.equal(session.status().viewport?.width, 390)
  assert.notEqual(session.currentFrame()?.toString(), 'stale')
  await settle()
  const active = [...page.sessions].reverse().find(s =>
    !s.detached && s.calls.some(c => c.method === 'Page.startScreencast')
  )!
  active.emit('Page.screencastFrame', { metadata: { deviceWidth: 390, deviceHeight: 844 } })
  active.emit('Page.screencastFrame', { metadata: { deviceWidth: 800, deviceHeight: 600 } })
  assert.equal(session.status().viewport?.width, 800, 'agent resize after preset')
  // Reattaching is read-only; an agent may also have resized while nobody watched.
  session.releaseViewer()
  await settle()
  session.addViewer()
  await settle()
  await settle()
  assert.ok(
    !page.sessions.at(-1)?.calls.some(c => c.method === 'Emulation.setDeviceMetricsOverride'),
  )
  session.dispose()
  await settle()
})

test('disposal while screencast startup is pending cannot return a stopped page to live', async () => {
  const page = new FakePage()
  const cdp = new FakeCdp()
  let finish!: (value: JsonObject) => void
  cdp.send = async (method) =>
    method === 'Page.startScreencast'
      ? new Promise<JsonObject>((resolve) => {
        finish = resolve
      })
      : {}
  page.context = () => ({ newCDPSession: async () => cdp })
  const session = new BrowserSession(page)
  session.addViewer()
  await settle()
  session.dispose()
  finish({})
  await settle()
  assert.equal(session.status().state, 'stopped')
  assert.equal(cdp.detached, true)
})

test('observer teardown during CDP attachment does not leak a capture', async () => {
  const page = new FakePage()
  const cdp = new FakeCdp()
  let resolve!: (value: FakeCdp) => void
  page.context = () => ({
    newCDPSession: () =>
      new Promise<FakeCdp>((done) => {
        resolve = done
      }),
  })
  const session = new BrowserSession(page)
  session.addViewer()
  await settle()
  session.dispose()
  resolve(cdp)
  await settle()
  assert.equal(cdp.detached, true)
  assert.equal(cdp.calls.some((call) => call.method === 'Page.startScreencast'), false)
})

class FakeDialog implements PlaywrightDialog {
  answers: string[] = []
  readonly kind: string
  readonly text: string
  readonly initial: string
  constructor(kind: string, text: string, initial = '') {
    this.kind = kind
    this.text = text
    this.initial = initial
  }
  type(): string {
    return this.kind
  }
  message(): string {
    return this.text
  }
  defaultValue(): string {
    return this.initial
  }
  async accept(promptText?: string): Promise<void> {
    this.answers.push(`accept:${promptText ?? ''}`)
  }
  async dismiss(): Promise<void> {
    this.answers.push('dismiss')
  }
}

test('follows dialogs without a viewer and answers only the dialog the viewer saw', async () => {
  const page = new FakePage()
  const session = new BrowserSession(page)
  const snapshots: unknown[] = []
  session.subscribe((event) => {
    if (event.type === 'ui') snapshots.push(event.ui)
  })
  const first = new FakeDialog('prompt', 'Name?', 'Ada')
  page.emit('dialog', first)
  assert.deepEqual(session.ui(), {
    loading: false,
    dialog: { id: 1, type: 'prompt', message: 'Name?', defaultPrompt: 'Ada' },
  })
  await session.answerDialog({ dialogId: 2, accept: true })
  assert.deepEqual(first.answers, [])
  await session.answerDialog({ dialogId: 1, accept: true, promptText: 'Grace' })
  assert.deepEqual(first.answers, ['accept:Grace'])
  page.emit('dialogclosed', first)
  assert.deepEqual(session.ui(), { loading: false })

  // The agent answered first: the viewer's late answer cannot reach the next dialog.
  const second = new FakeDialog('confirm', 'Sure?')
  page.emit('dialog', second)
  page.emit('dialogclosed', second)
  const third = new FakeDialog('alert', 'Saved')
  page.emit('dialog', third)
  await session.answerDialog({ dialogId: 2, accept: false })
  assert.deepEqual(third.answers, [])
  assert.equal(snapshots.length, 5)
  session.dispose()
  page.emit('dialog', new FakeDialog('alert', 'After close'))
  assert.equal(snapshots.length, 5)
})

test('reports main-frame loading and probes pickers after input, never during dialogs', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const page = new FakePage()
  let picker: string | null = 'select'
  let worlds = 0
  let destroyedWorld: number | undefined
  page.respond = (method, params) => {
    if (method === 'Page.getFrameTree') return { frameTree: { frame: { id: 'main' } } }
    if (method === 'Page.createIsolatedWorld') return { executionContextId: ++worlds }
    if (method === 'Runtime.evaluate') {
      if (params?.contextId === destroyedWorld) throw new Error('Cannot find context')
      return { result: { value: picker } }
    }
    return {}
  }
  const session = new BrowserSession(page)
  session.addViewer()
  await settle()
  const cdp = page.sessions[0]
  const evaluations = () => cdp.calls.filter((call) => call.method === 'Runtime.evaluate')
  const input = async (type: 'mouseMoved' | 'mousePressed' | 'mouseReleased') => {
    await session.dispatchInput({ type, x: 1, y: 1, button: 'left', clickCount: 1, modifiers: 0 })
  }
  const elapse = async (ms: number) => {
    t.mock.timers.tick(ms)
    await settle()
  }

  cdp.emit('Page.frameStartedLoading', { frameId: 'child' })
  assert.equal(session.ui().loading, false)
  cdp.emit('Page.frameStartedLoading', { frameId: 'main' })
  assert.equal(session.ui().loading, true)
  cdp.emit('Page.frameStoppedLoading', { frameId: 'main' })
  assert.equal(session.ui().loading, false)

  await input('mouseMoved')
  await elapse(pickerProbeDelayMs)
  assert.equal(evaluations().length, 0)

  // A burst of input yields one probe, in the isolated world.
  await input('mousePressed')
  await input('mouseReleased')
  await elapse(pickerProbeDelayMs)
  assert.equal(evaluations().length, 1)
  assert.equal(evaluations()[0]?.params?.contextId, 1)
  assert.equal(session.ui().picker, 'select')

  // Closed without viewer input (agent, script, blur): the recheck while open notices.
  picker = null
  await elapse(pickerRecheckIntervalMs)
  assert.equal(session.ui().picker, undefined)
  await elapse(pickerRecheckIntervalMs * 3)
  assert.equal(evaluations().length, 2)

  // A navigation destroyed the world: one fresh world, then the answer.
  destroyedWorld = 1
  picker = 'color'
  await input('mousePressed')
  await elapse(pickerProbeDelayMs)
  assert.equal(session.ui().picker, 'color')
  assert.equal(evaluations().at(-1)?.params?.contextId, 2)

  // Evaluation would wait for a dialog to close, so none is attempted meanwhile.
  const dialog = new FakeDialog('alert', 'Hi')
  page.emit('dialog', dialog)
  const before = evaluations().length
  await input('mousePressed')
  await elapse(pickerProbeDelayMs + pickerRecheckIntervalMs)
  assert.equal(evaluations().length, before)
  page.emit('dialogclosed', dialog)

  // Loading and picker state belong to the capture session.
  cdp.emit('Page.frameStartedLoading', { frameId: 'main' })
  session.releaseViewer()
  await settle()
  assert.deepEqual(session.ui(), { loading: false })
  session.dispose()
})

const sessionId = 'livecraft-01a1ae5d-84f5-7553-9f62-3a0f266dd84e'

/** Discovery reports the browser only after `open` ran, like the real CLI. */
function lifecycleService(
  options: { openName?: string; connect?: () => Promise<FakeBrowser> } = {},
) {
  let now = 0
  const runs: Array<{ cwd: string; args: string[] }> = []
  const marks: string[] = []
  const delays: number[] = []
  const browser = options.connect ? undefined : new FakeBrowser()
  const service = new BrowserService({
    readListing: async () => {
      const opened = runs.find((run) => run.args[2] === 'open')
      const closed = runs.some((run) => run.args[2] === 'close')
      const name = opened?.args[1]
      return {
        servers: name && !closed && (!options.openName || name === options.openName)
          ? [descriptor(name)]
          : [],
      }
    },
    canonicalize: async (path) => path,
    connect: options.connect ?? (async () => browser as FakeBrowser),
    now: () => now,
    runCli: async (cwd, args) => {
      runs.push({ cwd, args })
      if (args[2] === 'tab-new') browser?.pages.push(new FakePage())
    },
    markWorkspace: async (cwd) => {
      marks.push(cwd)
    },
    delay: async ms => {
      delays.push(ms)
    },
  })
  return { service, runs, marks, browser, delays }
}

test('a UI-opened browser is CLI-named for its Pi session, scoped to the workspace, and never replaces an open one', async () => {
  const { service, runs, marks } = lifecycleService()
  const created = await service.createSession('/workspace/a', sessionId)
  assert.deepEqual(runs[0], {
    cwd: '/workspace/a',
    args: ['-s', sessionId, 'open', '--browser=chrome'],
  })
  assert.deepEqual(marks, ['/workspace/a'], 'CLI scope needs the .playwright marker')
  assert.match(created.browserId ?? '', /^[a-f0-9]{24}$/)
  assert.ok(created.pageId)
  await assert.rejects(
    service.createSession('/workspace/a', sessionId),
    /already has an open browser\. Open a tab instead/,
  )
  assert.equal(runs.filter((run) => run.args[2] === 'open').length, 1)
  assert.equal(parseBrowserId(sessionId), sessionId)
})

test('concurrent creates start one browser, and another workspace may use the same name', async () => {
  const { service, runs } = lifecycleService()
  const [first, second] = await Promise.all([
    service.createSession('/workspace/a', sessionId),
    service.createSession('/workspace/a', sessionId),
  ])
  assert.deepEqual(first, second)
  assert.equal(runs.filter((run) => run.args[2] === 'open').length, 1)
  await service.createSession('/workspace/b', sessionId)
  assert.equal(runs.filter((run) => run.args[2] === 'open').length, 2)
})

test('a new tab is reported by its own ID, and a closed browser is not addressed by ID', async () => {
  const { service, runs, browser, delays } = lifecycleService()
  const created = await service.createSession('/workspace/a', sessionId)
  assert.equal(browser?.pages[0].titleReads, 0)
  const before = await service.tabs('/workspace/a', created.browserId as string)
  const external = new FakePage()
  browser?.pages.push(external)
  const first = await service.createTab('/workspace/a', created.browserId as string)
  assert.deepEqual(delays, [])
  const after = await service.tabs('/workspace/a', created.browserId as string)
  assert.equal(
    first.pageId,
    after.at(-1)?.id,
    'ignore a tab added by another client before tab-new',
  )
  assert.deepEqual(runs.at(-1)?.args, ['-s', sessionId, 'tab-new'])
  const added = await service.createTab('/workspace/a', created.browserId as string)
  assert.ok(added.pageId)
  assert.ok(before.every((tab) => tab.id !== added.pageId))
  assert.equal(added.browserId, created.browserId)
  await assert.rejects(service.createTab('/workspace/b', created.browserId as string), /workspace/)
})

test('a stopped notification cannot reconcile the viewer to the tab being closed', async () => {
  const { service, browser } = lifecycleService()
  const { browserId, pageId } = await service.createSession('/workspace/a', sessionId)
  assert.ok(browserId && pageId && browser)
  const tabs = await service.tabs('/workspace/a', browserId)
  const session = await service.session('/workspace/a', browserId, pageId)
  const page = browser.pages[0]
  let stopped = 0
  session.subscribe(event => {
    if (event.type === 'status' && event.status.state === 'stopped') {
      stopped++
      assert.ok(page.isClosed())
    }
  })
  const close = page.close.bind(page)
  page.close = async () => {
    throw new Error('close failed')
  }
  await assert.rejects(service.closeTab('/workspace/a', browserId, pageId), /close failed/)
  assert.equal(stopped, 0)
  page.close = close
  await service.closeTab('/workspace/a', browserId, pageId)
  assert.equal(stopped, 1)
  assert.deepEqual(await service.tabs('/workspace/a', browserId), [tabs[1]])
})

test('closing one tab leaves the CLI browser and its other tabs running', async () => {
  const { service, browser } = lifecycleService()
  const created = await service.createSession('/workspace/a', sessionId)
  const browserId = created.browserId as string
  const tabs = await service.tabs('/workspace/a', browserId)
  await service.closeTab('/workspace/a', browserId, tabs[0].id)
  assert.equal(browser?.pages[0].closed, true)
  assert.equal(browser?.connected, true)
  const rest = await service.tabs('/workspace/a', browserId)
  assert.deepEqual(rest.map((tab) => tab.id), [tabs[1].id])
  await assert.rejects(service.closeTab('/workspace/a', browserId, tabs[0].id), /tab has closed/)
})

test('confirmed close removes only its descriptor without another list or extending discovery TTL', async () => {
  let now = 0
  let lists = 0
  const service = new BrowserService({
    readListing: async () => {
      lists++
      return { servers: [descriptor('a'), descriptor('b')] }
    },
    now: () => now,
    canonicalize: async path => path,
    runCli: async () => {},
  })
  const [a, b] = await service.list('/workspace/a')
  now = 4_000
  await service.closeSession('/workspace/a', a.id)
  assert.deepEqual(await service.list('/workspace/a'), [b])
  assert.deepEqual(await service.listWorkspaces(), [{
    workspacePath: '/workspace/a',
    sessions: [b],
  }])
  assert.equal(lists, 1)
  now = 5_001
  assert.deepEqual(await service.list('/workspace/a'), [a, b], 'external relaunch is discovered')
  assert.equal(lists, 2)
})

test('a discovery racing a confirmed close is not reused as the next inventory', async () => {
  let now = 0
  let lists = 0
  const service = new BrowserService({
    readListing: async () => ({ servers: ++lists <= 2 ? [descriptor('a')] : [] }),
    canonicalize: async path => path,
    now: () => now,
    runCli: async (): Promise<void> => {
      // A second panel refreshes after expiry while the close is still in flight.
      now = 6_000
      assert.equal((await service.list('/workspace/a')).length, 1)
    },
  })
  const [a] = await service.list('/workspace/a')
  await service.closeSession('/workspace/a', a.id)
  assert.deepEqual(await service.list('/workspace/a'), [])
  assert.equal(lists, 3)
})

test('closing a browser stops it by its resolved CLI name and drops it from discovery', async () => {
  const { service, runs, browser } = lifecycleService()
  const created = await service.createSession('/workspace/a', sessionId)
  const browserId = created.browserId as string
  await service.tabs('/workspace/a', browserId)
  assert.equal(browser?.connected, true)
  await service.closeSession('/workspace/a', browserId)
  assert.deepEqual(runs.at(-1)?.args, ['-s', sessionId, 'close'])
  assert.deepEqual(await service.list('/workspace/a'), [])
  await assert.rejects(service.closeSession('/workspace/a', browserId), /workspace/)
})
