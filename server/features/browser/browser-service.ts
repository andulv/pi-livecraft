import { execFile } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { realpath } from 'node:fs/promises'
import { isAbsolute } from 'node:path'
import { promisify } from 'node:util'
import { isObject } from '../../../shared/is-object.ts'
import type { BrowserSessionInfo, BrowserTabInfo } from '../../../shared/types.ts'
import { measureOperation } from '../diagnostics/operations.ts'
import { BrowserSession } from './browser-session.ts'
import {
  connectPlaywrightBrowser,
  type BrowserDescriptor,
  type PlaywrightBrowser,
  type PlaywrightPage,
} from './playwright-browser.ts'

const execFileAsync = promisify(execFile)
const discoveryTtlMs = 2_000

export function parseBrowserId(value: unknown): string | null {
  return typeof value === 'string' && /^[a-zA-Z0-9_-]{1,64}$/.test(value) ? value : null
}

/** Ignore global/unscoped and non-Chromium servers; the viewer needs Chromium CDP. */
export function parseBrowserDescriptors(value: unknown): BrowserDescriptor[] {
  if (!isObject(value) || !Array.isArray(value.servers)) {
    throw new Error('Browser discovery requires playwright-cli 0.1.23 or newer')
  }
  const result = new Map<string, BrowserDescriptor>()
  for (const server of value.servers) {
    if (
      !isObject(server) || !isObject(server.browser)
      || server.browser.browserName !== 'chromium'
      || typeof server.title !== 'string' || server.title.startsWith('--playwright-internal')
      || typeof server.workspaceDir !== 'string' || !isAbsolute(server.workspaceDir)
      || typeof server.endpoint !== 'string' || !isAbsolute(server.endpoint)
      || typeof server.playwrightLib !== 'string' || !isAbsolute(server.playwrightLib)
    ) continue
    const id = createHash('sha256').update(server.endpoint).digest('hex').slice(0, 24)
    result.set(id, {
      id,
      name: server.title.slice(0, 256),
      workspacePath: server.workspaceDir,
      endpoint: server.endpoint,
      playwrightLib: server.playwrightLib,
    })
  }
  return [...result.values()]
}

async function readListing(): Promise<unknown> {
  try {
    const { stdout } = await execFileAsync('playwright-cli', ['list', '--all', '--json'], {
      env: { ...process.env, NO_UPDATE_NOTIFIER: '1' },
      timeout: 8_000,
      maxBuffer: 4 * 1024 * 1024,
      windowsHide: true,
    })
    return JSON.parse(stdout)
  } catch {
    // Do not expose CLI stderr or launch options, which may include private data.
    throw new Error('Unable to list browsers. Install playwright-cli 0.1.23 or newer and retry.')
  }
}

interface ConnectedBrowser {
  browser: PlaywrightBrowser
  pages: Map<string, { page: PlaywrightPage; session?: BrowserSession }>
  tabsSample?: { promise: Promise<BrowserTabInfo[]>; expiresAt: number }
}

interface BrowserServiceOptions {
  readListing?: () => Promise<unknown>
  connect?: (descriptor: BrowserDescriptor) => Promise<PlaywrightBrowser>
  canonicalize?: (path: string) => Promise<string>
  now?: () => number
}

/** Discovers agent-owned browsers. Livecraft only owns its observer connections. */
export class BrowserService {
  readonly #readListing: () => Promise<unknown>
  readonly #connect: (descriptor: BrowserDescriptor) => Promise<PlaywrightBrowser>
  readonly #canonicalize: (path: string) => Promise<string>
  readonly #now: () => number
  readonly #connections = new Map<string, Promise<ConnectedBrowser>>()
  #sample: { promise: Promise<BrowserDescriptor[]>; expiresAt: number } | undefined

  constructor(options: BrowserServiceOptions = {}) {
    this.#readListing = options.readListing ?? readListing
    this.#connect = options.connect ?? connectPlaywrightBrowser
    this.#canonicalize = options.canonicalize ?? realpath
    this.#now = options.now ?? Date.now
  }

  async list(workspacePath: string): Promise<BrowserSessionInfo[]> {
    return (await this.#descriptors())
      .filter((entry) => entry.workspacePath === workspacePath)
      .map(({ id, name }) => ({ id, name }))
      .sort((a, b) => a.name.localeCompare(b.name))
  }

  async tabs(workspacePath: string, browserId: string): Promise<BrowserTabInfo[]> {
    const connection = await this.#connection(workspacePath, browserId)
    if (connection.tabsSample && this.#now() < connection.tabsSample.expiresAt) {
      return connection.tabsSample.promise
    }
    this.#syncPages(connection)
    const sample = {
      expiresAt: Infinity,
      promise: measureOperation('browser-sessions', 'tabs', () =>
        Promise.all(
          [...connection.pages].map(async ([id, { page }]) => ({
            id,
            title: await page.title().catch(() => ''),
            url: page.url(),
          })),
        )),
    }
    connection.tabsSample = sample
    void sample
      .promise
      .finally(() => {
        sample.expiresAt = this.#now() + 1_000
      })
      .catch(() => {})
    return sample.promise
  }

  async session(workspacePath: string, browserId: string, pageId: string): Promise<BrowserSession> {
    const connection = await this.#connection(workspacePath, browserId)
    this.#syncPages(connection)
    const entry = connection.pages.get(pageId)
    if (!entry) throw new Error('This tab has closed. Select another tab.')
    entry.session ??= new BrowserSession(entry.page)
    this.#sessions.add(entry.session)
    return entry.session
  }

  #syncPages(connection: ConnectedBrowser): void {
    const pages = new Set(connection.browser.contexts().flatMap((context) => context.pages()))
    for (const [id, entry] of connection.pages) {
      if (!pages.has(entry.page) || entry.page.isClosed()) {
        entry.session?.dispose()
        if (entry.session) this.#sessions.delete(entry.session)
        connection.pages.delete(id)
      } else {
        pages.delete(entry.page)
      }
    }
    for (const page of pages) {
      if (!page.isClosed()) connection.pages.set(randomUUID(), { page })
    }
  }

  async #connection(workspacePath: string, browserId: string): Promise<ConnectedBrowser> {
    // Always revalidate scope; a guessed ID must never reach another workspace.
    const descriptor = (await this.#descriptors()).find((entry) =>
      entry.id === browserId && entry.workspacePath === workspacePath
    )
    if (!descriptor) throw new Error('This browser is no longer available in this workspace')
    let pending = this.#connections.get(browserId)
    if (!pending) {
      pending = measureOperation('browser-sessions', 'connect', async () => {
        const browser = await this.#connect(descriptor)
        if (!browser.isConnected()) throw new Error('Browser disconnected while attaching')
        const connection: ConnectedBrowser = { browser, pages: new Map() }
        browser.on('disconnected', () => {
          if (this.#connections.get(browserId) === pending) this.#connections.delete(browserId)
          for (const { session } of connection.pages.values()) {
            session?.dispose()
            if (session) this.#sessions.delete(session)
          }
        })
        return connection
      })
      this.#connections.set(browserId, pending)
      void pending.catch(() => {
        if (this.#connections.get(browserId) === pending) this.#connections.delete(browserId)
      })
    }
    return pending
  }

  #descriptors(): Promise<BrowserDescriptor[]> {
    if (this.#sample && this.#now() < this.#sample.expiresAt) return this.#sample.promise
    const sample = {
      expiresAt: Infinity,
      promise: measureOperation('browser-sessions', 'list', async () => {
        const descriptors = parseBrowserDescriptors(await this.#readListing())
        const canonical = new Map<string, Promise<string>>()
        const resolved = await Promise.all(descriptors.map(async (entry) => {
          let path = canonical.get(entry.workspacePath)
          if (!path) {
            path = this.#canonicalize(entry.workspacePath).catch(() => '')
            canonical.set(entry.workspacePath, path)
          }
          return { ...entry, workspacePath: await path }
        }))
        const ids = new Set(resolved.map((entry) => entry.id))
        for (const [id, connection] of this.#connections) {
          if (!ids.has(id)) {
            this.#connections.delete(id)
            void connection.then((value) => this.#disconnect(value)).catch(() => {})
          }
        }
        return resolved
      }),
    }
    this.#sample = sample
    void sample
      .promise
      .finally(() => {
        sample.expiresAt = this.#now() + discoveryTtlMs
      })
      .catch(() => {})
    return sample.promise
  }

  async #disconnect(connection: ConnectedBrowser): Promise<void> {
    for (const { session } of connection.pages.values()) {
      session?.dispose()
      if (session) this.#sessions.delete(session)
    }
    // connect() marks close as client-disconnect; do not close pages or contexts.
    await connection.browser.close()
  }

  captureSamples(): Array<
    { session: BrowserSession } & ReturnType<BrowserSession['captureCounters']>
  > {
    return [...this.#sessions].map((session) => ({ session, ...session.captureCounters() }))
  }

  // Capture sampling must stay synchronous and must not cause discovery or connections.
  readonly #sessions = new Set<BrowserSession>()

  async disconnectAll(): Promise<void> {
    const pending = [...this.#connections.values()]
    this.#connections.clear()
    this.#sample = undefined
    await Promise.allSettled(pending.map(async (connection) => this.#disconnect(await connection)))
    this.#sessions.clear()
  }
}
