/**
 * Single owner of all `pi --mode rpc` processes.
 *
 * Invariant: a guarded restart closes owned Pi processes, while persisted
 * sessions remain reopenable from history. The backend communicates through
 * ManagerClient; never spawn Pi directly or bypass the supervised lifecycle.
 */
import { randomUUID } from 'node:crypto'
import { realpath, stat } from 'node:fs/promises'
import { createServer, type Socket } from 'node:net'
import { JsonLineDecoder, encodeJsonLine } from './jsonl.ts'
import { PiProcess, terminateAllPiProcesses, trackedPiChildren } from './pi-process.ts'
import { sessionScopeFor } from './pi-session-scope.ts'
import { movePiSession } from './pi-session-move.ts'
import {
  generateProjectMap,
  improvementDirectionInstruction,
  loadPromptImprovementSystemPrompt,
} from './prompt-improvement.ts'
import { runIsolatedPrompt } from './run-isolated-prompt.ts'
import { operationLedger, parseOperationOrigin } from './features/diagnostics/operations.ts'
import { compactionContinuesRun } from '../shared/compaction.ts'
import { applyExtensionStatus, isDisplayableStatusKey } from '../shared/extension-status.ts'
import { isObject } from '../shared/is-object.ts'
import { fallbackSessionTitle, placeholderSessionTitle } from '../shared/session-title.ts'
import type {
  JsonObject,
  ManagerEvent,
  ManagerRequest,
  ManagerResponse,
  PiChildRecord,
  PiProcessInventory,
  PiProcessRecord,
  PiProcessRpcTotals,
  SessionSummary,
} from '../shared/types.ts'

const host = '127.0.0.1'
const port = readPort('PI_LIVECRAFT_MANAGER_PORT', 43_120)
const minimumOpenSessionsPerWorkspace = 3
const idleReuseAfterMs = readDuration('PI_LIVECRAFT_IDLE_REUSE_AFTER_MS', 3 * 60_000)
// Idle processes are released after this long, floor or not; the floor only governs reuse. Sessions
// stay persisted, so a reaped session is reopened on demand exactly like a closed one.
const idleShutdownAfterMs = readDuration('PI_LIVECRAFT_IDLE_SHUTDOWN_AFTER_MS', 30 * 60_000)
const clients = new Set<Socket>()
const sessions = new Map<string, ManagedSession>()
const openingSessions = new Map<string, Promise<SessionSummary>>()
const reopeningSessions = new Map<string, Promise<ManagedSession>>()
const restartExitCode = readRestartExitCode()
const supervised = process.env.PI_LIVECRAFT_MANAGER_SUPERVISED === '1'
  && restartExitCode !== undefined
const runtimeIdentity = {
  instanceId: randomUUID(),
  startedAt: new Date().toISOString(),
  runtimeRevision: process.env.PI_LIVECRAFT_MANAGER_RUNTIME_REVISION ?? null,
  supervised,
}
let shuttingDown = false
let restartAccepted = false
let reapingIdleSessions = false
let activeRequests = 0

// The backend owns the app log; manager anomalies reach it as events and are lost only
// while no backend is connected.
operationLedger.setSink((anomaly) =>
  broadcast({ kind: 'event', event: 'operation_anomaly', sessionId: '', data: anomaly })
)

interface ManagedSession {
  summary: SessionSummary
  /** Whether Pi holds a persisted session name; unnamed sessions get a fallback title. */
  named: boolean
  pi: PiProcess
  pendingUi: Map<string, JsonObject>
  inFlightRequests: number
  switching: boolean
  bufferedEvents: JsonObject[]
  /** Pi is between a successful compaction and the next automatic turn/low-level run. */
  continuingAfterCompaction: boolean
  idleSince: number | undefined
  /** Times this Pi process was reassigned to another session instead of starting a new one. */
  switches: number
  /** Pi RPC latency per command, counted for as long as this process serves sessions. */
  rpcTotals: Map<string, RpcTotals>
}

interface RpcTotals {
  count: number
  totalMs: number
  maxMs: number
}

let piProcessesSpawned = 0
let piProcessesReused = 0
let piProcessesClosed = 0

const server = createServer((socket) => {
  clients.add(socket)
  socket.setNoDelay(true)
  const decoder = new JsonLineDecoder((value) => void handleRequest(socket, value))
  socket.on('data', (chunk) => {
    try {
      decoder.push(chunk)
    } catch (error) {
      respond(socket, { kind: 'response', id: '', ok: false, error: errorMessage(error) })
      socket.destroy()
    }
  })
  socket.on('end', () => decoder.end())
  socket.on('close', () => clients.delete(socket))
  socket.on('error', () => clients.delete(socket))
})

server.on('error', (error) => {
  console.error(`Pi manager failed: ${error.message}`)
  void shutdown(1)
})

server.listen(port, host, () => {
  console.log(`Pi manager listening on tcp://${host}:${port}`)
})

// Sweeps the pool for idle processes past the shutdown horizon, whatever the workspace floor, so
// the pool never retains processes only because their workspace was opened. The timer is unref'd
// so it never keeps the manager alive by itself.
setInterval(() => void reapIdleSessions(), idleSweepIntervalMs(idleShutdownAfterMs)).unref()

/** Cadence between pool sweeps: frequent enough to matter, never busier than the horizon. */
function idleSweepIntervalMs(horizonMs: number): number {
  return Math.min(60_000, Math.max(1_000, horizonMs))
}

process.on('SIGINT', () => void shutdown(0))
process.on('SIGTERM', () => void shutdown(0))

/** Closes manager connections and every owned Pi process before exiting. */
async function shutdown(exitCode: number): Promise<void> {
  if (shuttingDown) return
  shuttingDown = true
  const serverClosed = server.listening
    ? new Promise<void>((resolve) => server.close(() => resolve()))
    : Promise.resolve()
  for (const client of clients) client.end()
  await Promise.race([
    Promise.all([serverClosed, terminateAllPiProcesses()]),
    new Promise<void>((resolve) => setTimeout(resolve, 4_000)),
  ])
  for (const client of clients) client.destroy()
  process.exit(exitCode)
}

async function handleRequest(socket: Socket, value: unknown): Promise<void> {
  if (!isManagerRequest(value)) {
    respond(socket, { kind: 'response', id: '', ok: false, error: 'Invalid manager request' })
    return
  }
  if (restartAccepted) {
    respond(socket, {
      kind: 'response',
      id: value.id,
      ok: false,
      error: 'Pi manager restart is already in progress',
    })
    return
  }

  // Attributes Pi processes and RPCs to the backend request (route and frontend cause) that
  // asked for them; requests from backend background work keep the `background` label.
  const origin = parseOperationOrigin(value.origin)
  const operations = operationLedger.openRequest(
    origin?.route ?? 'background',
    origin?.cause ?? 'background',
    origin?.requestId,
  )
  try {
    await operationLedger.runInRequest(operations, () => executeRequest(socket, value))
  } finally {
    operationLedger.closeRequest(operations)
  }
}

async function executeRequest(socket: Socket, value: ManagerRequest): Promise<void> {
  const tracksActivity = value.action === 'create' || value.action === 'open'
    || value.action === 'close' || value.action === 'reload' || value.action === 'rename'
    || value.action === 'move'
    || value.action === 'command'
    || value.action === 'improve_prompt' || value.action === 'run_prompt'
  if (tracksActivity) activeRequests += 1
  try {
    let data: unknown
    if (value.action === 'status') data = runtimeIdentity
    else if (value.action === 'diagnostics') data = operationLedger.snapshotState()
    else if (value.action === 'restart') {
      if (!supervised || restartExitCode === undefined)
        throw new Error('Pi manager is not supervised')
      if (activeRequests > 0) throw new Error('Active Pi work must settle before restarting')
      const reconciliation = await refreshSessionActivity()
      const activityStartedDuringCheck = activeRequests > 0
        || [...sessions.values()].some(({ summary }) =>
          summary.status === 'starting' || summary.status === 'running'
        )
      if (reconciliation.anyActive || activityStartedDuringCheck)
        throw new Error('Active Pi work must settle before restarting')
      // A session whose state could not be read counts as active, never as idle: restarting
      // must stay fail-closed even though the list no longer fails on the same condition.
      if (reconciliation.anyUnknown)
        throw new Error('Session state is unknown; retry once the Pi processes respond')
      restartAccepted = true
      respond(socket, { kind: 'response', id: value.id, ok: true, data: { accepted: true } })
      setImmediate(() => void shutdown(restartExitCode))
      return
    } else if (value.action === 'list') {
      await refreshSessionActivity()
      data = listSessions()
    } else if (value.action === 'pi_processes') data = piProcessInventory()
    else if (value.action === 'create') data = await createSession(value)
    else if (value.action === 'open') data = await openSession(value)
    else if (value.action === 'close') data = await closeSession(value)
    else if (value.action === 'reload') data = await reloadSession(value)
    else if (value.action === 'rename') data = await renameSession(value)
    else if (value.action === 'move') data = await moveSession(value)
    else if (value.action === 'improve_prompt') data = await improvePrompt(value)
    else if (value.action === 'run_prompt') data = await runPrompt(value)
    else data = await sendCommand(value)
    respond(socket, { kind: 'response', id: value.id, ok: true, data })
  } catch (error) {
    respond(socket, { kind: 'response', id: value.id, ok: false, error: errorMessage(error) })
  } finally {
    if (tracksActivity) activeRequests -= 1
  }
}

function listSessions(): SessionSummary[] {
  return [...sessions.values()].map(({ summary, pendingUi }) => ({
    ...summary,
    pendingUi: [...pendingUi.values()],
  }))
}

/** Outcome of reconciling every live session against Pi's live state. */
interface SessionActivityReconciliation {
  /** At least one session reported streaming, compacting, queued messages, or pending UI. */
  readonly anyActive: boolean
  /** At least one session could not be reconciled, so its state is unknown rather than idle. */
  readonly anyUnknown: boolean
}

/**
 * Reconciles cached session activity with Pi's live state before reporting or acting on it.
 * Pi answers RPCs serially per process, so one busy or wedged session must not fail the
 * others: a session whose `get_state` times out or returns an unusable state is isolated
 * here and simply keeps its last known summary status. Callers decide what unknown means —
 * the list reports it as-is, the restart gate treats it as active work.
 */
async function refreshSessionActivity(): Promise<SessionActivityReconciliation> {
  const managedSessions = [...sessions.values()].filter(({ summary, switching }) =>
    summary.status !== 'exited' && !switching
  )
  const results = await Promise.allSettled(managedSessions.map(async (session) => {
    const running = session.continuingAfterCompaction
      || piHasActiveWork(await requestPi(session, { type: 'get_state' }, 5_000))
    if (running) markSessionRunning(session)
    else markSessionIdle(session)
    return running || session.pendingUi.size > 0
  }))
  let anyActive = false
  let anyUnknown = false
  for (const result of results) {
    if (result.status === 'fulfilled') {
      if (result.value) anyActive = true
    } else anyUnknown = true
  }
  return { anyActive, anyUnknown }
}

function piHasActiveWork(state: JsonObject): boolean {
  if (
    !isObject(state.data)
    || typeof state.data.isStreaming !== 'boolean'
    || typeof state.data.isCompacting !== 'boolean'
    || typeof state.data.pendingMessageCount !== 'number'
    || !Number.isInteger(state.data.pendingMessageCount)
    || state.data.pendingMessageCount < 0
  ) throw new Error('Pi returned an invalid session state')
  return state.data.isStreaming || state.data.isCompacting
    || state.data.pendingMessageCount > 0
}

function markSessionRunning(session: ManagedSession): void {
  session.summary.status = 'running'
  session.idleSince = undefined
}

function markSessionIdle(session: ManagedSession, resetIdleSince = false): void {
  session.summary.status = 'idle'
  if (resetIdleSince || session.idleSince === undefined) session.idleSince = Date.now()
}

function hasBeenIdleFor(session: ManagedSession, idleMs: number): boolean {
  return session.idleSince !== undefined && Date.now() - session.idleSince > idleMs
}

/** Whether this session's Pi process may be released: idle, unattended, and past the horizon. */
function canReleaseIdleSession(session: ManagedSession, horizonMs: number): boolean {
  return session.summary.status === 'idle'
    && session.pendingUi.size === 0
    && session.inFlightRequests === 0
    && !session.switching
    && hasBeenIdleFor(session, horizonMs)
}

async function createSession(request: ManagerRequest): Promise<SessionSummary> {
  if (typeof request.cwd !== 'string') throw new Error('Session cwd is required')
  const cwd = await realpath(request.cwd)
  if (!(await stat(cwd)).isDirectory()) throw new Error('Session cwd must be a directory')

  const summary: SessionSummary = {
    id: randomUUID(),
    cwd,
    name: placeholderSessionTitle,
    status: 'starting',
    pendingUi: [],
  }

  await startSession(summary)
  broadcast({ kind: 'event', event: 'session_created', sessionId: summary.id, data: summary })
  return { ...summary, pendingUi: [] }
}

async function openSession(request: ManagerRequest): Promise<SessionSummary> {
  const cwd = request.cwd
  const name = request.name
  const sessionPath = request.sessionPath
  if (typeof cwd !== 'string' || typeof name !== 'string' || typeof sessionPath !== 'string') {
    throw new Error('Session cwd, name and path are required')
  }

  const opening = openingSessions.get(sessionPath)
  if (opening) {
    const summary = await opening
    return { ...summary, pendingUi: [] }
  }

  const existing = [...sessions.values()].find(({ summary }) => summary.sessionPath === sessionPath)
  if (existing?.switching) throw new Error('Pi session is switching')
  if (existing && existing.summary.status !== 'exited')
    return {
      ...existing.summary,
      pendingUi: [...existing.pendingUi.values()],
    }
  if (existing?.summary.status === 'exited') {
    // Reopening an idle-closed session of this workspace resumes it under the same id, so the
    // browser's selection stays valid; a record moved elsewhere starts over as before.
    if (existing.summary.cwd === cwd) {
      const resumed = await resumeExitedSession(existing)
      return { ...resumed.summary, pendingUi: [...resumed.pendingUi.values()] }
    }
    sessions.delete(existing.summary.id)
  }

  const operation = (async (): Promise<SessionSummary> => {
    const summary: SessionSummary = {
      id: randomUUID(),
      cwd,
      name,
      sessionPath,
      status: 'starting',
      pendingUi: [],
    }
    await startSession(summary)
    broadcast({ kind: 'event', event: 'session_created', sessionId: summary.id, data: summary })
    return summary
  })()
  openingSessions.set(sessionPath, operation)
  try {
    const summary = await operation
    return { ...summary, pendingUi: [] }
  } finally {
    if (openingSessions.get(sessionPath) === operation)
      openingSessions.delete(sessionPath)
  }
}

/** Stops a managed Pi process while leaving its persisted session available for reopening. */
async function closeSession(request: ManagerRequest): Promise<{ closed: true }> {
  if (typeof request.sessionId !== 'string') throw new Error('Session id is required')
  const session = sessions.get(request.sessionId)
  if (!session) throw new Error('Unknown session')
  if (session.summary.status === 'exited') return { closed: true }

  await stopSession(session, 'closed')
  return { closed: true }
}

/**
 * Replaces an exited session's process with a new one that resumes its persisted history under
 * the same session id, so the browser stays on the same conversation. Concurrent callers share one
 * resume. With `reuse` the session may land on an idle pooled process like any reopen; a reload
 * passes `false` because a reused process still runs the old code. If the fresh process fails to
 * start, the record is kept as exited so the session stays listed and reopenable.
 */
async function resumeExitedSession(
  session: ManagedSession,
  { reuse = true }: { reuse?: boolean } = {},
): Promise<ManagedSession> {
  if (session.summary.status !== 'exited') return session
  if (!session.summary.sessionPath)
    throw new Error('Pi session has no saved history to resume')

  const existing = reopeningSessions.get(session.summary.id)
  if (existing) return existing

  const summary: SessionSummary = { ...session.summary, status: 'starting', pendingUi: [] }
  const operation = (async (): Promise<ManagedSession> => {
    try {
      await startSession(summary, { reuse })
    } catch (error) {
      session.summary.status = 'exited'
      sessions.set(session.summary.id, session)
      throw error
    }
    const resumed = sessions.get(summary.id)
    if (!resumed) throw new Error('Pi session could not be resumed')
    broadcast({ kind: 'event', event: 'session_created', sessionId: summary.id, data: summary })
    return resumed
  })()
  reopeningSessions.set(session.summary.id, operation)
  try {
    return await operation
  } finally {
    if (reopeningSessions.get(session.summary.id) === operation)
      reopeningSessions.delete(session.summary.id)
  }
}

/**
 * Replaces a live session's Pi process so code loaded at Pi startup (Pi itself, extensions,
 * skills) applies again. The persisted history is resumed in a fresh process, never in a reused
 * one, because a reused idle process still runs the old code. The session keeps its id, so the
 * browser stays on the same conversation and only re-reads its snapshot.
 */
async function reloadSession(request: ManagerRequest): Promise<SessionSummary> {
  if (typeof request.sessionId !== 'string') throw new Error('Session id is required')
  const session = sessions.get(request.sessionId)
  if (!session) throw new Error('Unknown session')
  if (session.summary.status === 'exited') throw new Error('Pi session is not running')
  if (session.summary.status === 'starting' || session.switching)
    throw new Error('Pi session is starting')
  if (session.inFlightRequests > 0 || session.pendingUi.size > 0)
    throw new Error('Pi session must settle before reloading')
  if (piHasActiveWork(await requestPi(session, { type: 'get_state' }, 5_000)))
    throw new Error('Pi session must settle before reloading')

  // Marking it exited keeps the replaced process silent; its replacement announces itself.
  session.summary.status = 'exited'
  await session.pi.terminate()
  return (await resumeExitedSession(session, { reuse: false })).summary
}

/**
 * Reports the session exited, then releases its Pi process. Reporting first keeps the
 * `session_exited` broadcast single-sourced: the process exit handler sees the session already
 * exited and stays silent, so the reason the manager chose always reaches the frontend.
 */
async function stopSession(session: ManagedSession, reason: string): Promise<void> {
  if (session.summary.status !== 'exited') {
    session.summary.status = 'exited'
    broadcast({
      kind: 'event',
      event: 'session_exited',
      sessionId: session.summary.id,
      data: { reason },
    })
  }
  await session.pi.terminate()
  piProcessesClosed += 1
}

/**
 * Sessions whose Pi process may be released now: idle, unattended and past the horizon,
 * whatever the workspace floor. The floor only protects processes from reuse, never from
 * shutdown; longest-idle first so the most recently touched sessions are released last.
 */
function pickIdleReapableSessions(
  managedSessions: ManagedSession[],
  horizonMs: number,
): ManagedSession[] {
  return managedSessions
    .filter((session) => canReleaseIdleSession(session, horizonMs))
    .sort((left, right) => (left.idleSince ?? 0) - (right.idleSince ?? 0))
}

/**
 * One sweep of the pool. Overlapping sweeps are skipped rather than queued. The cached gate can
 * lag behind Pi (a queued message, a compaction handoff), so each candidate's live state is read
 * right before release: a session found working is marked running again, and one whose state cannot
 * be read is left for the next sweep, because unknown never counts as idle.
 */
async function reapIdleSessions(): Promise<void> {
  if (shuttingDown || restartAccepted || reapingIdleSessions) return
  reapingIdleSessions = true
  try {
    for (const session of pickIdleReapableSessions([...sessions.values()], idleShutdownAfterMs)) {
      try {
        const running = session.continuingAfterCompaction
          || piHasActiveWork(await requestPi(session, { type: 'get_state' }, 5_000))
        if (running) {
          markSessionRunning(session)
          continue
        }
      } catch {
        continue
      }
      try {
        await stopSession(session, 'idle_reaped')
      } catch (error) {
        // One wedged process must not strand the rest of the pool.
        console.error(`Pi manager could not release an idle process: ${errorMessage(error)}`)
      }
    }
  } finally {
    reapingIdleSessions = false
  }
}

/** Renames through Pi's native RPC, reusing the managed process when the session is live. */
async function renameSession(request: ManagerRequest): Promise<{ name: string }> {
  if (
    typeof request.cwd !== 'string' || typeof request.name !== 'string'
    || typeof request.sessionPath !== 'string'
  ) throw new Error('Session cwd, name and path are required')
  const name = request.name.trim()
  if (!name || name.length > 120 || /[\r\n]/.test(name))
    throw new Error('Session name must contain between 1 and 120 characters')
  const cwd = await realpath(request.cwd)
  if (!(await stat(cwd)).isDirectory()) throw new Error('Session cwd must be a directory')

  const managed = [...sessions.values()].find((session) =>
    session.summary.sessionPath === request.sessionPath && session.summary.status !== 'exited'
  )
  if (managed) {
    if (managed.switching) throw new Error('Pi session is switching')
    await requestPi(managed, { type: 'set_session_name', name })
    managed.summary.name = name
    managed.named = true
    return { name }
  }

  const pi = new PiProcess(cwd, randomUUID(), request.sessionPath)
  try {
    await pi.request({ type: 'set_session_name', name })
    return { name }
  } finally {
    await pi.terminate()
  }
}

/**
 * Relocates a session to another worktree. A live process is stopped first — Pi appends to
 * the file while running and bakes its cwd into the spawn — then the storage layer moves the
 * file and rewrites its header. Active work blocks the move so nothing in flight is lost.
 */
async function moveSession(
  request: ManagerRequest,
): Promise<{ sessionPath: string; cwd: string; wasLive: boolean }> {
  if (typeof request.sessionPath !== 'string' || typeof request.targetCwd !== 'string')
    throw new Error('Session path and target worktree are required')
  const sessionPath = request.sessionPath

  const managed = [...sessions.values()].find((session) =>
    session.summary.sessionPath === sessionPath && session.summary.status !== 'exited'
  )
  const wasLive = managed !== undefined
  if (managed) {
    if (managed.switching) throw new Error('Pi session is switching')
    const running = managed.continuingAfterCompaction
      || piHasActiveWork(await requestPi(managed, { type: 'get_state' }, 5_000))
    if (running || managed.pendingUi.size > 0)
      throw new Error('Finish or stop the session before moving it to another worktree')
    await managed.pi.terminate()
    if ((managed.summary.status as SessionSummary['status']) !== 'exited') {
      managed.summary.status = 'exited'
      broadcast({
        kind: 'event',
        event: 'session_exited',
        sessionId: managed.summary.id,
        data: { reason: 'moved' },
      })
    }
  }

  const moved = await movePiSession(sessionPath, request.targetCwd)
  return { ...moved, wasLive }
}

/** Keeps three workspace sessions alive and reuses only long-idle processes. */
async function startSession(
  summary: SessionSummary,
  { reuse = true }: { reuse?: boolean } = {},
): Promise<void> {
  const openSessions = [...sessions.values()]
    .filter(({ summary: current }) => current.cwd === summary.cwd && current.status !== 'exited')
    .length
  const reusable = reuse && openSessions >= minimumOpenSessionsPerWorkspace
    ? [...sessions.values()].find((session) =>
      session.summary.cwd === summary.cwd
      && session.summary.status === 'idle'
      && session.pendingUi.size === 0
      && session.inFlightRequests === 0
      && !session.switching
      && hasBeenIdleFor(session, idleReuseAfterMs)
    )
    : undefined
  if (reusable && await reuseSession(reusable, summary)) {
    piProcessesReused += 1
    reusable.switches += 1
    return
  }

  const pi = new PiProcess(summary.cwd, summary.id, summary.sessionPath, {
    scope: await sessionScopeFor(summary.id),
  })
  const session: ManagedSession = {
    summary,
    named: false,
    pi,
    pendingUi: new Map(),
    inFlightRequests: 0,
    switching: false,
    bufferedEvents: [],
    continuingAfterCompaction: false,
    idleSince: undefined,
    switches: 0,
    rpcTotals: new Map(),
  }
  piProcessesSpawned += 1

  sessions.set(summary.id, session)
  pi.on('event', (event: JsonObject) => handlePiEvent(session, event))
  pi.on('exit', (detail: unknown) => {
    if (session.summary.status === 'exited') return
    session.summary.status = 'exited'
    broadcast({
      kind: 'event',
      event: 'session_exited',
      sessionId: session.summary.id,
      data: detail,
    })
  })

  try {
    const state = await requestPi(session, { type: 'get_state' })
    const sessionPath = isObject(state.data) && typeof state.data.sessionFile === 'string'
      ? state.data.sessionFile
      : undefined
    if (sessionPath) summary.sessionPath = sessionPath
    session.named = hasPersistedName(state)
    markSessionIdle(session)
  } catch (error) {
    sessions.delete(summary.id)
    await pi.terminate()
    throw error
  }
}

/** Reassigns one idle Pi process without exposing the target session before the switch completes. */
async function reuseSession(session: ManagedSession, summary: SessionSummary): Promise<boolean> {
  const previousSessionId = session.summary.id
  session.switching = true
  session.bufferedEvents = []
  try {
    const running = session.continuingAfterCompaction
      || piHasActiveWork(await requestPi(session, { type: 'get_state' }, 5_000))
    if (running) markSessionRunning(session)
    else markSessionIdle(session)
    if (running || session.pendingUi.size > 0) {
      session.switching = false
      flushBufferedEvents(session)
      return false
    }

    const response = await requestPi(
      session,
      summary.sessionPath
        ? { type: 'switch_session', sessionPath: summary.sessionPath }
        : { type: 'new_session' },
    )
    if (isObject(response.data) && response.data.cancelled === true) {
      session.switching = false
      flushBufferedEvents(session)
      return false
    }
    if (
      session.pendingUi.size > 0
      || session.bufferedEvents.some((event) =>
        event.type === 'extension_ui_request'
        && isBlockingUiRequest(event)
        && typeof event.id === 'string'
      )
    ) throw new Error('Pi left blocking UI pending after switching')

    const state = await requestPi(session, { type: 'get_state' })
    const sessionPath = isObject(state.data) && typeof state.data.sessionFile === 'string'
      ? state.data.sessionFile
      : undefined
    if (sessionPath) summary.sessionPath = sessionPath

    sessions.delete(previousSessionId)
    session.summary = summary
    session.named = hasPersistedName(state)
    session.pendingUi.clear()
    session.continuingAfterCompaction = false
    markSessionIdle(session, true)
    sessions.set(summary.id, session)
    session.switching = false
    broadcast({
      kind: 'event',
      event: 'session_reassigned',
      sessionId: previousSessionId,
      data: { newSessionId: summary.id },
    })
    flushBufferedEvents(session)
    return true
  } catch {
    session.switching = false
    flushBufferedEvents(session)
    await session.pi.terminate()
    return false
  } finally {
    session.switching = false
  }
}

/** Reads whether a `get_state` response reports a persisted session name. */
function hasPersistedName(state: JsonObject): boolean {
  return isObject(state.data) && typeof state.data.sessionName === 'string'
    && state.data.sessionName.trim() !== ''
}

/**
 * Persists a deterministic title through Pi after an unnamed session accepts an ordinary
 * prompt, making Pi's `session_info` the single title authority. A reopened unnamed session
 * keeps the title the session scan already derived from its first prompt; a new session is
 * titled from this prompt. Naming failures are logged and never fail the accepted prompt.
 */
async function nameUnnamedSession(session: ManagedSession, command: JsonObject): Promise<void> {
  if (session.named || command.type !== 'prompt' || typeof command.message !== 'string') return
  const message = command.message.trim()
  if (!message || message.startsWith('/')) return
  const current = session.summary.name
  const name = current !== placeholderSessionTitle ? current : fallbackSessionTitle(message)
  if (!name) return
  // Claimed before awaiting so a concurrent steering prompt cannot issue a second name.
  session.named = true
  try {
    await requestPi(session, { type: 'set_session_name', name })
  } catch (error) {
    session.named = false
    console.error(`Pi manager could not name session ${session.summary.id}: ${errorMessage(error)}`)
  }
}

function flushBufferedEvents(session: ManagedSession): void {
  const bufferedEvents = session.bufferedEvents
  session.bufferedEvents = []
  for (const event of bufferedEvents) handlePiEvent(session, event)
}

async function requestPi(
  session: ManagedSession,
  command: JsonObject,
  timeoutMs?: number,
): Promise<JsonObject> {
  session.inFlightRequests += 1
  const startedAt = Date.now()
  const commandName = typeof command.type === 'string' ? command.type : 'unknown'
  try {
    const response = await session.pi.request(command, timeoutMs)
    recordRpcTotal(session, commandName, Date.now() - startedAt)
    return response
  } catch (error) {
    recordRpcTotal(session, commandName, Date.now() - startedAt)
    throw error
  } finally {
    session.inFlightRequests -= 1
  }
}

function recordRpcTotal(session: ManagedSession, command: string, durationMs: number): void {
  const totals = session.rpcTotals.get(command) ?? { count: 0, totalMs: 0, maxMs: 0 }
  totals.count += 1
  totals.totalMs += durationMs
  totals.maxMs = Math.max(totals.maxMs, durationMs)
  session.rpcTotals.set(command, totals)
}

/**
 * Every live Pi process this manager owns, described by the session it currently serves, plus
 * the Pi children it spawned that no session claims. Exited session records remain in the session
 * map for resume/history but are intentionally absent: there is no process to inventory. Memory
 * and CPU are added by the backend, which reads the OS process table.
 */
function piProcessInventory(): PiProcessInventory {
  const claimed = new Set<number>()
  const processes: PiProcessRecord[] = [...sessions.values()]
    .filter((session) => session.summary.status !== 'exited')
    .map((session) => {
      const pid = session.pi.child.pid
      if (pid !== undefined) claimed.add(pid)
      return {
        pid: pid ?? 0,
        startedAt: session.pi.startedAt,
        sessionId: session.summary.id,
        sessionName: session.summary.name,
        cwd: session.summary.cwd,
        sessionPath: session.summary.sessionPath,
        status: session.summary.status,
        switching: session.switching,
        inFlightRequests: session.inFlightRequests,
        pendingUiRequests: session.pendingUi.size,
        bufferedEvents: session.bufferedEvents.length,
        idleSince: session.idleSince,
        switches: session.switches,
        rpcTotals: rpcTotalsFor(session),
      }
    })
  const children: PiChildRecord[] = trackedPiChildren()
    .filter((child) => !claimed.has(child.pid))
    .map((child) => ({
      pid: child.pid,
      startedAt: child.startedAt,
      cwd: child.cwd,
      kind: child.kind === 'isolated' ? 'isolated' : 'unattached',
    }))
  return {
    sampledAt: Date.now(),
    processes,
    children,
    spawned: piProcessesSpawned,
    reused: piProcessesReused,
    closed: piProcessesClosed,
  }
}

function rpcTotalsFor(session: ManagedSession): PiProcessRpcTotals[] {
  return [...session.rpcTotals.entries()]
    .map(([command, totals]) => ({ command, ...totals }))
    .sort((left, right) => right.count - left.count)
}

/** Rewrites a draft in a disposable, tool-free Pi process without touching the active session. */
async function improvePrompt(request: ManagerRequest): Promise<{ prompt: string; cost?: number }> {
  if (
    typeof request.sessionId !== 'string' || typeof request.prompt !== 'string' || !request
      .prompt
      .trim()
    || request.prompt.length > 100_000
  ) {
    throw new Error('Session id and a prompt between 1 and 100,000 characters are required')
  }
  const session = sessions.get(request.sessionId)
  if (!session || session.summary.status === 'exited')
    throw new Error('Active Pi session is unavailable')

  const direction = typeof request.direction === 'string'
    ? improvementDirectionInstruction(request.direction)
    : undefined
  const [systemPrompt, projectMap] = await Promise.all([
    loadPromptImprovementSystemPrompt(),
    generateProjectMap(session.summary.cwd),
  ])
  const directionBlock = direction
    ? `<improvement_direction>${direction}</improvement_direction>\n\n`
    : ''
  const result = await runIsolatedPrompt({
    cwd: session.summary.cwd,
    prompt: `<user_prompt>\n${request.prompt.trim()}\n</user_prompt>`,
    systemPrompt: `${systemPrompt}\n\n${directionBlock}${projectMap}`,
    includeContextFiles: false,
  })
  return { prompt: result.text, cost: result.cost }
}

/** Runs a prompt in an isolated, disposable Pi process with caller-controlled configuration. */
async function runPrompt(request: ManagerRequest): Promise<{ text: string }> {
  if (
    typeof request.sessionId !== 'string' || typeof request.prompt !== 'string' || !request
      .prompt
      .trim()
    || request.prompt.length > 100_000
  ) {
    throw new Error('Session id and a prompt between 1 and 100,000 characters are required')
  }
  const session = sessions.get(request.sessionId)
  if (!session || session.summary.status === 'exited')
    throw new Error('Active Pi session is unavailable')

  const result = await runIsolatedPrompt({
    cwd: session.summary.cwd,
    prompt: request.prompt.trim(),
    systemPrompt: typeof request.systemPrompt === 'string' ? request.systemPrompt : undefined,
    thinkingLevel: typeof request.thinkingLevel === 'string' ? request.thinkingLevel : undefined,
    model: isModelOption(request.model) ? request.model : undefined,
    modelProvider: typeof request.modelProvider === 'string'
        && /^[A-Za-z0-9][A-Za-z0-9_-]*$/.test(request.modelProvider)
      ? request.modelProvider
      : undefined,
    extensions: Array.isArray(request.extensions)
      ? request.extensions.filter((e): e is string => typeof e === 'string')
      : undefined,
    tools: Array.isArray(request.tools)
      ? request.tools.filter((t): t is string => typeof t === 'string')
      : undefined,
    includeContextFiles: typeof request.includeContextFiles === 'boolean'
      ? request.includeContextFiles
      : undefined,
  })
  return { text: result.text }
}

function isModelOption(value: unknown): value is { provider: string; modelId: string } {
  return isObject(value) && typeof value.provider === 'string' && typeof value.modelId === 'string'
}

/** Forwards one RPC command while making prompt activity visible before Pi emits its first event. */
async function sendCommand(request: ManagerRequest): Promise<JsonObject> {
  if (typeof request.sessionId !== 'string' || !isObject(request.command)) {
    throw new Error('Session id and Pi command are required')
  }
  const existing = sessions.get(request.sessionId)
  if (!existing) throw new Error('Unknown session')
  // A prompt to an idle-closed session resumes it first. Other commands still fail fast, so a
  // read path can never respawn a process the sweep just released.
  const session = request.command.type === 'prompt'
    ? await resumeExitedSession(existing)
    : existing
  if (session.summary.status === 'exited') throw new Error('Pi session has exited')
  if (session.switching && request.command.type !== 'extension_ui_response')
    throw new Error('Pi session is switching')

  if (request.command.type === 'extension_ui_response') {
    if (typeof request.command.id === 'string') session.pendingUi.delete(request.command.id)
    session.pi.send(request.command)
    if (session.summary.status === 'idle' && session.pendingUi.size === 0)
      markSessionIdle(session, true)
    return { success: true }
  }

  const startsAgent = request.command.type === 'prompt'
    && (typeof request.command.message !== 'string' || !request.command.message.startsWith('/'))
  if (startsAgent) markSessionRunning(session)
  try {
    const response = await requestPi(session, request.command)
    if (
      request.command.type === 'fork'
      && (!isObject(response.data) || response.data.cancelled !== true)
    ) {
      const state = await requestPi(session, { type: 'get_state' })
      if (!isObject(state.data) || typeof state.data.sessionFile !== 'string')
        throw new Error('Pi returned an invalid session file after forking')
      session.summary.sessionPath = state.data.sessionFile
      session.named = hasPersistedName(state)
    }
    await nameUnnamedSession(session, request.command)
    if (!startsAgent && session.summary.status === 'idle' && session.pendingUi.size === 0)
      markSessionIdle(session, true)
    return response
  } catch (error) {
    if (startsAgent && session.summary.status === 'running') markSessionIdle(session, true)
    throw error
  }
}

function handlePiEvent(session: ManagedSession, event: JsonObject): void {
  if (session.switching) {
    session.bufferedEvents.push(event)
    return
  }
  if (event.type === 'session_info_changed') {
    const name = typeof event.name === 'string' ? event.name.trim() : ''
    session.summary.name = name || placeholderSessionTitle
    session.named = name !== ''
  }
  if (event.type === 'compaction_start') {
    session.continuingAfterCompaction = false
    if (event.reason === 'threshold' || event.reason === 'overflow') markSessionRunning(session)
  }
  if (event.type === 'compaction_end' && compactionContinuesRun(event)) {
    session.continuingAfterCompaction = true
    markSessionRunning(session)
  }
  if (event.type === 'agent_start' || event.type === 'turn_start') {
    session.continuingAfterCompaction = false
    markSessionRunning(session)
  }
  if (event.type === 'agent_settled') {
    session.continuingAfterCompaction = false
    markSessionIdle(session, true)
  }
  if (
    event.type === 'extension_ui_request' && event.method === 'setStatus'
    && event.statusKey === 'agent'
  ) {
    session.summary.activeAgent = activeAgentFromStatus(event.statusText)
    event.activeAgent = session.summary.activeAgent
  }
  if (
    event.type === 'extension_ui_request' && event.method === 'setStatus'
    && typeof event.statusKey === 'string' && isDisplayableStatusKey(event.statusKey)
  ) {
    // Kept on the summary so a reloaded browser sees statuses set before it connected.
    session.summary.extensionStatuses = applyExtensionStatus(
      session.summary.extensionStatuses,
      event.statusKey,
      event.statusText,
    )
    event.extensionStatuses = session.summary.extensionStatuses
  }
  if (
    event.type === 'extension_ui_request' && isBlockingUiRequest(event)
    && typeof event.id === 'string'
  ) {
    session.pendingUi.set(event.id, event)
  }
  broadcast({ kind: 'event', event: 'pi', sessionId: session.summary.id, data: event })
}

function activeAgentFromStatus(statusText: unknown): string | undefined {
  if (typeof statusText !== 'string') return undefined
  const prefix = 'Agent:'
  const prefixIndex = statusText.indexOf(prefix)
  if (prefixIndex === -1) return undefined
  const rawName = statusText.slice(prefixIndex + prefix.length)
  const endIndex = rawName.indexOf('\u001b')
  const name = rawName.slice(0, endIndex === -1 ? undefined : endIndex).trim()
  return name || undefined
}

function isBlockingUiRequest(event: JsonObject): boolean {
  return event.method === 'select' || event.method === 'confirm' || event.method === 'input'
    || event.method === 'editor'
}

function broadcast(event: ManagerEvent): void {
  const line = encodeJsonLine(event)
  for (const client of clients) {
    if (client.writable) client.write(line)
  }
}

function respond(socket: Socket, response: ManagerResponse): void {
  if (socket.writable) socket.write(encodeJsonLine(response))
}

function isManagerRequest(value: unknown): value is ManagerRequest {
  if (!isObject(value) || typeof value.id !== 'string') return false
  return value.action === 'list' || value.action === 'create' || value.action === 'open'
    || value.action === 'close' || value.action === 'reload' || value.action === 'rename'
    || value.action === 'move'
    || value.action === 'command'
    || value.action === 'improve_prompt' || value.action === 'run_prompt'
    || value.action === 'status' || value.action === 'restart' || value.action === 'diagnostics'
    || value.action === 'pi_processes'
}
function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/** Reads and validates a port from the environment, using the supplied default when unset. */
function readPort(primary: string, fallback: number): number {
  const value = Number(process.env[primary] ?? fallback)
  if (!Number.isInteger(value) || value < 1 || value > 65_535)
    throw new Error(`${primary} must be a valid port`)
  return value
}

function readRestartExitCode(): number | undefined {
  const rawValue = process.env.PI_LIVECRAFT_MANAGER_RESTART_EXIT_CODE
  if (rawValue === undefined) return undefined
  const value = Number(rawValue)
  return Number.isInteger(value) && value > 0 && value <= 255 ? value : undefined
}

/** Reads a non-negative duration, with an explicit default for normal runtime use. */
function readDuration(name: string, fallback: number): number {
  const rawValue = process.env[name]
  if (rawValue === undefined) return fallback
  const value = Number(rawValue)
  if (!Number.isFinite(value) || value < 0)
    throw new Error(`${name} must be a non-negative number`)
  return value
}
