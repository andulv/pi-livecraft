import { readdir, readFile, readlink } from 'node:fs/promises'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import type { AgentProcessKillResult, AgentProcessRecord } from '../../../shared/types.ts'
import { readBootSeconds } from '../pi-processes/livecraft-processes.ts'
import {
  listSessionScopes,
  parseSessionScopeUnit,
  userScopeDirectory,
} from '../../pi-session-scope.ts'
import {
  clockTicksPerSecond,
  parseProcStatCpuSeconds,
  parseProcStatIdentity,
  parseProcStatusRssBytes,
} from '../pi-processes/process-snapshot.ts'

/**
 * Pi's bash tool sets these on every command it runs. Environments are inherited across fork,
 * exec, `nohup`, `setsid`, and adoption by a reaper, so they still name the session after the
 * command's shell has exited. Only these two values are ever read out of an environment.
 */
const sessionFileVariable = 'PI_SESSION_FILE='
const sessionIdVariable = 'PI_SESSION_ID='
const markerPrefix = 'PI_SESSION_'

/** Long enough for any real command, short enough that one argv cannot bloat the response. */
const maxCommandLength = 2_000

/** Pause between the two CPU reads that turn cumulative CPU into a current share of a core. */
export const defaultCpuWindowMs = 1_000
/** How long a SIGTERM may take before the survivors get SIGKILL. */
export const defaultTerminateGraceMs = 3_000
const defaultKillGraceMs = 1_000
const exitPollMs = 100

export interface SessionMarker {
  sessionFile?: string
  sessionId?: string
}

/** Reads the session marker out of a NUL-separated `/proc/<pid>/environ`, or null if absent. */
export function parseSessionMarker(environ: string): SessionMarker | null {
  if (!environ.includes(markerPrefix)) return null
  const marker: SessionMarker = {}
  for (const entry of environ.split('\0')) {
    if (entry.startsWith(sessionFileVariable)) {
      const value = entry.slice(sessionFileVariable.length)
      if (value) marker.sessionFile = value
    } else if (entry.startsWith(sessionIdVariable)) {
      const value = entry.slice(sessionIdVariable.length)
      if (value) marker.sessionId = value
    }
  }
  return marker.sessionFile || marker.sessionId ? marker : null
}

export interface ProcStat {
  name: string
  state: string
  parentPid: number
  startTicks: number
  cpuSeconds: number
}

/** Name, state, parent, start time, and cumulative CPU from one `/proc/<pid>/stat` line. */
export function parseProcStat(stat: string): ProcStat | null {
  const open = stat.indexOf('(')
  const close = stat.lastIndexOf(')')
  if (open < 0 || close < open) return null
  const identity = parseProcStatIdentity(stat)
  const cpuSeconds = parseProcStatCpuSeconds(stat)
  if (!identity || cpuSeconds === null) return null
  return {
    name: stat.slice(open + 1, close),
    state: stat.slice(close + 2, close + 3),
    parentPid: identity.parentPid,
    startTicks: identity.startTimeTicks,
    cpuSeconds,
  }
}

export interface AgentProcessScanResult {
  processes: AgentProcessRecord[]
  cpuWindowMs: number
  /** Why the list is empty, e.g. a platform without `/proc`. */
  sampleError?: string
}

/** Members of a scope from its `cgroup.procs`; empty once systemd removed the scope. */
async function readScopeMembers(cgroupDirectory: string): Promise<number[]> {
  try {
    return (await readFile(join(cgroupDirectory, 'cgroup.procs'), 'utf8'))
      .split('\n')
      .filter(Boolean)
      .map(Number)
  } catch {
    return []
  }
}

/** The session whose scope holds a pid, from its cgroup; null for any other process. */
async function scopeSessionIdOf(pid: number, procDirectory: string): Promise<string | null> {
  const cgroup = await readFile(`${procDirectory}/${pid}/cgroup`, 'utf8').catch(() => '')
  const unit = cgroup.trim().split('\n').pop()?.split(':').pop()?.split('/').pop() ?? ''
  return parseSessionScopeUnit(unit)?.sessionId ?? null
}

/**
 * Lists every process of this user whose environment carries Pi's session marker, plus every
 * other member of a Livecraft session scope (a process that cleared its environment still
 * belongs to the scope of the Pi process that started it, so the scope name attributes it).
 * It reads one `environ` per pid and four more files only for matches, then waits `cpuWindowMs`
 * and rereads each match's `stat` for its current CPU share. Callers run it on an explicit
 * request only.
 */
export async function scanAgentProcesses(options: {
  procDirectory?: string
  /** The directory holding Livecraft's session scopes; the user's `app.slice` by default. */
  scopeDirectory?: string
  platform?: NodeJS.Platform
  cpuWindowMs?: number
} = {}): Promise<AgentProcessScanResult> {
  const procDirectory = options.procDirectory ?? '/proc'
  const cpuWindowMs = options.cpuWindowMs ?? defaultCpuWindowMs
  if ((options.platform ?? process.platform) !== 'linux') {
    return {
      processes: [],
      cpuWindowMs,
      sampleError: 'Agent process discovery reads /proc, which this platform does not provide.',
    }
  }
  const bootSeconds = await readBootSeconds(procDirectory)
  if (bootSeconds === null) {
    return {
      processes: [],
      cpuWindowMs,
      sampleError: 'Agent process discovery could not read the boot time from /proc/stat.',
    }
  }

  // Sequential on purpose: hundreds of small reads in one burst cost more than a serial walk.
  const scopeOf = new Map<number, { sessionId: string; unit: string }>()
  for (const scope of await listSessionScopes(options.scopeDirectory)) {
    for (const pid of await readScopeMembers(scope.cgroupDirectory)) scopeOf.set(pid, scope)
  }
  const samples: Array<{ record: AgentProcessRecord; readAt: number }> = []
  for (const pid of await listPids(procDirectory)) {
    const sample = await readMarkedProcess(pid, procDirectory, bootSeconds)
    if (sample) samples.push(sample)
  }
  // Every member carries its scope: the Pi process of that scope names the session it serves now,
  // which is what attributes a member without a marker after the pool moved that process.
  for (const sample of samples) {
    const scope = scopeOf.get(sample.record.pid)
    if (scope) sample.record.scope = scope.unit
  }
  const marked = new Set(samples.map(({ record }) => record.pid))
  for (const [pid, scope] of scopeOf) {
    if (marked.has(pid)) continue
    const sample = await readProcess(pid, procDirectory, bootSeconds)
    if (sample) {
      sample.record.sessionId = scope.sessionId
      sample.record.scope = scope.unit
      samples.push(sample)
    }
  }

  if (cpuWindowMs > 0 && samples.length > 0) {
    await delay(cpuWindowMs)
    for (const sample of samples) {
      const first = sample.record.cpuSeconds
      const stat = await readStat(sample.record.pid, procDirectory)
      const elapsedSeconds = (performance.now() - sample.readAt) / 1_000
      if (
        first === undefined || !stat || stat.startTicks !== sample.record.startTicks
        || elapsedSeconds <= 0
      ) {
        continue
      }
      sample.record.cpuPercent = Math.max(0, ((stat.cpuSeconds - first) / elapsedSeconds) * 100)
    }
  }

  // A root's parent is either the Pi process running the command or the reaper that adopted it.
  const listed = new Set(samples.map(({ record }) => record.pid))
  const parentNames = new Map<number, string | null>()
  for (const { record } of samples) {
    if (record.parentPid <= 0 || listed.has(record.parentPid)) continue
    if (!parentNames.has(record.parentPid)) {
      parentNames.set(
        record.parentPid,
        (await readStat(record.parentPid, procDirectory))?.name ?? null,
      )
    }
    const parentName = parentNames.get(record.parentPid)
    if (parentName) record.parentName = parentName
  }
  return { processes: samples.map(({ record }) => record), cpuWindowMs }
}

async function readMarkedProcess(
  pid: number,
  procDirectory: string,
  bootSeconds: number,
): Promise<{ record: AgentProcessRecord; readAt: number } | null> {
  let environ: string
  try {
    environ = await readFile(`${procDirectory}/${pid}/environ`, 'utf8')
  } catch {
    // Another user's process, or one that exited between the listing and the read.
    return null
  }
  const marker = parseSessionMarker(environ)
  if (!marker) return null
  const sample = await readProcess(pid, procDirectory, bootSeconds)
  if (sample) Object.assign(sample.record, marker)
  return sample
}

/** The OS facts of one pid, without any session attribution. */
async function readProcess(
  pid: number,
  procDirectory: string,
  bootSeconds: number,
): Promise<{ record: AgentProcessRecord; readAt: number } | null> {
  const procPath = `${procDirectory}/${pid}`
  try {
    const [statText, status, cmdline] = await Promise.all([
      readFile(`${procPath}/stat`, 'utf8'),
      readFile(`${procPath}/status`, 'utf8'),
      readFile(`${procPath}/cmdline`, 'utf8'),
    ])
    const readAt = performance.now()
    const stat = parseProcStat(statText)
    if (!stat) return null
    const cwd = await readlink(`${procPath}/cwd`).catch(() => undefined)
    const rssBytes = parseProcStatusRssBytes(status)
    const command = cmdline.split('\0').filter(Boolean).join(' ') || `[${stat.name}]`
    const record: AgentProcessRecord = {
      pid,
      parentPid: stat.parentPid,
      startTicks: stat.startTicks,
      startedAt: Math.round((bootSeconds + stat.startTicks / clockTicksPerSecond) * 1_000),
      state: stat.state,
      name: stat.name,
      command: command.length > maxCommandLength
        ? `${command.slice(0, maxCommandLength)}…`
        : command,
      cpuSeconds: stat.cpuSeconds,
      ...(cwd === undefined ? {} : { cwd }),
      ...(rssBytes === null ? {} : { rssBytes }),
    }
    return { record, readAt }
  } catch {
    return null
  }
}

export type AgentProcessKillOutcome =
  | { ok: true; result: AgentProcessKillResult }
  | { ok: false; status: 404 | 409; error: string }

/**
 * Terminates one marked or scoped process and every descendant: SIGTERM first, SIGKILL for
 * whatever is still alive after the grace period. The target must still carry the session
 * marker or sit in a session scope, and match the kernel start time the scan reported, so a
 * reused pid is never signalled. A tree that holds the serving backend, a process that
 * launched it, the manager, the supervisor, or a Pi process the manager owns is refused:
 * those have their own lifecycle in Livecraft.
 */
export async function killAgentProcessTree(
  target: { pid: number; startTicks: number },
  options: {
    /** The backend handling the request; it and its ancestors are never signalled. */
    selfPid: number
    /** Livecraft's manager and supervisor; they and their direct children are never signalled. */
    runtimePids: readonly number[]
    procDirectory?: string
    scopeDirectory?: string
    signal?: (pid: number, signal: NodeJS.Signals) => void
    terminateGraceMs?: number
    killGraceMs?: number
  },
): Promise<AgentProcessKillOutcome> {
  const procDirectory = options.procDirectory ?? '/proc'
  const signal = options.signal ?? sendSignal
  const table = await readProcessTable(procDirectory)
  const entry = table.get(target.pid)
  if (!entry || entry.startTicks !== target.startTicks) {
    return {
      ok: false,
      status: 404,
      error: 'The process has exited or its pid now belongs to another process; scan again.',
    }
  }
  const environ = await readFile(`${procDirectory}/${target.pid}/environ`, 'utf8').catch(() => '')
  if (!parseSessionMarker(environ) && !(await scopeSessionIdOf(target.pid, procDirectory))) {
    return {
      ok: false,
      status: 409,
      error: 'The process carries no Pi session marker and sits in no session scope, so it is not '
        + 'killed from here.',
    }
  }
  const tree = descendantsOf(target.pid, table)
  const protectedPids = runtimeProtectedPids(options.selfPid, options.runtimePids, table)
  if (tree.some((pid) => protectedPids.has(pid))) {
    return {
      ok: false,
      status: 409,
      error:
        'This process tree contains Livecraft’s own backend, manager, supervisor, or a Pi process '
        + 'the manager owns; stop those through Livecraft instead.',
    }
  }
  return { ok: true, result: await signalTree(tree, table, { ...options, procDirectory, signal }) }
}

/**
 * Terminates everything a session holds — every member of its scopes and every process
 * that carries its session marker, which is what a kept subagent run or a session that
 * predates scopes leaves — except live Pi processes and Livecraft's own processes: the same
 * SIGTERM-then-SIGKILL sequence as one tree. The scopes and markers are read again, so a
 * process that already exited is simply absent. Refused with 404 when nothing is left.
 */
export async function killSessionProcesses(
  target: { sessionId: string },
  options: {
    selfPid: number
    runtimePids: readonly number[]
    /** Live Pi processes from the manager's inventory; they keep their own lifecycle. */
    piPids: readonly number[]
    procDirectory?: string
    scopeDirectory?: string
    signal?: (pid: number, signal: NodeJS.Signals) => void
    terminateGraceMs?: number
    killGraceMs?: number
  },
): Promise<AgentProcessKillOutcome> {
  const procDirectory = options.procDirectory ?? '/proc'
  const signal = options.signal ?? sendSignal
  const scopeDirectory = options.scopeDirectory ?? userScopeDirectory(process.getuid?.() ?? -1)
  const scopes = (await listSessionScopes(scopeDirectory))
    .filter((scope) => scope.sessionId === target.sessionId)
  const members = new Set<number>()
  for (const scope of scopes) {
    for (const pid of await readScopeMembers(scope.cgroupDirectory)) members.add(pid)
  }
  // A process outside any scope still carries the marker Pi's bash tool sets on every command.
  for (const pid of await listPids(procDirectory)) {
    const environ = await readFile(`${procDirectory}/${pid}/environ`, 'utf8').catch(() => '')
    if (parseSessionMarker(environ)?.sessionId === target.sessionId) members.add(pid)
  }
  if (members.size === 0) {
    return {
      ok: false,
      status: 404,
      error: 'No process of this session is running; scan again.',
    }
  }
  const table = await readProcessTable(procDirectory)
  const protectedPids = runtimeProtectedPids(options.selfPid, options.runtimePids, table)
  for (const pid of options.piPids) protectedPids.add(pid)
  // What a found process started goes with it: a daemon's Chrome helpers cleared their
  // environment and carry neither marker nor scope.
  const tree = new Set<number>()
  for (const member of members) {
    for (const pid of [member, ...descendantsOf(member, table)]) {
      if (!protectedPids.has(pid)) tree.add(pid)
    }
  }
  if (tree.size === 0) {
    return {
      ok: false,
      status: 404,
      error: 'Nothing of this session can be ended from here; scan again.',
    }
  }
  return {
    ok: true,
    result: await signalTree([...tree].sort((left, right) => left - right), table, {
      ...options,
      procDirectory,
      signal,
    }),
  }
}

/** SIGTERM to every pid, then SIGKILL to what is still alive after the grace period. */
async function signalTree(
  tree: number[],
  table: Map<number, ProcessTableEntry>,
  options: {
    procDirectory: string
    signal: (pid: number, signal: NodeJS.Signals) => void
    terminateGraceMs?: number
    killGraceMs?: number
  },
): Promise<AgentProcessKillResult> {
  const identities = new Map(tree.map((pid) => [pid, table.get(pid)?.startTicks ?? -1]))
  for (const pid of tree) options.signal(pid, 'SIGTERM')
  let alive = await waitForExit(
    tree,
    identities,
    options.procDirectory,
    options.terminateGraceMs ?? defaultTerminateGraceMs,
  )
  if (alive.length > 0) {
    for (const pid of alive) options.signal(pid, 'SIGKILL')
    alive = await waitForExit(
      alive,
      identities,
      options.procDirectory,
      options.killGraceMs ?? defaultKillGraceMs,
    )
  }
  return {
    signalled: tree,
    ended: tree.filter((pid) => !alive.includes(pid)),
    survived: alive,
  }
}

interface ProcessTableEntry {
  parentPid: number
  startTicks: number
}

async function readProcessTable(procDirectory: string): Promise<Map<number, ProcessTableEntry>> {
  const table = new Map<number, ProcessTableEntry>()
  for (const pid of await listPids(procDirectory)) {
    const stat = await readStat(pid, procDirectory)
    if (stat) table.set(pid, { parentPid: stat.parentPid, startTicks: stat.startTicks })
  }
  return table
}

/** The root followed by every descendant, breadth first. */
function descendantsOf(root: number, table: Map<number, ProcessTableEntry>): number[] {
  const children = new Map<number, number[]>()
  for (const [pid, entry] of table) {
    const siblings = children.get(entry.parentPid)
    if (siblings) siblings.push(pid)
    else children.set(entry.parentPid, [pid])
  }
  const tree = [root]
  for (let index = 0; index < tree.length; index += 1) {
    for (const child of children.get(tree[index] ?? -1) ?? []) {
      if (!tree.includes(child)) tree.push(child)
    }
  }
  return tree
}

function runtimeProtectedPids(
  selfPid: number,
  runtimePids: readonly number[],
  table: Map<number, ProcessTableEntry>,
): Set<number> {
  const protectedPids = new Set<number>(runtimePids)
  // The backend and whatever launched it: a watcher, npm, concurrently, a shell.
  for (let pid = selfPid; pid > 1 && !protectedPids.has(pid);) {
    protectedPids.add(pid)
    pid = table.get(pid)?.parentPid ?? 0
  }
  // The supervisor's child is the manager; the manager's children are the Pi processes it owns.
  for (const [pid, entry] of table) {
    if (runtimePids.includes(entry.parentPid)) protectedPids.add(pid)
  }
  return protectedPids
}

/** Waits until every pid is gone, reused, or a zombie; returns the ones still alive. */
async function waitForExit(
  pids: number[],
  identities: Map<number, number>,
  procDirectory: string,
  timeoutMs: number,
): Promise<number[]> {
  const deadline = performance.now() + timeoutMs
  let alive = pids
  while (true) {
    const remaining: number[] = []
    for (const pid of alive) {
      const stat = await readStat(pid, procDirectory)
      if (stat && stat.startTicks === identities.get(pid) && stat.state !== 'Z') remaining.push(pid)
    }
    alive = remaining
    if (alive.length === 0 || performance.now() >= deadline) return alive
    await delay(exitPollMs)
  }
}

function sendSignal(pid: number, signal: NodeJS.Signals): void {
  try {
    process.kill(pid, signal)
  } catch {
    // Already gone (ESRCH) or not ours (EPERM); the exit check reports what is still alive.
  }
}

async function readStat(pid: number, procDirectory: string): Promise<ProcStat | null> {
  try {
    return parseProcStat(await readFile(`${procDirectory}/${pid}/stat`, 'utf8'))
  } catch {
    return null
  }
}

async function listPids(procDirectory: string): Promise<number[]> {
  return readdir(procDirectory)
    .then((entries) => entries.filter((name) => /^\d+$/.test(name)).map(Number))
    .catch(() => [] as number[])
}
