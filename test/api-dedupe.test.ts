import assert from 'node:assert/strict'
import test from 'node:test'
import {
  closeBrowserSession,
  getBrowserSessions,
  getBrowserTabs,
  getGitProject,
  getQuotas,
  getWorkspaceFile,
  postClientLog,
} from '../src/api.ts'
import { requestCauseHeader, requestIdHeader } from '../shared/types.ts'

/** Replaces the global fetch for one test and restores it afterwards. */
function withFetch(
  handler: (url: string, init?: RequestInit) => Promise<Response>,
  run: () => Promise<void>,
): Promise<void> {
  const original = globalThis.fetch
  globalThis.fetch =
    ((input: unknown, init?: RequestInit) =>
      handler(typeof input === 'string' ? input : String(input), init)) as typeof fetch
  return run().finally(() => {
    globalThis.fetch = original
  })
}

test('failed JSON requests link to their backend trace without sending details', async () => {
  let requestId: string | null = null
  let log = ''
  await withFetch(async (url, init) => {
    if (url === '/api/client-log') {
      log = String(init?.body)
      return new Response('{}')
    }
    requestId = new Headers(init?.headers).get(requestIdHeader)
    return new Response('private failure', { status: 502 })
  }, async () => {
    await assert.rejects(getGitProject('/private/folder', 'test:failure'))
    assert.match(requestId ?? '', /^[0-9a-f]{16}$/)
    const { fields } = JSON.parse(log)
    assert.equal(fields.requestId, requestId)
    assert.equal(fields.route, 'git/project')
    assert.equal(fields.fault, 'decode')
    assert.equal(fields.status, 502)
    assert.ok(!log.includes('private'))
  })
})

test('performance posts waiting on the backend never block a client fault', async () => {
  const sources: string[] = []
  let release!: () => void
  const pending = new Promise<void>((resolve) => {
    release = resolve
  })
  await withFetch(async (_, init) => {
    const { source } = JSON.parse(String(init?.body))
    sources.push(source)
    if (source === 'client-performance') await pending
    return new Response('{}')
  }, async () => {
    const reports = [1, 2, 3].map(events => postClientLog('client-performance', { events }))
    await postClientLog('window-error', { fault: 'type' })
    release()
    await Promise.all(reports)
    assert.deepEqual(sources, ['client-performance', 'client-performance', 'window-error'])
  })
})

test('shares concurrent identical GET requests and refetches after they settle', async () => {
  let calls = 0
  await withFetch(
    async () => {
      calls += 1
      return new Response(JSON.stringify({ root: '/x', workspaces: [] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    },
    async () => {
      const [first, second] = await Promise.all([
        getGitProject('/x', 'test:dedupe'),
        getGitProject('/x', 'test:dedupe'),
      ])
      assert.equal(calls, 1)
      assert.deepEqual(first, second)
      await getGitProject('/x', 'test:dedupe')
      assert.equal(calls, 2)
    },
  )
})

test('a browser close separates inventory reads without an older completion evicting the new read', async () => {
  const pending: Array<() => void> = []
  await withFetch(async (_, init) => {
    if (init?.method === 'POST') return new Response('{}')
    await new Promise<void>(resolve => pending.push(resolve))
    return new Response('[]')
  }, async () => {
    const read = () =>
      Promise.all([getBrowserSessions('/workspace'), getBrowserTabs('/workspace', 'a')])
    const before = read()
    await closeBrowserSession('/workspace', 'a')
    const after = read()
    assert.equal(pending.length, 4)
    pending[0]()
    pending[1]()
    await before
    const shared = read()
    assert.equal(pending.length, 4)
    pending[2]()
    pending[3]()
    await Promise.all([after, shared])
  })
})

test('a timed-out browser inventory read releases all subscribers and the next poll retries', async t => {
  const deadline = new AbortController()
  const timeout = t.mock.method(
    AbortSignal,
    'timeout',
    () => deadline.signal.aborted ? new AbortController().signal : deadline.signal,
  )
  let calls = 0
  await withFetch(async (_url, init) => {
    assert.equal(init?.signal?.aborted, false)
    if (++calls > 1) return new Response('[]')
    return new Promise<Response>((_, reject) => {
      init?.signal?.addEventListener('abort', () => reject(init.signal?.reason))
    })
  }, async () => {
    const first = getBrowserTabs('/workspace', 'a')
    const second = getBrowserTabs('/workspace', 'a', 'browser:inventory-tabs')
    assert.equal(timeout.mock.callCount(), 1)
    deadline.abort()
    await Promise.all([
      assert.rejects(first, { name: 'AbortError' }),
      assert.rejects(second, { name: 'AbortError' }),
    ])
    assert.deepEqual(await getBrowserTabs('/workspace', 'a'), [])
    assert.equal(calls, 2)
  })
})

test('browser inventory and viewer share tab reads and preserve trigger attribution', async () => {
  const calls: Array<{ url: string; cause: string | null }> = []
  const tabs = [{ id: 'page-1', title: 'Example', url: 'https://example.test/' }]
  await withFetch(
    async (url, init) => {
      calls.push({ url, cause: new Headers(init?.headers).get(requestCauseHeader) })
      return new Response(JSON.stringify(tabs))
    },
    async () => {
      const result = await Promise.all([
        getBrowserTabs('/workspace one', 'browser/name', 'browser:inventory-tabs'),
        getBrowserTabs('/workspace one', 'browser/name'),
      ])
      assert.deepEqual(result, [tabs, tabs])
      assert.deepEqual(calls, [{
        url: '/api/browser/sessions/browser%2Fname/tabs?workspacePath=%2Fworkspace%20one',
        cause: 'browser:inventory-tabs',
      }])
      await getBrowserTabs('/workspace one', 'browser/name')
      assert.equal(calls[1]?.cause, 'browser:tabs')
    },
  )
})

test('cancelled file reads are independent, retry fresh, and do not report intentional aborts', async () => {
  let reads = 0
  const reports: string[] = []
  await withFetch(
    async (url, init) => {
      if (url === '/api/client-log') {
        reports.push(String(init?.body))
        return new Response('{}')
      }
      const version = ++reads
      if (version === 1) {
        await new Promise<void>((_, reject) => {
          init?.signal?.addEventListener('abort', () => reject(init.signal?.reason), { once: true })
        })
      }
      return new Response(JSON.stringify({ content: `version-${version}` }))
    },
    async () => {
      const controller = new AbortController()
      const cancelled = getWorkspaceFile('/x', 'file.txt', controller.signal)
      const rejection = assert.rejects(cancelled, { name: 'AbortError' })
      controller.abort()
      // This read starts before the aborted promise has settled.
      const fresh = getWorkspaceFile('/x', 'file.txt', new AbortController().signal)
      assert.equal((await fresh).content, 'version-2')
      await rejection
      assert.equal(reports.length, 0)
      assert.equal(
        (await getWorkspaceFile('/x', 'file.txt', new AbortController().signal)).content,
        'version-3',
      )
    },
  )
})

test('keeps distinct GET paths separate and never dedupes writes', async () => {
  const seen = new Map<string, number>()
  await withFetch(
    async (url) => {
      seen.set(url, (seen.get(url) ?? 0) + 1)
      const body = url.startsWith('/api/quotas')
        ? { providers: [] }
        : { root: '/x', workspaces: [] }
      return new Response(JSON.stringify(body), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    },
    async () => {
      await Promise.all([getGitProject('/x', 'test:dedupe'), getQuotas('test:dedupe')])
      // createSession is a POST (write) and must not be deduped even if called twice.
      const { createSession } = await import('../src/api.ts')
      await Promise.all([
        createSession('/x'),
        createSession('/x'),
      ])
      assert.equal(seen.get('/api/git/project?cwd=%2Fx'), 1)
      assert.equal(seen.get('/api/quotas'), 1)
      assert.equal(seen.get('/api/sessions'), 2)
    },
  )
})
