import type {
  PiChildRecord,
  PiProcessRecord,
  PiProcessRpcTotals,
  PiProcessSnapshot,
} from '../../../shared/types.ts'
import { formatUptime } from '../debug/format.ts'

/**
 * Memory one resting Pi process should stay under. Measured on 2026-10-27 across eight live
 * processes: 127-516 MB. Above 1 GiB something is holding on and the row is worth opening.
 */
export const processRssNearBytes = 500 * 1024 ** 2
export const processRssOverBytes = 1024 * 1024 ** 2
/** Pi RPC durations that mark a command as slow enough to explain a laggy interface. */
export const slowRpcMs = 1_000
export const verySlowRpcMs = 5_000
/** The manager reassigns only a process idle this long (`MANAGER-LIFECYCLE.md#pi-process-allocation`). */
export const idleReuseAfterMs = 3 * 60_000

export interface PiProcessTotals {
  live: number
  running: number
  switching: number
  /** Pi children the manager spawned that no session claims. */
  unattached: number
  /** Transient prompt processes, which are expected to be short-lived. */
  isolated: number
  /** Sum of resident memory over the processes the OS could sample. */
  rssBytes: number
  /** Processes the backend could not read, e.g. one that exited mid-poll. */
  unsampled: number
  largest: PiProcessRecord | undefined
  cpuSeconds: number
  sampled: number
}

export function summarizePiProcesses(snapshot: PiProcessSnapshot): PiProcessTotals {
  const sampled = snapshot.processes.filter((process) => process.rssBytes !== undefined)
  return {
    live: snapshot.processes.length,
    running: snapshot.processes.filter((process) => process.status === 'running').length,
    switching: snapshot.processes.filter((process) => process.switching).length,
    unattached: snapshot.children.filter((child) => child.kind === 'unattached').length,
    isolated: snapshot.children.filter((child) => child.kind === 'isolated').length,
    rssBytes: sampled.reduce((total, process) => total + (process.rssBytes ?? 0), 0),
    unsampled: snapshot.processes.length - sampled.length,
    largest: snapshot.processes.reduce(
      (largest, process) =>
        largest === undefined || (process.rssBytes ?? 0) > (largest.rssBytes ?? 0)
          ? process
          : largest,
      undefined as PiProcessRecord | undefined,
    ),
    cpuSeconds: snapshot.processes.reduce((total, process) => total + (process.cpuSeconds ?? 0), 0),
    sampled: sampled.length,
  }
}

/** Workspaces holding at least one Pi process, heaviest first. */
export function workspaceGroups(snapshot: PiProcessSnapshot): Array<{
  cwd: string
  processes: PiProcessRecord[]
}> {
  const groups = new Map<string, PiProcessRecord[]>()
  for (const process of snapshot.processes) {
    const existing = groups.get(process.cwd)
    if (existing) existing.push(process)
    else groups.set(process.cwd, [process])
  }
  return [...groups.entries()]
    .map(([cwd, processes]) => ({
      cwd,
      processes: [...processes].sort(
        (left, right) =>
          (right.rssBytes ?? 0) - (left.rssBytes ?? 0)
          || right.startedAt - left.startedAt,
      ),
    }))
    .sort((left, right) => right.cwd.localeCompare(left.cwd))
}

/** Maps a manager session status onto the state vocabulary the debug panels share. */
export function piProcessState(process: PiProcessRecord): string {
  if (process.switching) return 'switching'
  return process.status === 'exited' ? 'stopped' : process.status
}

export function piProcessMeta(process: PiProcessRecord, now: number): string {
  const parts = [
    process.switching ? 'switching' : process.status,
    `PID ${process.pid || '—'}`,
    `up ${formatUptime(now - process.startedAt)}`,
  ]
  if (process.switches > 0) parts.push(`reused ${process.switches}×`)
  if (process.idleSince !== undefined && !process.switching) {
    parts.push(`idle ${formatUptime(now - process.idleSince)}`)
  }
  return parts.join(' · ')
}

/**
 * Whether the pool may move another session onto this process. It restates the manager's rule in
 * [MANAGER-LIFECYCLE.md](/docs/MANAGER-LIFECYCLE.md#pi-process-allocation) so the panel can say why
 * a workspace has more than three processes.
 */
export function poolNote(process: PiProcessRecord, now: number): string {
  if (process.status === 'exited') return 'process exited'
  if (process.switching) return 'switching a session in'
  if (process.status === 'running') return 'busy: running agent'
  if (process.inFlightRequests > 0) return `busy: ${process.inFlightRequests} RPC in flight`
  if (process.pendingUiRequests > 0) return `busy: ${process.pendingUiRequests} pending UI`
  if (process.bufferedEvents > 0) return `busy: ${process.bufferedEvents} buffered events`
  if (process.idleSince === undefined) return 'not idle yet'
  const idleMs = now - process.idleSince
  if (idleMs < idleReuseAfterMs) {
    return `idle ${formatUptime(idleMs)} of ${formatUptime(idleReuseAfterMs)}`
  }
  return 'reusable by the pool'
}

export function childState(child: PiChildRecord): string {
  return child.kind === 'unattached' ? 'failed' : 'stopped'
}

export function childMeta(child: PiChildRecord, now: number): string {
  return `${child.kind} · PID ${child.pid} · up ${formatUptime(now - child.startedAt)}`
}

/** The commands this process's sessions paid for, slowest call first. */
export function rpcRows(process: PiProcessRecord): PiProcessRpcTotals[] {
  return [...process.rpcTotals].sort((left, right) => right.maxMs - left.maxMs)
}

export function slowestRpc(process: PiProcessRecord): PiProcessRpcTotals | undefined {
  return rpcRows(process)[0]
}

export function sessionFileName(sessionPath: string | undefined): string {
  if (!sessionPath) return '—'
  return sessionPath.split(/[\\/]/).filter(Boolean).at(-1) ?? sessionPath
}
