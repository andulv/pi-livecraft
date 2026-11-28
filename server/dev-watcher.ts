import { spawn, type ChildProcess } from 'node:child_process'
import { readdirSync, statSync, watch, type FSWatcher } from 'node:fs'
import { dirname, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

/**
 * Development restarts for the backend, in place of `node --watch`. On Linux, watch mode watches
 * each loaded file by its inode, so once git replaces a file (checkout, apply, cherry-pick, pull,
 * stash) the edits that follow go unnoticed until watch mode itself is restarted; its
 * `--watch-path` behaves the same. This watches every directory instead. A directory keeps its
 * inode when a file inside it is replaced, and reports edits to any file it contains.
 */
const settleMs = 200
/** How long the child gets to exit after SIGTERM before it is killed. */
const exitGraceMs = 5_000

export interface DevWatcherOptions {
  /** Directories watched with everything below them. */
  roots: readonly string[]
  /** Decides from a slash-separated path, relative to its root, whether a change restarts. */
  restarts: (path: string) => boolean
  /** Starts the child; called again after every restart. */
  run: () => ChildProcess
  log?: (message: string) => void
}

export class DevWatcher {
  readonly #options: DevWatcherOptions
  readonly #watchers = new Map<string, FSWatcher>()
  #child: ChildProcess | undefined
  #restartTimer: ReturnType<typeof setTimeout> | undefined
  #relaunchOnExit = false
  #stopped = false

  constructor(options: DevWatcherOptions) {
    this.#options = options
  }

  get pid(): number | undefined {
    return this.#child?.pid
  }

  start(): void {
    for (const root of this.#options.roots) this.#watchTree(root, root)
    this.#launch()
  }

  /** Stops watching, terminates the child, and resolves once it has exited. */
  async stop(): Promise<void> {
    this.#stopped = true
    if (this.#restartTimer !== undefined) clearTimeout(this.#restartTimer)
    for (const watcher of this.#watchers.values()) watcher.close()
    this.#watchers.clear()
    const child = this.#child
    if (!child || !isRunning(child)) return
    await new Promise<void>((done) => {
      child.once('exit', () => done())
      this.#terminate(child)
    })
  }

  /** Watches one directory and every directory below it, skipping dependencies and dot folders. */
  #watchTree(root: string, directory: string): void {
    if (this.#stopped || this.#watchers.has(directory)) return
    let watcher: FSWatcher
    try {
      watcher = watch(directory, (_event, name) => this.#changed(root, directory, name))
    } catch {
      return // removed between listing and watching
    }
    watcher.on('error', () => {
      watcher.close()
      this.#watchers.delete(directory)
    })
    this.#watchers.set(directory, watcher)
    let names: string[]
    try {
      names = readdirSync(directory, { withFileTypes: true })
        .filter((entry) => entry.isDirectory())
        .map((entry) => entry.name)
    } catch {
      return
    }
    for (const name of names) {
      if (name !== 'node_modules' && !name.startsWith('.'))
        this.#watchTree(root, join(directory, name))
    }
  }

  #changed(root: string, directory: string, name: string | null): void {
    // Without a name there is no way to tell what changed, so restart.
    if (name === null) {
      this.#scheduleRestart()
      return
    }
    const path = join(directory, name)
    try {
      if (statSync(path).isDirectory()) {
        this.#watchTree(root, path)
        return
      }
    } catch {
      // Removed: the event is still a change to the tree.
    }
    if (this.#options.restarts(relative(root, path).split(sep).join('/'))) this.#scheduleRestart()
  }

  #scheduleRestart(): void {
    if (this.#stopped || this.#restartTimer !== undefined) return
    this.#restartTimer = setTimeout(() => {
      this.#restartTimer = undefined
      this.#restart()
    }, settleMs)
  }

  #restart(): void {
    const child = this.#child
    if (!child || !isRunning(child)) {
      this.#launch()
      return
    }
    if (this.#relaunchOnExit) return
    this.#relaunchOnExit = true
    this.#terminate(child)
  }

  #terminate(child: ChildProcess): void {
    child.kill('SIGTERM')
    const killer = setTimeout(() => {
      if (isRunning(child)) child.kill('SIGKILL')
    }, exitGraceMs)
    child.once('exit', () => clearTimeout(killer))
  }

  #launch(): void {
    if (this.#stopped) return
    const child = this.#options.run()
    this.#child = child
    child.once('exit', (code, signal) => {
      if (this.#child !== child) return
      this.#child = undefined
      if (this.#relaunchOnExit) {
        this.#relaunchOnExit = false
        this.#launch()
        return
      }
      // As under watch mode, a child that exits on its own waits for the next change.
      if (!this.#stopped && (code !== 0 || signal !== null)) {
        this.#log(`exited (${signal ?? code}); waiting for a change`)
      }
    })
  }

  #log(message: string): void {
    this.#options.log?.(message)
  }
}

function isRunning(child: ChildProcess): boolean {
  return child.exitCode === null && child.signalCode === null
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
  const watcher = new DevWatcher({
    roots: ['server', 'shared'].map((directory) => resolve(root, directory)),
    restarts: (path) => /\.(ts|json)$/.test(path),
    run: () => spawn(process.execPath, ['server/backend.ts'], { cwd: root, stdio: 'inherit' }),
    log: (message) => console.error(`[dev-watcher] ${message}`),
  })
  watcher.start()
  for (const signal of ['SIGINT', 'SIGTERM'] as const) {
    process.on(signal, () => {
      void watcher.stop().then(() => process.exit(0))
    })
  }
}
