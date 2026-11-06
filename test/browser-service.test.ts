import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import test from 'node:test'
import {
  BrowserService,
  parseBrowserDescriptors,
  parseBrowserId,
} from '../server/features/browser/browser-service.ts'
import { BrowserSession } from '../server/features/browser/browser-session.ts'
import type {
  PlaywrightBrowser,
  PlaywrightCdpSession,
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

class FakeCdp extends EventEmitter implements PlaywrightCdpSession {
  calls: Array<{ method: string; params?: JsonObject }> = []
  detached = false
  async send(method: string, params?: JsonObject): Promise<JsonObject> {
    this.calls.push({ method, params })
    return {}
  }
  async detach(): Promise<void> {
    this.detached = true
  }
}

class FakePage extends EventEmitter implements PlaywrightPage {
  closed = false
  sessions: FakeCdp[] = []
  titleReads = 0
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
  context() {
    return {
      newCDPSession: async () => {
        const cdp = new FakeCdp()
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
  const [a, b] = await Promise.all([service.list('/workspace/a'), service.list('/workspace/b')])
  assert.equal(reads, 1)
  assert.equal(connects, 0)
  assert.deepEqual(a.map((entry) => entry.name), ['a'])
  assert.deepEqual(b.map((entry) => entry.name), ['b'])
  assert.deepEqual(Object.keys(a[0]).sort(), ['id', 'name'])
  await service.list('/workspace/a')
  assert.equal(reads, 1)
  now = 2_001
  await service.list('/workspace/a')
  assert.equal(reads, 2)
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
  now = 1_001
  const remaining = await service.tabs('/workspace/a', id)
  assert.equal(remaining[0].id, first[1].id)
  assert.equal(session.status().state, 'stopped')
  await assert.rejects(service.session('/workspace/a', id, first[0].id), /tab has closed/)
  assert.equal(browser.connected, true)
  await service.disconnectAll()
  assert.equal(browser.pages[0].closed, false)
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
  now = 2_001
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
  const session = new BrowserSession(page)
  assert.equal(page.sessions.length, 0)
  session.addViewer()
  session.addViewer()
  await settle()
  assert.equal(page.sessions.length, 1)
  const cdp = page.sessions[0]
  assert.equal(cdp.calls.filter((call) => call.method === 'Page.startScreencast').length, 1)
  assert.equal(session.status().state, 'live')
  cdp.emit('Page.screencastFrame', {
    data: Buffer.from('frame').toString('base64'),
    sessionId: 1,
    metadata: { deviceWidth: 1280, deviceHeight: 720 },
  })
  assert.equal(session.currentFrame()?.toString(), 'frame')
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
  await assert.rejects(session.navigate('https://example.test'), /tab has closed/)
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
