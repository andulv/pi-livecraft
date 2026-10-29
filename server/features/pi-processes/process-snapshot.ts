import { readFile } from 'node:fs/promises'
import type {
  PiChildRecord,
  PiProcessInventory,
  PiProcessRecord,
  PiProcessSnapshot,
  ProcessResourceUsage,
} from '../../../shared/types.ts'
import { isObject } from '../../../shared/is-object.ts'

/**
 * `/proc` reports CPU in clock ticks. Linux fixes this at 100 for the architectures Livecraft
 * runs on, so the constant avoids spawning `getconf` on every poll.
 */
export const clockTicksPerSecond = 100

const managerUnavailable =
  'The manager is unreachable or runs a revision without Pi process diagnostics; '
  + 'restart it from the update notice when idle.'

/** Turns the manager's `pi_processes` reply into a typed inventory, or null if it is not one. */
export function parsePiProcessInventory(value: unknown): PiProcessInventory | null {
  if (!isObject(value) || !Array.isArray(value.processes) || !Array.isArray(value.children))
    return null
  if (
    typeof value.sampledAt !== 'number' || typeof value.spawned !== 'number'
    || typeof value.reused !== 'number' || typeof value.closed !== 'number'
  ) {
    return null
  }
  const processes = value.processes.filter(isPiProcessRecord)
  const children = value.children.filter(isPiChildRecord)
  if (processes.length !== value.processes.length || children.length !== value.children.length)
    return null
  return {
    sampledAt: value.sampledAt,
    processes: processes.map((process) => process as unknown as PiProcessRecord),
    children: children.map((child) => child as unknown as PiChildRecord),
    spawned: value.spawned,
    reused: value.reused,
    closed: value.closed,
  }
}

function isPiProcessRecord(value: unknown): boolean {
  if (!isObject(value)) return false
  return typeof value.pid === 'number' && typeof value.startedAt === 'number'
    && typeof value.sessionId === 'string' && typeof value.sessionName === 'string'
    && typeof value.cwd === 'string' && typeof value.status === 'string'
    && typeof value.switching === 'boolean' && typeof value.inFlightRequests === 'number'
    && typeof value.pendingUiRequests === 'number' && typeof value.bufferedEvents === 'number'
    && typeof value.switches === 'number' && Array.isArray(value.rpcTotals)
}

function isPiChildRecord(value: unknown): boolean {
  if (!isObject(value)) return false
  return typeof value.pid === 'number' && typeof value.startedAt === 'number'
    && typeof value.cwd === 'string'
    && (value.kind === 'isolated' || value.kind === 'unattached')
}

/**
 * Adds resident memory and cumulative CPU to every listed process. A pid that vanished between
 * the manager's inventory and this read is simply left unsampled rather than failing the poll.
 * The Livecraft rows are the backend's own discovery, so they are not part of this result.
 */
export async function withProcessUsage(
  inventory: PiProcessInventory,
): Promise<PiProcessInventory & { sampleError?: string }> {
  const pids = [
    ...inventory.processes.map((process) => process.pid),
    ...inventory.children.map(
      (child) => child.pid,
    ),
  ]
    .filter((pid) => pid > 0)
  if (process.platform !== 'linux') {
    return {
      ...inventory,
      sampleError: 'Memory and CPU sampling reads /proc, which this platform does not provide.',
    }
  }
  const usage = new Map<number, ProcessResourceUsage>()
  for (const pid of pids) {
    const sample = await readProcessUsage(pid)
    if (sample) usage.set(pid, sample)
  }
  return {
    ...inventory,
    processes: inventory.processes.map((process) => ({
      ...process,
      ...(usage.get(process.pid) ?? {}),
    })),
    children: inventory.children.map((child) => ({ ...child, ...(usage.get(child.pid) ?? {}) })),
  }
}

/** The manager-side inventory is the only source, so a stale manager yields an empty panel. */
export function unavailablePiProcessSnapshot(): PiProcessSnapshot {
  return {
    sampledAt: Date.now(),
    processes: [],
    children: [],
    spawned: 0,
    reused: 0,
    closed: 0,
    livecraft: [],
    managerRuntime: null,
    sampleError: managerUnavailable,
  }
}

/** Resident memory and cumulative CPU for one pid, or null when `/proc` cannot answer. */
export async function readProcessUsage(
  pid: number,
  procDirectory = '/proc',
): Promise<ProcessResourceUsage | null> {
  try {
    const [stat, status] = await Promise.all([
      readFile(`${procDirectory}/${pid}/stat`, 'utf8'),
      readFile(`${procDirectory}/${pid}/status`, 'utf8'),
    ])
    const cpuSeconds = parseProcStatCpuSeconds(stat)
    const rssBytes = parseProcStatusRssBytes(status)
    return cpuSeconds === null || rssBytes === null ? null : { cpuSeconds, rssBytes }
  } catch {
    return null
  }
}

/**
 * Parent pid and process start time in clock ticks since boot. Field 22 is the start time, so it
 * is index 19 after the state field that follows the parenthesised executable name.
 */
export function parseProcStatIdentity(
  stat: string,
): { parentPid: number; startTimeTicks: number } | null {
  const boundary = stat.lastIndexOf(')')
  if (boundary < 0) return null
  const fields = stat.slice(boundary + 2).split(' ')
  const parentPid = Number(fields[1])
  const startTimeTicks = Number(fields[19])
  if (!Number.isInteger(parentPid) || !Number.isFinite(startTimeTicks)) return null
  return { parentPid, startTimeTicks }
}

/**
 * Cumulative user plus system CPU in seconds. Field 2 is the executable name in parentheses and
 * may contain spaces, so the numeric fields are taken after the last closing parenthesis.
 */
export function parseProcStatCpuSeconds(stat: string): number | null {
  const boundary = stat.lastIndexOf(')')
  if (boundary < 0) return null
  const fields = stat.slice(boundary + 2).split(' ')
  // Field 14 (utime) and 15 (stime) follow field 3 (state), so they are index 11 and 12.
  const utime = Number(fields[11])
  const stime = Number(fields[12])
  if (!Number.isFinite(utime) || !Number.isFinite(stime)) return null
  return (utime + stime) / clockTicksPerSecond
}

/** Resident set size in bytes from the `VmRSS` line, which `/proc` reports in kilobytes. */
export function parseProcStatusRssBytes(status: string): number | null {
  const match = /VmRSS:\s*(\d+)\s*kB/.exec(status)
  return match ? Number(match[1]) * 1_024 : null
}
