import { spawn as spawnPtyProcess } from '@lydell/node-pty'
import type {
  TerminalAgentActivity,
  TerminalInstanceInfo,
  TerminalSessionState,
  TerminalSessionStatus,
} from '../../../shared/types.ts'
import { isObject } from '../../../shared/is-object.ts'
import { TerminalMetrics } from './metrics.ts'
import { TerminalMirror } from './mirror.ts'

/** Replay buffer target; the oldest whole chunks drop first. */
const replayBufferTargetBytes = 256 * 1024
/** Merge window that coalesces PTY bursts into fewer socket messages. */
const flushWindowMs = 8
/** Pending-output levels at which the PTY pauses and resumes producing bytes. */
const highWatermarkBytes = 512 * 1024
const lowWatermarkBytes = 128 * 1024
const defaultCols = 80
const defaultRows = 24
/** Longest forwarded input payload, matching the browser pane's paste cap. */
const maxInputLength = 10_000
/** Upper bounds that keep a resize request from wedging the PTY. */
const maxCols = 1000
const maxRows = 1000
/** Concurrent sessions allowed per workspace, one per terminal tab. */
const maxSessionsPerWorkspace = 8
const maxNameLength = 40

const terminalIdPattern = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/

/** Validates the opaque terminal ID used in scoped API routes. */
export function parseTerminalId(value: unknown): string | null {
  return typeof value === 'string' && terminalIdPattern.test(value) ? value : null
}

/** Validates an untrusted terminal name: trimmed, 1–40 characters, no control characters. */
export function parseTerminalName(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const name = value.trim()
  // oxlint-disable-next-line no-control-regex
  return name.length > 0 && name.length <= maxNameLength && !/[\u0000-\u001f\u007f]/.test(name)
    ? name
    : null
}

/** Validates an untrusted input payload into a bounded string. */
export function parseTerminalInput(value: unknown): string | null {
  if (!isObject(value) || typeof value.data !== 'string') return null
  return value.data.length > 0 && value.data.length <= maxInputLength ? value.data : null
}

/** Validates an untrusted resize payload into bounded positive integers. */
export function parseTerminalResize(value: unknown): { cols: number; rows: number } | null {
  if (!isObject(value)) return null
  const cols = value.cols
  const rows = value.rows
  if (
    typeof cols !== 'number' || typeof rows !== 'number'
    || !Number.isInteger(cols) || !Number.isInteger(rows)
    || cols < 1 || cols > maxCols || rows < 1 || rows > maxRows
  ) return null
  return { cols, rows }
}

/** One whole output chunk at a known stream offset. */
export interface TerminalChunk {
  /** Stream offset of the chunk's first byte. */
  start: number
  bytes: Buffer
}

/** Size-capped ring of whole output chunks; a replay never begins mid-chunk. */
export class TerminalChunkBuffer {
  readonly #targetBytes: number
  #chunks: TerminalChunk[] = []
  #totalBytes = 0
  #endOffset = 0

  constructor(targetBytes: number = replayBufferTargetBytes) {
    this.#targetBytes = targetBytes
  }

  /** Appends one chunk and drops the oldest whole chunks while over target. */
  push(bytes: Buffer): TerminalChunk {
    const chunk: TerminalChunk = { start: this.#endOffset, bytes }
    this.#endOffset += bytes.length
    this.#totalBytes += bytes.length
    this.#chunks.push(chunk)
    // A single oversized chunk stays whole; the cap is enforced across chunks.
    while (this.#chunks.length > 1 && this.#totalBytes > this.#targetBytes) {
      const dropped = this.#chunks.shift()
      if (!dropped) break
      this.#totalBytes -= dropped.bytes.length
    }
    return chunk
  }

  /** Chunks a reconnecting subscriber should receive after the exclusive offset. */
  resumeAfter(lastEventId?: number): TerminalChunk[] {
    if (lastEventId === undefined) return [...this.#chunks]
    return this.#chunks.filter((chunk) => chunk.start + chunk.bytes.length > lastEventId)
  }

  /** Stream offset of the oldest buffered chunk; the end offset when empty. */
  get startOffset(): number {
    return this.#chunks[0]?.start ?? this.#endOffset
  }

  /** Cumulative stream offset after the newest buffered chunk. */
  get endOffset(): number {
    return this.#endOffset
  }

  /** Total buffered bytes across all chunks. */
  get totalBytes(): number {
    return this.#totalBytes
  }
}

/** Result of a flow-control evaluation: apply a PTY pause, a resume, or nothing. */
export type FlowTransition = 'pause' | 'resume' | null

/**
 * Hysteresis gate deciding whether the PTY should pause producing output.
 * Pauses past the high watermark or while a subscriber is congested; resumes
 * only below the low watermark with every socket drained again.
 */
export class WatermarkGate {
  readonly #high: number
  readonly #low: number
  #paused = false
  #pendingBytes = 0
  #blockedSubscribers = 0

  constructor(high: number = highWatermarkBytes, low: number = lowWatermarkBytes) {
    this.#high = high
    this.#low = low
  }

  /** Records PTY output waiting to be flushed; pauses past the high mark. */
  noteProduced(bytes: number): FlowTransition {
    this.#pendingBytes += bytes
    if (!this.#paused && this.#pendingBytes > this.#high) {
      this.#paused = true
      return 'pause'
    }
    return null
  }

  /** Records a flush; resumes below the low mark once nothing is congested. */
  noteFlushed(bytes: number): FlowTransition {
    this.#pendingBytes = Math.max(0, this.#pendingBytes - bytes)
    return this.#resumeWhenIdle()
  }

  /** Records a congested subscriber; pauses until its socket drains. */
  noteBlocked(): FlowTransition {
    this.#blockedSubscribers++
    if (!this.#paused) {
      this.#paused = true
      return 'pause'
    }
    return null
  }

  /** Records a drained socket; resumes only below the low mark. */
  noteUnblocked(): FlowTransition {
    this.#blockedSubscribers = Math.max(0, this.#blockedSubscribers - 1)
    return this.#resumeWhenIdle()
  }

  /** Whether the gate currently asks the PTY to stay paused. */
  get paused(): boolean {
    return this.#paused
  }

  #resumeWhenIdle(): FlowTransition {
    if (this.#paused && this.#blockedSubscribers === 0 && this.#pendingBytes < this.#low) {
      this.#paused = false
      return 'resume'
    }
    return null
  }
}

/** Live delivery encodes once per chunk. Replay is measured separately at the socket. */
export function wireOutputChunk(chunk: TerminalChunk, liveMetrics?: TerminalMetrics): {
  name: 'output'
  json: string
  id: number
} {
  if (liveMetrics) liveMetrics.window.liveEncodes++
  return {
    name: 'output',
    json: JSON.stringify({ data: chunk.bytes.toString('base64') }),
    id: chunk.start + chunk.bytes.length,
  }
}

/** Serializes a status payload for socket delivery. Pure. */
export function wireTerminalStatus(status: TerminalSessionStatus): {
  name: 'status'
  json: string
} {
  return { name: 'status', json: JSON.stringify(status) }
}

/** Minimal PTY surface the session needs; satisfied by the PTY addon and test doubles. */
export interface TerminalPty {
  readonly process: string
  write(data: string): void
  resize(columns: number, rows: number): void
  pause(): void
  resume(): void
  kill(signal?: string): void
  onData(listener: (data: string) => void): { dispose(): void }
  onExit(listener: (event: { exitCode: number; signal?: number }) => void): {
    dispose(): void
  }
}

/** Spawn request resolved by the owning route: the validated workspace directory. */
export interface PtySpawnOptions {
  cwd: string
  cols: number
  rows: number
  env: Record<string, string>
}

export type PtySpawner = (options: PtySpawnOptions) => TerminalPty

/** Builds the spawn environment: explicit color capabilities plus a UTF-8 locale. */
export function terminalEnvironment(base: NodeJS.ProcessEnv): Record<string, string> {
  const env: Record<string, string> = {}
  for (const [key, value] of Object.entries(base)) {
    if (value !== undefined) env[key] = value
  }
  // Without TERM the shell assumes a dumb terminal; colors and TUI apps break.
  env.TERM = 'xterm-256color'
  env.COLORTERM = 'truecolor'
  // Fill only a missing locale; an existing one stays untouched.
  if (!env.LANG) env.LANG = 'en_US.UTF-8'
  return env
}

/** Picks the platform shell: `$SHELL` (or bash) on Unix, PowerShell on Windows. */
function platformShellCommand(): { file: string; args: string[] } {
  if (process.platform === 'win32') return { file: 'powershell.exe', args: [] }
  const shell = process.env.SHELL?.trim()
  return { file: shell ? shell : 'bash', args: [] }
}

/** Default spawner: the platform shell with the route-validated working directory. */
export function defaultPtySpawner(options: PtySpawnOptions): TerminalPty {
  const shell = platformShellCommand()
  return spawnPtyProcess(shell.file, shell.args, {
    name: 'xterm-256color',
    cwd: options.cwd,
    cols: options.cols,
    rows: options.rows,
    env: options.env,
  })
}

/** Receives serialized terminal events; `id` is present only for output events. */
export type TerminalSubscriber = (
  event: 'output' | 'status',
  json: string,
  id?: number,
) => void

export interface TerminalSubscription {
  unsubscribe(): void
  /** Reports viewer socket backpressure so the PTY can pause. */
  setCongested(blocked: boolean): void
}

/** Owns one embedded shell process, its output ring, and pane fan-out. */
export class TerminalSession {
  readonly #workspacePath: string
  readonly #spawnPty: PtySpawner
  #state: TerminalSessionState = 'off'
  #error: string | undefined
  #shell: string | undefined
  #pty: TerminalPty | null = null
  #ptyDisposables: Array<{ dispose(): void }> = []
  #cols = defaultCols
  #rows = defaultRows
  #buffer = new TerminalChunkBuffer()
  #gate = new WatermarkGate()
  #subscribers = new Map<TerminalSubscriber, { congested: boolean }>()
  #pending: Buffer[] = []
  #flushTimer: ReturnType<typeof setTimeout> | null = null
  #startPromise: Promise<TerminalSessionStatus> | null = null
  #stopping = false
  /** Callbacks notified on every PTY data event or state change; used to wait for quiet output. */
  #activityListeners = new Set<() => void>()
  /** Authoritative emulator of this shell's output; kept after exit, replaced on restart. */
  #mirror: TerminalMirror | null = null
  /**
   * Stream offset up to which the mirror has answered terminal queries for an absent viewer.
   * A viewer resuming from before it must not replay those queries and answer them again.
   */
  #mirrorAnsweredOffset = 0
  /** Flushed bytes the mirror has not parsed yet; still counted as pending by the gate. */
  #mirrorUnparsedBytes = 0

  #name: string
  /** Agents may use this terminal only after the user shares it. */
  #shared = false
  #agentActivity: TerminalAgentActivity | undefined

  readonly metrics?: TerminalMetrics

  constructor(
    options: {
      workspacePath: string
      name?: string
      spawnPty?: PtySpawner
      metrics?: TerminalMetrics
    } = {
      workspacePath: '',
    },
  ) {
    this.metrics = options.metrics
    this.#workspacePath = options.workspacePath
    this.#name = options.name ?? 'Terminal'
    this.#spawnPty = options.spawnPty ?? defaultPtySpawner
  }

  status(): TerminalSessionStatus {
    return {
      state: this.#state,
      cols: this.#cols,
      rows: this.#rows,
      ...(this.#shell === undefined ? {} : { shell: this.#shell }),
      ...(this.#error === undefined ? {} : { error: this.#error }),
      name: this.#name,
      shared: this.#shared,
      ...(this.#agentActivity === undefined ? {} : { agentActivity: this.#agentActivity }),
    }
  }

  get name(): string {
    return this.#name
  }

  get shared(): boolean {
    return this.#shared
  }

  /** Renames the terminal and tells every viewer. */
  setName(name: string): void {
    this.#name = name
    this.#emitStatus()
  }

  /** Shares the terminal with agents or withdraws it, and tells every viewer. */
  setShared(shared: boolean): void {
    this.#shared = shared
    this.#emitStatus()
  }

  /** Records an agent read or input so viewers can show it. */
  noteAgentActivity(action: TerminalAgentActivity['action'], sessionId?: string): void {
    this.#agentActivity = { action, at: Date.now(), ...(sessionId ? { sessionId } : {}) }
    this.#emitStatus()
  }

  /** The foreground program when it is not the shell itself; undefined while idle or not live. */
  foregroundProcess(): string | undefined {
    if (this.#state !== 'live' || !this.#pty) return undefined
    try {
      const current = this.#pty.process
      return current && current !== this.#shell ? current : undefined
    } catch {
      return undefined
    }
  }

  /** Starts (or restarts) the shell; safe to call concurrently and repeatedly. */
  start(): Promise<TerminalSessionStatus> {
    if (this.#state === 'live' || this.#state === 'starting') {
      return Promise.resolve(this.status())
    }
    if (this.#startPromise) return this.#startPromise
    this.#startPromise = this.#start().finally(() => {
      this.#startPromise = null
    })
    return this.#startPromise
  }

  async #start(): Promise<TerminalSessionStatus> {
    this.#teardown()
    // A restarted shell is a new epoch: offsets reset and stale scrollback drops.
    this.#buffer = new TerminalChunkBuffer()
    this.#error = undefined
    this.#stopping = false
    this.#setState('starting')
    try {
      const pty = this.#spawnPty({
        cwd: this.#workspacePath,
        cols: this.#cols,
        rows: this.#rows,
        env: terminalEnvironment(process.env),
      })
      this.#pty = pty
      this.#shell = pty.process
      this.#mirrorAnsweredOffset = 0
      this.#mirror = new TerminalMirror(
        { cols: this.#cols, rows: this.#rows, startOffset: 0 },
        (reply) => this.#answerQuery(reply),
      )
      this.#ptyDisposables = [
        pty.onData((data) => this.#onPtyData(data)),
        pty.onExit((event) => this.#onPtyExit(event.exitCode, event.signal)),
      ]
      this.#setState('live')
      return this.status()
    } catch (error) {
      this.#teardown()
      this.#error = errorMessage(error)
      this.#setState('crashed')
      throw error
    }
  }

  /** Stops the shell; a later start spawns a fresh one. Repeated calls are safe. */
  stop(): void {
    this.#stopping = true
    this.#teardown()
    this.#setState('off')
  }

  /** Forwards typed bytes into the PTY. */
  write(data: string): void {
    this.#pty?.write(data)
  }

  /** Resizes the PTY and reports the new geometry; remembered across restarts. */
  resize(cols: number, rows: number): void {
    this.#cols = cols
    this.#rows = rows
    this.#pty?.resize(cols, rows)
    this.#mirror?.resize(cols, rows)
    this.#emitStatus()
  }

  subscribe(subscriber: TerminalSubscriber): TerminalSubscription {
    const record = { congested: false }
    if (this.metrics && this.#state === 'live' && !this.#subscribers.size)
      this.metrics.window.unwatched--
    this.#subscribers.set(subscriber, record)
    return {
      unsubscribe: () => {
        if (!this.#subscribers.delete(subscriber)) return
        if (this.metrics && this.#state === 'live' && !this.#subscribers.size)
          this.metrics.window.unwatched++
        if (record.congested) this.#applyGate(this.#gate.noteUnblocked())
      },
      setCongested: (blocked) => {
        if (record.congested === blocked) return
        record.congested = blocked
        if (blocked && this.metrics) this.metrics.window.congestions++
        this.#applyGate(blocked ? this.#gate.noteBlocked() : this.#gate.noteUnblocked(), blocked)
      },
    }
  }

  /**
   * Wire-ready events a connecting subscriber should receive before live output: the current
   * status, then output. A fresh viewer gets the mirror's serialized state followed by the
   * chunks it has not parsed yet, so it starts from what the shell has drawn rather than
   * from whatever output still fits the replay buffer. A resuming viewer gets only the chunks
   * after its exclusive offset, unless those were lost or held queries the mirror already
   * answered; then it is reset (RIS) and restored the same way.
   */
  replay(lastEventId?: number): Array<{ name: 'output' | 'status'; json: string; id?: number }> {
    const status = { name: 'status' as const, json: wireTerminalStatus(this.status()).json }
    const mirror = this.#mirror
    const restore = mirror !== null
      && mirror.parsedOffset >= this.#buffer.startOffset
      && (lastEventId === undefined
        || lastEventId < this.#buffer.startOffset
        || lastEventId < this.#mirrorAnsweredOffset)
    if (!restore) {
      if (lastEventId !== undefined && this.metrics) this.metrics.window.resumes++
      return [status, ...this.#rawReplay(lastEventId)]
    }
    if (this.metrics) this.metrics.window.restores++
    const parsedOffset = mirror.parsedOffset
    const state = (lastEventId === undefined ? '' : '\x1bc') + mirror.serialize()
    return [
      status,
      ...(state
        ? [{
          name: 'output' as const,
          json: JSON.stringify({ data: Buffer.from(state, 'utf8').toString('base64') }),
          id: parsedOffset,
        }]
        : []),
      ...this.#rawReplay(parsedOffset),
    ]
  }

  #rawReplay(lastEventId?: number): Array<{ name: 'output'; json: string; id: number }> {
    return this.#buffer.resumeAfter(lastEventId).map((chunk) => wireOutputChunk(chunk))
  }

  /**
   * The mirror with every output byte so far parsed, for agent reads and key encoding;
   * null before the first start or after a stop.
   */
  async settledMirror(): Promise<TerminalMirror | null> {
    if (this.#flushTimer !== null) {
      clearTimeout(this.#flushTimer)
      this.#flushTimer = null
      this.#flush()
    }
    const mirror = this.#mirror
    if (mirror) await mirror.drained()
    return this.#mirror === mirror ? mirror : null
  }

  /**
   * Resolves once the shell has produced no output for `quietMs`, after `maxMs` at the
   * latest, or as soon as the session stops being live.
   */
  waitForQuiet(quietMs: number, maxMs: number): Promise<void> {
    return new Promise((resolve) => {
      let quietTimer: ReturnType<typeof setTimeout> | undefined
      const finish = () => {
        clearTimeout(quietTimer)
        clearTimeout(maxTimer)
        this.#activityListeners.delete(onActivity)
        resolve()
      }
      const onActivity = () => {
        if (this.#state !== 'live') return finish()
        clearTimeout(quietTimer)
        quietTimer = setTimeout(finish, quietMs)
      }
      const maxTimer = setTimeout(finish, maxMs)
      this.#activityListeners.add(onActivity)
      onActivity()
    })
  }

  /** Synchronous last-resort cleanup for backend exit. */
  killSync(): void {
    this.#pty?.kill('SIGKILL')
  }

  #onPtyData(data: string): void {
    if (this.#state !== 'live') return
    const bytes = Buffer.from(data, 'utf8')
    if (bytes.length === 0) return
    for (const listener of this.#activityListeners) listener()
    if (this.metrics) {
      this.metrics.window.ptyBytes += bytes.length
      this.metrics.window.ptyChunks++
    }
    this.#pending.push(bytes)
    if (this.#flushTimer === null) {
      this.#flushTimer = setTimeout(() => {
        this.#flushTimer = null
        this.#flush()
      }, flushWindowMs)
    }
    this.#applyGate(this.#gate.noteProduced(bytes.length))
  }

  #flush(): void {
    if (this.#pending.length === 0) return
    const bytes = Buffer.concat(this.#pending)
    this.#pending = []
    const chunk = this.#buffer.push(bytes)
    if (this.metrics) {
      this.metrics.window.flushes++
      if (!this.#subscribers.size) this.metrics.window.unwatchedBytes += bytes.length
    }
    const wired = wireOutputChunk(chunk, this.metrics)
    for (const subscriber of this.#subscribers.keys()) {
      subscriber(wired.name, wired.json, wired.id)
    }
    // Output stays pending for flow control until the mirror has parsed it, so a flood the
    // mirror cannot keep up with pauses the shell instead of growing its parse queue.
    const mirror = this.#mirror
    if (!mirror) {
      this.#applyGate(this.#gate.noteFlushed(bytes.length))
      return
    }
    this.#mirrorUnparsedBytes += bytes.length
    this.metrics?.mirrorQueued(bytes.length)
    mirror.write(bytes, chunk.start + bytes.length, () => {
      if (this.#mirror !== mirror) return
      this.#mirrorUnparsedBytes -= bytes.length
      if (this.metrics) this.metrics.window.mirrorPendingBytes -= bytes.length
      this.#applyGate(this.#gate.noteFlushed(bytes.length))
    })
  }

  #onPtyExit(exitCode: number, signal: number | undefined): void {
    this.#ptyDisposables = []
    this.#pty = null
    if (this.#stopping) return
    // Linux PTYs report signal 0 on a normal exit; only a real signal is a crash.
    if (signal !== undefined && signal !== 0) {
      this.#error = `The shell was terminated (signal ${signal})`
      this.#setState('crashed')
      return
    }
    this.#error = exitCode === 0 ? undefined : `The shell exited with code ${exitCode}`
    this.#setState('exited')
  }

  /** Answers a terminal query from the mirror only when no viewer's terminal will. */
  #answerQuery(reply: string): void {
    if (this.#subscribers.size > 0 || !this.#pty) return
    this.#pty.write(reply)
    this.#mirrorAnsweredOffset = this.#buffer.endOffset
  }

  #pauseRecorded = false

  #endPause(): void {
    if (this.#pauseRecorded) this.metrics?.resume()
    this.#pauseRecorded = false
  }

  #applyGate(transition: FlowTransition, socket = false): void {
    if (transition === 'pause') {
      if (this.metrics && this.#state === 'live') {
        this.metrics.pause(socket)
        this.#pauseRecorded = true
      }
      this.#pty?.pause()
    }
    if (transition === 'resume') {
      this.#endPause()
      this.#pty?.resume()
    }
  }

  #teardown(): void {
    if (this.#flushTimer !== null) {
      clearTimeout(this.#flushTimer)
      this.#flushTimer = null
    }
    for (const disposable of this.#ptyDisposables) disposable.dispose()
    this.#ptyDisposables = []
    const pty = this.#pty
    this.#pty = null
    if (pty) {
      try {
        pty.kill()
      } catch {
        // The process is already gone.
      }
    }
    this.#pending = []
    this.#mirror?.dispose()
    this.#mirror = null
    // A discarded mirror never reports its queued chunks; release them from flow control.
    if (this.metrics) this.metrics.window.mirrorPendingBytes -= this.#mirrorUnparsedBytes
    this.#gate.noteFlushed(this.#mirrorUnparsedBytes)
    this.#mirrorUnparsedBytes = 0
  }

  #setState(state: TerminalSessionState): void {
    // A congested subscription can outlive the PTY epoch. Count only actual shell pauses.
    if (this.metrics && (this.#state === 'live') !== (state === 'live')) {
      const delta = state === 'live' ? 1 : -1
      this.metrics.window.live += delta
      if (!this.#subscribers.size) this.metrics.window.unwatched += delta
      if (state !== 'live') this.#endPause()
    }
    this.#state = state
    for (const listener of this.#activityListeners) listener()
    this.#emitStatus()
  }

  #emitStatus(): void {
    const wired = wireTerminalStatus(this.status())
    for (const subscriber of this.#subscribers.keys()) subscriber(wired.name, wired.json)
  }
}

/** Owns terminal sessions grouped by canonical workspace path, in creation order. */
export class TerminalService {
  readonly #workspaces = new Map<string, Map<string, TerminalSession>>()
  readonly metrics = new TerminalMetrics()

  /**
   * Returns the stable session object for one workspace and terminal ID, creating it
   * (with the next free default name) on first use, or null at the workspace's session cap.
   */
  session(workspacePath: string, terminalId: string): TerminalSession | null {
    const workspace = this.#workspace(workspacePath)
    const existing = workspace.get(terminalId)
    if (existing) return existing
    if (workspace.size >= maxSessionsPerWorkspace) return null
    const session = new TerminalSession({
      workspacePath,
      name: nextDefaultName(workspace),
      metrics: this.metrics,
    })
    workspace.set(terminalId, session)
    return session
  }

  /** The session for an ID without creating one. */
  existing(workspacePath: string, terminalId: string): TerminalSession | undefined {
    return this.#workspaces.get(workspacePath)?.get(terminalId)
  }

  /** Registers a new terminal under a fresh ID; null at the workspace's session cap. */
  create(workspacePath: string): TerminalInstanceInfo | null {
    const workspace = this.#workspace(workspacePath)
    let id: string
    do {
      id = `t${Math.random().toString(36).slice(2, 10)}`
    } while (workspace.has(id))
    const session = this.session(workspacePath, id)
    return session ? instanceInfo(id, session) : null
  }

  list(workspacePath: string): TerminalInstanceInfo[] {
    return [...(this.#workspaces.get(workspacePath) ?? new Map<string, TerminalSession>())]
      .map(([id, session]) => instanceInfo(id, session))
  }

  /** Ends the shell and forgets the terminal, freeing its name and slot. */
  remove(workspacePath: string, terminalId: string): void {
    const workspace = this.#workspaces.get(workspacePath)
    workspace?.get(terminalId)?.stop()
    workspace?.delete(terminalId)
  }

  /** Synchronous last-resort cleanup for backend exit. */
  killSync(): void {
    for (const workspace of this.#workspaces.values()) {
      for (const session of workspace.values()) session.killSync()
    }
  }

  #workspace(workspacePath: string): Map<string, TerminalSession> {
    let workspace = this.#workspaces.get(workspacePath)
    if (!workspace) {
      workspace = new Map()
      this.#workspaces.set(workspacePath, workspace)
    }
    return workspace
  }
}

function instanceInfo(id: string, session: TerminalSession): TerminalInstanceInfo {
  return { id, name: session.name, state: session.status().state, shared: session.shared }
}

/** `Terminal N` with the lowest N no terminal of the workspace is named. */
function nextDefaultName(workspace: Map<string, TerminalSession>): string {
  const taken = new Set([...workspace.values()].map((session) => session.name))
  let index = 1
  while (taken.has(`Terminal ${index}`)) index++
  return `Terminal ${index}`
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
