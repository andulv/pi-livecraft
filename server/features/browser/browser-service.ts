import { execFile } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { mkdir, realpath } from 'node:fs/promises'
import { isAbsolute, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { isObject } from '../../../shared/is-object.ts'
import type {
  BrowserCreatedPage,
  BrowserSessionInfo,
  BrowserTabInfo,
  BrowserWorkspaceSessions,
} from '../../../shared/types.ts'
import { measureOperation } from '../diagnostics/operations.ts'
import { BrowserSession } from './browser-session.ts'
import { BrowserMetrics } from './metrics.ts'
import {
  connectPlaywrightBrowser,
  type BrowserDescriptor,
  type PlaywrightBrowser,
  type PlaywrightPage,
} from './playwright-browser.ts'

const execFileAsync = promisify(execFile)
const discoveryTtlMs = 5_000
const connectRetryMs = 10_000
/** Bounded wait for a just-started CLI session or tab to become observable. */
const createdAttempts = 4
const createdRetryDelayMs = 250

/**
 * Same automation-marker configuration the agent identity extension defaults to, so a
 * human-opened browser is not rejected by sign-in flows that detect automation. A user's
 * own `PLAYWRIGHT_MCP_CONFIG` or a workspace `.playwright/cli.config.json` still wins.
 */
const defaultPlaywrightConfig = fileURLToPath(
  new URL('../../../pi-extensions/playwright-cli.config.json', import.meta.url),
)

/** The `open`/`tab-new`/`close` command inside a `-s=<name> …` argument list. */
function cliCommandLabel(args: string[]): string {
  return args[args[0] === '-s' || args[0] === '--session' ? 2 : 0] ?? 'command'
}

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

/**
 * Runs one `playwright-cli` lifecycle command for a workspace without a shell. The
 * command is scoped by name, never by cwd alone, and runs in the workspace that owns it.
 */
async function runCli(workspacePath: string, args: string[]): Promise<void> {
  try {
    await execFileAsync('playwright-cli', args, {
      cwd: workspacePath,
      env: {
        ...process.env,
        NO_UPDATE_NOTIFIER: '1',
        PLAYWRIGHT_MCP_CONFIG: process.env.PLAYWRIGHT_MCP_CONFIG ?? defaultPlaywrightConfig,
      },
      timeout: 30_000,
      maxBuffer: 1024 * 1024,
      windowsHide: true,
    })
  } catch {
    // CLI stderr repeats launch options; report the attempted action instead.
    throw new Error(`playwright-cli ${cliCommandLabel(args)} did not complete.`)
  }
}

/** Playwright scopes CLI names and discovery by this marker, not simply by cwd. */
async function markWorkspace(workspacePath: string): Promise<void> {
  await mkdir(join(workspacePath, '.playwright'), { recursive: true })
}

/**
 * Bounds a page RPC so one unresponsive tab cannot stall the whole inventory. A busy or
 * dialog-blocked renderer never answers `title()`; after `ms` the fallback stands in and a
 * late settlement is ignored. The race attaches a handler to `promise`, so a late rejection
 * is never unhandled.
 */
function withTimeout<T>(promise: Promise<T>, ms: number, fallback: T): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const race = Promise.race([
    promise,
    new Promise<T>((resolve) => {
      timer = setTimeout(() => resolve(fallback), ms)
    }),
  ])
  return race.finally(() => clearTimeout(timer))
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
  runCli?: (workspacePath: string, args: string[]) => Promise<void>
  markWorkspace?: (workspacePath: string) => Promise<void>
  delay?: (ms: number) => Promise<void>
  titleTimeoutMs?: number
}

/** Discovers browsers and starts or stops them through `playwright-cli`. */
export class BrowserService {
  readonly metrics = new BrowserMetrics()
  readonly #readListing: () => Promise<unknown>
  readonly #connect: (descriptor: BrowserDescriptor) => Promise<PlaywrightBrowser>
  readonly #canonicalize: (path: string) => Promise<string>
  readonly #now: () => number
  readonly #runCli: (workspacePath: string, args: string[]) => Promise<void>
  readonly #markWorkspace: (workspacePath: string) => Promise<void>
  readonly #delay: (ms: number) => Promise<void>
  readonly #titleTimeoutMs: number
  readonly #connections = new Map<string, {
    workspacePath: string
    promise: Promise<ConnectedBrowser>
  }>()
  readonly #failedConnections = new Map<string, { cause: unknown; retryAt: number }>()
  /** One create per workspace and name: a second `open` would replace the browser. */
  readonly #creating = new Map<string, Promise<BrowserCreatedPage>>()
  #sample: { promise: Promise<BrowserDescriptor[]>; expiresAt: number } | undefined

  constructor(options: BrowserServiceOptions = {}) {
    this.#readListing = options.readListing ?? readListing
    this.#connect = options.connect ?? connectPlaywrightBrowser
    this.#canonicalize = options.canonicalize ?? realpath
    this.#now = options.now ?? Date.now
    this.#runCli = options.runCli ?? runCli
    this.#markWorkspace = options.markWorkspace ?? markWorkspace
    this.#delay = options.delay ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)))
    this.#titleTimeoutMs = options.titleTimeoutMs ?? 2_000
  }

  /**
   * Opens a browser named after one Pi session, so that session's next plain
   * `playwright-cli` command addresses it. `playwright-cli open` replaces an open session
   * and its temporary state, so an existing name is refused instead of replaced.
   */
  async createSession(workspacePath: string, sessionName: string): Promise<BrowserCreatedPage> {
    if (!parseBrowserId(sessionName)) throw new Error('A valid browser session name is required')
    const key = `${workspacePath}\0${sessionName}`
    const pending = this.#creating.get(key)
    if (pending) return pending
    const created = this.#createSession(workspacePath, sessionName)
    this.#creating.set(key, created)
    try {
      return await created
    } finally {
      this.#creating.delete(key)
    }
  }

  async #createSession(workspacePath: string, sessionName: string): Promise<BrowserCreatedPage> {
    // Force fresh discovery: replacing a browser that opened moments ago would lose its tabs.
    this.#invalidate()
    if (
      (await this.#descriptors()).some((entry) =>
        entry.name === sessionName && entry.workspacePath === workspacePath
      )
    ) {
      // The CLI would stop and restart that browser, so name the safe action instead.
      throw new Error(
        'This session already has an open browser. Open a tab instead; opening again'
          + ' would replace it and lose its tabs.',
      )
    }
    await this.#markWorkspace(workspacePath)
    await measureOperation(
      'browser-sessions',
      'create',
      () => this.#runCli(workspacePath, ['-s', sessionName, 'open', '--browser=chrome']),
    )
    for (let attempt = 0; attempt < createdAttempts; attempt += 1) {
      this.#invalidate()
      const created = (await this.#descriptors()).find((entry) =>
        entry.name === sessionName && entry.workspacePath === workspacePath
      )
      if (created) {
        // Selection needs a page ID, not the titles of every tab.
        const connection = await this.#connection(workspacePath, created.id).catch(() => undefined)
        if (connection) this.#syncPages(connection)
        return { browserId: created.id, pageId: connection?.pages.keys().next().value }
      }
      if (attempt + 1 < createdAttempts) await this.#delay(createdRetryDelayMs)
    }
    // The browser started but discovery has not reported it yet; the inventory will.
    return {}
  }

  /** Adds a tab through the CLI, so the CLI's own tab state stays authoritative. */
  async createTab(
    workspacePath: string,
    browserId: string,
    url?: string,
  ): Promise<BrowserCreatedPage> {
    const descriptor = await this.#descriptor(workspacePath, browserId)
    const connection = await this.#connection(workspacePath, browserId)
    this.#syncPages(connection)
    const known = new Set(connection.pages.keys())
    await measureOperation(
      'browser-sessions',
      'tab-create',
      () => this.#runCli(workspacePath, ['-s', descriptor.name, 'tab-new', ...(url ? [url] : [])]),
    )
    // Usually the observer has already seen the tab by the time the CLI exits.
    for (let attempt = 0; attempt <= createdAttempts; attempt += 1) {
      if (attempt > 0) await this.#delay(createdRetryDelayMs)
      this.#syncPages(connection)
      for (const id of connection.pages.keys()) {
        if (!known.has(id)) return { browserId, pageId: id }
      }
    }
    return { browserId }
  }

  /** Closes one observed page; the CLI browser and its other tabs keep running. */
  async closeTab(workspacePath: string, browserId: string, pageId: string): Promise<void> {
    const connection = await this.#connection(workspacePath, browserId)
    const entry = connection.pages.get(pageId)
    if (!entry) throw new Error('This tab has closed. Select another tab.')
    // The page close event notifies viewers. Publishing stopped before close() lets
    // their immediate inventory read rediscover the dying tab and wait a retry cycle.
    await measureOperation('browser-sessions', 'tab-close', () => entry.page.close())
    this.#syncPages(connection)
  }

  /** Stops a CLI browser session through the CLI; its tabs and temporary state are lost. */
  async closeSession(workspacePath: string, browserId: string): Promise<void> {
    const descriptor = await this.#descriptor(workspacePath, browserId)
    const sample = this.#sample
    await measureOperation(
      'browser-sessions',
      'close',
      () => this.#runCli(workspacePath, ['-s', descriptor.name, 'close']),
    )
    const pending = this.#connections.get(browserId)?.promise
    this.#failedConnections.delete(browserId)
    this.#connections.delete(browserId)
    if (pending) {
      const connection = await pending.catch(() => undefined)
      if (connection) await this.#disconnect(connection).catch(() => {})
    }
    // A successful close tells us exactly what changed. Preserve the original
    // expiry for all other browsers. A racing discovery might predate the close,
    // so invalidate it instead of treating it as an authoritative result.
    if (sample && sample === this.#sample && sample.expiresAt !== Infinity) {
      sample.promise = sample.promise.then(entries =>
        entries.filter(entry => entry.id !== browserId || entry.workspacePath !== workspacePath)
      )
    } else {
      this.#invalidate()
    }
  }

  async list(workspacePath: string): Promise<BrowserSessionInfo[]> {
    return (await this.#descriptors())
      .filter((entry) => entry.workspacePath === workspacePath)
      .map(({ id, name }) => ({ id, name }))
      .sort((a, b) => a.name.localeCompare(b.name))
  }

  /** Global metadata only. Reuse discovery without connecting to any listed browser. */
  async listWorkspaces(): Promise<BrowserWorkspaceSessions[]> {
    const groups = new Map<string, BrowserSessionInfo[]>()
    for (const { workspacePath, id, name } of await this.#descriptors()) {
      const sessions = groups.get(workspacePath) ?? []
      sessions.push({ id, name })
      groups.set(workspacePath, sessions)
    }
    return [...groups]
      .map(([workspacePath, sessions]) => ({
        workspacePath,
        sessions: sessions.sort((a, b) => a.name.localeCompare(b.name)),
      }))
      .sort((a, b) => a.workspacePath.localeCompare(b.workspacePath))
  }

  async tabs(workspacePath: string, browserId: string): Promise<BrowserTabInfo[]> {
    const connection = await this.#connection(workspacePath, browserId)
    // Playwright tracks membership locally. A socket close can prompt a read inside
    // the title cache window; never reconcile selection against a removed page.
    this.#syncPages(connection)
    if (connection.tabsSample && this.#now() < connection.tabsSample.expiresAt) {
      return connection.tabsSample.promise
    }
    const sample = {
      expiresAt: Infinity,
      promise: measureOperation('browser-sessions', 'tabs', () =>
        Promise.all(
          [...connection.pages].map(async ([id, { page }]) => ({
            id,
            // Bound the title RPC: a busy or dialog-blocked renderer never answers, and an
            // unbounded wait would leave this sample (and every read that reuses it) pending
            // forever, so the inventory would show "Loading tabs…" indefinitely.
            title: await withTimeout(page.title(), this.#titleTimeoutMs, '').catch(() => ''),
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
    entry.session ??= new BrowserSession(entry.page, this.metrics)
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
        connection.tabsSample = undefined
      } else {
        pages.delete(entry.page)
      }
    }
    for (const page of pages) {
      if (page.isClosed()) continue
      connection.pages.set(randomUUID(), { page })
      connection.tabsSample = undefined
    }
  }

  async #connection(workspacePath: string, browserId: string): Promise<ConnectedBrowser> {
    // A live observer is already bound to a canonical workspace. The discovery
    // TTL governs the inventory, not operations on that Playwright connection.
    const existing = this.#connections.get(browserId)
    if (existing?.workspacePath === workspacePath) return existing.promise
    const descriptor = await this.#descriptor(workspacePath, browserId)
    const failure = this.#failedConnections.get(browserId)
    if (failure && this.#now() < failure.retryAt) throw failure.cause
    this.#failedConnections.delete(browserId)
    const concurrent = this.#connections.get(browserId)
    if (concurrent && concurrent.workspacePath !== workspacePath) {
      throw new Error('This browser is no longer available in this workspace')
    }
    let pending = concurrent?.promise
    if (!pending) {
      pending = measureOperation('browser-sessions', 'connect', async () => {
        const browser = await this.#connect(descriptor)
        if (!browser.isConnected()) throw new Error('Browser disconnected while attaching')
        const connection: ConnectedBrowser = { browser, pages: new Map() }
        browser.on('disconnected', () => {
          if (this.#connections.get(browserId)?.promise === pending)
            this.#connections.delete(browserId)
          for (const { session } of connection.pages.values()) {
            session?.dispose()
            if (session) this.#sessions.delete(session)
          }
        })
        return connection
      })
      this.#connections.set(browserId, {
        workspacePath: descriptor.workspacePath,
        promise: pending,
      })
      void pending.catch((cause: unknown) => {
        if (this.#connections.get(browserId)?.promise !== pending) return
        this.#connections.delete(browserId)
        this.#failedConnections.set(browserId, { cause, retryAt: this.#now() + connectRetryMs })
      })
    }
    return pending
  }

  /** Always revalidates scope; a guessed ID must never reach another workspace. */
  async #descriptor(workspacePath: string, browserId: string): Promise<BrowserDescriptor> {
    const descriptor = (await this.#descriptors()).find((entry) =>
      entry.id === browserId && entry.workspacePath === workspacePath
    )
    if (!descriptor) throw new Error('This browser is no longer available in this workspace')
    return descriptor
  }

  /** Drops the cached discovery sample so the next read sees the current CLI sessions. */
  #invalidate(): void {
    this.#sample = undefined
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
        // A create/close can invalidate a listing while the CLI is still running.
        if (this.#sample !== sample) return resolved
        const ids = new Map(resolved.map((entry) => [entry.id, entry.workspacePath]))
        for (const id of this.#failedConnections.keys()) {
          if (!ids.has(id)) this.#failedConnections.delete(id)
        }
        for (const [id, connection] of this.#connections) {
          if (ids.get(id) !== connection.workspacePath) {
            this.#connections.delete(id)
            void connection.promise.then((value) => this.#disconnect(value)).catch(() => {})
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
    this.#failedConnections.clear()
    this.#sample = undefined
    this.#creating.clear()
    await Promise.allSettled(pending.map(async ({ promise }) => this.#disconnect(await promise)))
    this.#sessions.clear()
  }
}
