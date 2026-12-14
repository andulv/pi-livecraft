import { useEffect, useState } from 'react'
import type {
  AgentProcessKillResult,
  LivecraftProcessRecord,
  ManagerRuntimeStatus,
  PiChildRecord,
} from '../../../shared/types.ts'
import { restartManager } from '../../api.ts'
import {
  DebugItem,
  DebugList,
  DebugMetrics,
  DebugSubheading,
  DebugTable,
  DebugValue,
} from '../debug/DebugPanel.tsx'
import {
  budgetTone,
  formatBytes,
  formatCpuTime,
  formatDuration,
  formatUptime,
  plural,
} from '../debug/format.ts'
import {
  type AgentProcessTree,
  busyCpuPercent,
  displayCommand,
  formatCpuPercent,
  spinningCpuPercent,
} from './agent-process-groups.ts'
import {
  childMeta,
  childState,
  livecraftCwdNote,
  livecraftMeta,
  livecraftRoleLabel,
  livecraftRoleNotes,
  livecraftState,
  livecraftTag,
  piProcessMeta,
  piProcessState,
  poolNote,
  processRssNearBytes,
  processRssOverBytes,
  rpcRows,
  sessionFileName,
  slowestRpc,
  slowRpcMs,
  verySlowRpcMs,
} from './pi-process-rows.ts'
import type { LivecraftGroup, ProcessSessionGroup } from './process-tree.ts'

/** Mirrors the backend's SIGTERM grace so the confirmation states what will happen. */
const terminateGraceSeconds = 3

type CopyHandler = (key: string, value: string | undefined) => void

/**
 * One Pi session: the manager-owned Pi process, the processes that session launched, or the
 * leftovers that outlived it. The row leads with the memory the whole session holds, because that
 * is what makes a workspace heavy.
 */
export function SessionProcessItem({
  closing,
  copiedKey,
  now,
  onClose,
  onCopy,
  onEndProcesses,
  onKillTree,
  scanned,
  session,
}: {
  closing: boolean
  copiedKey: string | null
  /** False until the first OS scan of the panel run, when an empty list proves nothing. */
  scanned: boolean
  now: number
  onClose: () => void
  onCopy: CopyHandler
  /** Ends every process the session holds (scope members and marked processes), except its Pi process. */
  onEndProcesses: () => Promise<AgentProcessKillResult>
  onKillTree: (tree: AgentProcessTree) => Promise<AgentProcessKillResult>
  session: ProcessSessionGroup
}) {
  const process = session.piProcess
  const rows = process ? rpcRows(process) : []
  const slowest = process ? slowestRpc(process) : undefined
  const idleSince = process?.idleSince === undefined ? null : now - process.idleSince
  const orphaned = session.trees.filter((tree) => tree.orphaned).length
  return (
    <DebugItem
      current={false}
      meta={sessionMeta(session, now)}
      metric={session.rssBytes === 0 ? '—' : formatBytes(session.rssBytes)}
      metricHint={`CPU now ${formatCpuPercent(session.cpuPercent)} · CPU total ${
        formatCpuTime(
          session.cpuSeconds,
        )
      }`}
      state={sessionState(session)}
      tag={sessionTag(session, orphaned)}
      title={session.title}
    >
      {process
        ? (
          <DebugMetrics
            items={[
              { label: 'Pi process', value: poolNote(process, now) },
              {
                label: 'CPU now',
                title: 'Share of one core between the last two polls',
                tone: budgetTone(
                  session.piCpuPercent ?? 0,
                  busyCpuPercent,
                  spinningCpuPercent,
                ),
                value: session.piCpuPercent === undefined
                  ? 'needs a second poll'
                  : formatCpuPercent(session.piCpuPercent),
              },
              {
                label: 'Memory',
                tone: process.rssBytes === undefined
                  ? ''
                  : budgetTone(
                    process.rssBytes,
                    processRssNearBytes,
                    processRssOverBytes,
                  ),
                value: process.rssBytes === undefined
                  ? '—'
                  : formatBytes(process.rssBytes),
              },
              {
                label: 'CPU used',
                value: formatCpuTime(process.cpuSeconds ?? 0),
              },
              { label: 'RPC in flight', value: String(process.inFlightRequests) },
              {
                label: 'Pending UI requests',
                value: String(process.pendingUiRequests),
              },
              { label: 'Buffered events', value: String(process.bufferedEvents) },
              {
                label: 'Idle for',
                value: idleSince === null ? '—' : formatDuration(idleSince),
                title:
                  'How long this process has had no session work; the pool reassigns only long-idle ones',
              },
              {
                label: 'Session switches',
                value: String(process.switches),
                title: 'Times another session was moved onto this process',
              },
              {
                label: 'Calls',
                value: String(rows.reduce((total, row) => total + row.count, 0)),
                title: 'Pi RPC calls answered by this process since it started',
              },
              {
                label: 'Slowest call',
                tone: slowest === undefined
                  ? ''
                  : budgetTone(slowest.maxMs, slowRpcMs, verySlowRpcMs),
                value: slowest === undefined
                  ? '—'
                  : `${slowest.command} ${formatDuration(slowest.maxMs)}`,
              },
            ]}
          />
        )
        : (
          <DebugMetrics
            items={[
              {
                label: 'Pi process',
                title:
                  'The session has no live pi --mode rpc process; only what its commands started is left',
                value: 'none — leftover processes',
              },
              {
                label: 'Subprocesses',
                value: `${plural(session.subprocessCount, 'process', 'processes')} in ${
                  plural(
                    session.trees.length,
                    'tree',
                  )
                }`,
              },
              {
                label: 'CPU now',
                tone: budgetTone(
                  session.cpuPercent,
                  busyCpuPercent,
                  spinningCpuPercent,
                ),
                value: formatCpuPercent(session.cpuPercent),
              },
              { label: 'CPU used', value: formatCpuTime(session.cpuSeconds) },
            ]}
          />
        )}
      {rows.length > 0 && (
        <>
          <DebugSubheading badge={rows.length} text='Pi RPC calls by command' />
          <DebugTable
            columns={['Command', 'Calls', 'Avg', 'Max']}
            rows={rows.map((row) => [
              { value: row.command },
              { value: String(row.count) },
              { value: formatDuration(row.totalMs / row.count) },
              {
                tone: budgetTone(row.maxMs, slowRpcMs, verySlowRpcMs),
                value: formatDuration(row.maxMs),
              },
            ])}
          />
        </>
      )}
      <DebugSubheading badge={session.subprocessCount} text='Subprocesses' />
      {session.trees.length > 0
        ? (
          session.trees.map((tree) => (
            <AgentTreeRows
              key={`${tree.root.pid}-${tree.root.startTicks}`}
              now={now}
              onKill={() => onKillTree(tree)}
              tree={tree}
            />
          ))
        )
        : (
          <p className='debug-empty'>
            {scanned
              ? 'No running process carries this session’s marker.'
              : 'Subprocesses are listed after the first scan.'}
          </p>
        )}
      <SessionProcessActions
        closing={closing}
        closeDisabled={!process || process.status === 'exited'}
        processCount={session.sessionId ? session.subprocessCount : 0}
        onClose={onClose}
        onEnd={onEndProcesses}
      />
      <div className='debug-values'>
        <DebugValue
          copied={copiedKey === `session-${session.key}`}
          label='Session id'
          onCopy={() => onCopy(`session-${session.key}`, session.sessionId)}
          value={session.sessionId}
        />
        <DebugValue
          copied={copiedKey === `file-${session.key}`}
          label='Session file'
          onCopy={() => onCopy(`file-${session.key}`, session.sessionFile)}
          value={sessionFileName(session.sessionFile)}
        />
      </div>
    </DebugItem>
  )
}

/**
 * The two ways a session's processes end here: the Pi process itself (close), or everything
 * the session holds while the Pi process keeps running. The second asks for
 * confirmation like a tree kill and reports what survived.
 */
function SessionProcessActions({
  closing,
  closeDisabled,
  processCount,
  onClose,
  onEnd,
}: {
  closing: boolean
  closeDisabled: boolean
  /** Processes the scan attributes to the session; ending is pointless without any. */
  processCount: number
  onClose: () => void
  onEnd: () => Promise<AgentProcessKillResult>
}) {
  const [confirming, setConfirming] = useState(false)
  const [ending, setEnding] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const end = async (): Promise<void> => {
    setEnding(true)
    setError(null)
    try {
      const result = await onEnd()
      if (result.survived.length > 0) {
        setError(
          `${plural(result.survived.length, 'process', 'processes')} survived SIGKILL: ${
            result.survived.join(', ')
          }.`,
        )
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not end the processes.')
    } finally {
      setEnding(false)
      setConfirming(false)
    }
  }

  return (
    <>
      <div className='debug-actions process-item-actions'>
        {confirming && (
          <button disabled={ending} onClick={() => setConfirming(false)} type='button'>
            Cancel
          </button>
        )}
        <button
          className='danger'
          disabled={closing || ending || processCount === 0}
          onClick={() => (confirming ? void end() : setConfirming(true))}
          title='End every process this session started; the Pi process stays'
          type='button'
        >
          {ending ? 'Ending…' : confirming ? 'Confirm end' : 'End processes'}
        </button>
        <button
          className='danger'
          disabled={closing || closeDisabled}
          onClick={onClose}
          type='button'
        >
          {closing ? 'Closing…' : 'Close Pi process'}
        </button>
      </div>
      {confirming && (
        <p className='debug-warning'>
          Sends SIGTERM to every process this session started and what those started, then SIGKILL
          to any still running after {terminateGraceSeconds}{' '}
          s. The Pi process and Livecraft’s own processes stay; a process that cleared its
          environment outside the session’s scope is not found.
        </p>
      )}
      {error && (
        <p className='debug-error' role='alert'>
          {error}
        </p>
      )}
    </>
  )
}

/** One launched tree: its members nested, and one kill that ends the whole tree. */
function AgentTreeRows({
  now,
  onKill,
  tree,
}: {
  now: number
  onKill: () => Promise<AgentProcessKillResult>
  tree: AgentProcessTree
}) {
  const [confirming, setConfirming] = useState(false)
  const [killing, setKilling] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const count = tree.members.length

  const kill = async (): Promise<void> => {
    setKilling(true)
    setError(null)
    try {
      const result = await onKill()
      if (result.survived.length > 0) {
        setError(
          `${plural(result.survived.length, 'process', 'processes')} survived SIGKILL: ${
            result.survived.join(
              ', ',
            )
          }.`,
        )
      }
    } catch (cause) {
      setError(
        cause instanceof Error
          ? cause.message
          : 'Could not kill the process tree.',
      )
    } finally {
      setKilling(false)
      setConfirming(false)
    }
  }

  return (
    <>
      <DebugList
        items={tree.members.map(({ depth, record }) => ({
          actions: depth === 0
            ? (
              <>
                {confirming && (
                  <button
                    disabled={killing}
                    onClick={() => setConfirming(false)}
                    type='button'
                  >
                    Cancel
                  </button>
                )}
                <button
                  className='danger'
                  disabled={killing}
                  onClick={() => confirming ? void kill() : setConfirming(true)}
                  type='button'
                >
                  {killing
                    ? 'Killing…'
                    : confirming
                    ? 'Confirm kill'
                    : count === 1
                    ? 'Kill process'
                    : `Kill ${count}`}
                </button>
              </>
            )
            : undefined,
          key: String(record.pid),
          meta: `${displayCommand(record)} · up ${formatUptime(now - record.startedAt)}${
            depth === 0 && tree.orphaned ? ' · orphaned' : ''
          }`,
          title: `${'\u00a0\u00a0'.repeat(Math.max(0, depth - 1))}${
            depth > 0 ? '└ ' : ''
          }${record.name} · ${record.pid}`,
          tone: budgetTone(
            record.cpuPercent ?? 0,
            busyCpuPercent,
            spinningCpuPercent,
          ),
          value: `${record.rssBytes === undefined ? '—' : formatBytes(record.rssBytes)} · ${
            formatCpuPercent(
              record.cpuPercent,
            )
          }`,
        }))}
      />
      {confirming && (
        <p className='debug-warning'>
          Sends SIGTERM to {plural(count, 'process', 'processes')}
          {tree.orphaned ? ', a tree no command is waiting for' : ''}, then SIGKILL to any still
          running after {terminateGraceSeconds} s.
        </p>
      )}
      {error && (
        <p className='debug-error' role='alert'>
          {error}
        </p>
      )}
    </>
  )
}

/**
 * Livecraft's own runtime, in one collapsible section above the filter. It is measured exactly like
 * the rows below so the two can be compared, but it never joins them: these are the processes that
 * answer the queries, not the ones being queried.
 */
export function LivecraftRuntimeSection({ copiedKey, group, managerRuntime, now, onCopy }: {
  copiedKey: string | null
  group: LivecraftGroup
  managerRuntime: ManagerRuntimeStatus | null
  now: number
  onCopy: CopyHandler
}) {
  const [requesting, setRequesting] = useState(false)
  const [restartError, setRestartError] = useState<string | null>(null)
  useEffect(() => {
    if (managerRuntime?.state !== 'stale') setRequesting(false)
  }, [managerRuntime?.state])
  const restarting = requesting || managerRuntime?.state === 'restarting'

  /** Keeps the action disabled through the HTTP acknowledgement and reports request errors. */
  async function restart(): Promise<void> {
    setRestartError(null)
    setRequesting(true)
    try {
      await restartManager()
    } catch (cause) {
      setRequesting(false)
      setRestartError(cause instanceof Error ? cause.message : String(cause))
    }
  }

  return (
    <DebugItem
      current={false}
      meta={`${plural(group.records.length, 'process', 'processes')} · ${
        formatCpuTime(group.cpuSeconds)
      } CPU · measured read only`}
      metric={group.rssBytes === 0 ? '—' : formatBytes(group.rssBytes)}
      metricHint='Manager, supervisor, backend, watcher, and dev server of this checkout, measured like the rows below'
      state={managerRuntime?.state === 'disconnected' ? 'failed' : 'live'}
      tag={managerRuntimeTag(managerRuntime)}
      title='Livecraft runtime'
    >
      <p className='debug-empty'>
        What this application holds open itself. It stays out of the counts and the process list
        below, and no process here is signaled from this panel: the only action is the guarded
        manager restart, which the manager itself refuses while any Pi process is active.
      </p>
      {managerRuntime?.canRestart || restarting
        ? (
          <div className='debug-actions process-item-actions'>
            <button
              aria-busy={restarting}
              disabled={restarting}
              onClick={() => void restart()}
              title='Ask the manager to replace itself once no Pi process holds work; idle sessions close and reopen from history'
              type='button'
            >
              {restarting ? 'Restarting…' : 'Restart manager'}
            </button>
          </div>
        )
        : null}
      {restartError ? <p className='debug-warning'>Restart failed: {restartError}</p> : null}
      <div className='debug-items'>
        {group.records.map((record) => (
          <LivecraftProcessItem
            copiedKey={copiedKey}
            key={record.pid}
            now={now}
            onCopy={onCopy}
            record={record}
            status={managerRuntime}
          />
        ))}
      </div>
    </DebugItem>
  )
}

/** The manager runtime state the backend publishes, in the tags the rest of the panel uses. */
function managerRuntimeTag(
  status: ManagerRuntimeStatus | null,
): { label: string; tone: string } | undefined {
  if (!status) return undefined
  if (status.state === 'stale') return { label: 'stale revision', tone: 'warn' }
  if (status.state === 'restarting') return { label: 'restarting', tone: 'warn' }
  if (status.state === 'disconnected') return { label: 'no connection', tone: 'danger' }
  return undefined
}

export function LivecraftProcessItem({
  copiedKey,
  now,
  onCopy,
  record,
  status,
}: {
  copiedKey: string | null
  now: number
  onCopy: CopyHandler
  record: LivecraftProcessRecord
  status: ManagerRuntimeStatus | null
}) {
  return (
    <DebugItem
      current={false}
      meta={livecraftMeta(record, now)}
      metric={record.rssBytes === undefined ? '—' : formatBytes(record.rssBytes)}
      metricHint={record.cpuSeconds === undefined
        ? 'Memory and CPU unavailable for this pid'
        : `CPU ${formatCpuTime(record.cpuSeconds)}`}
      state={livecraftState(record, status)}
      tag={livecraftTag(record, status)}
      title={livecraftRoleLabel(record.role)}
    >
      <DebugMetrics
        items={[
          { label: 'Responsibility', value: livecraftRoleNotes[record.role] },
          {
            label: 'Runtime state',
            value: record.role === 'manager'
              ? (status?.state ?? 'unknown')
              : 'running',
            title: record.role === 'manager'
              ? 'The manager runtime state the backend publishes; a stale revision waits for the guarded restart'
              : 'Discovered in the OS process table, not reported by the process itself',
          },
          { label: 'Process tree', value: livecraftCwdNote(record) },
          {
            label: 'Uptime',
            value: formatDuration(now - record.startedAt),
            title: 'Measured from the kernel start time, so it does not reset with a poll',
          },
          {
            label: 'CPU used',
            value: record.cpuSeconds === undefined
              ? '—'
              : formatCpuTime(record.cpuSeconds),
          },
        ]}
      />
      <p className='debug-empty'>
        Read only: this panel never signals Livecraft processes.
      </p>
      <div className='debug-values'>
        <DebugValue
          copied={copiedKey === `livecraft-exe-${record.pid}`}
          label='Executable'
          onCopy={() => onCopy(`livecraft-exe-${record.pid}`, record.executable)}
          value={record.executable || '—'}
        />
        <DebugValue
          copied={copiedKey === `livecraft-entry-${record.pid}`}
          label='Entry'
          onCopy={() => onCopy(`livecraft-entry-${record.pid}`, record.entry)}
          value={record.entry}
        />
        <DebugValue
          copied={copiedKey === `livecraft-cwd-${record.pid}`}
          label='Working directory'
          onCopy={() => onCopy(`livecraft-cwd-${record.pid}`, record.cwd)}
          value={record.cwd}
        />
      </div>
    </DebugItem>
  )
}

export function PiChildItem({
  child,
  copiedKey,
  now,
  onCopy,
}: {
  child: PiChildRecord
  copiedKey: string | null
  now: number
  onCopy: CopyHandler
}) {
  const unattached = child.kind === 'unattached'
  return (
    <DebugItem
      meta={childMeta(child, now)}
      metric={child.rssBytes === undefined ? '—' : formatBytes(child.rssBytes)}
      metricHint={child.cpuSeconds === undefined
        ? 'Memory and CPU unavailable for this pid'
        : `CPU ${formatCpuTime(child.cpuSeconds)}`}
      state={childState(child)}
      tag={unattached
        ? { label: 'leak?', tone: 'danger' }
        : { label: 'transient', tone: 'warn' }}
      title={`PID ${child.pid}`}
    >
      {unattached
        ? (
          <p className='debug-warning'>
            The manager spawned this Pi process for a session that no longer claims it. It holds
            memory until the manager closes it or the guarded restart runs.
          </p>
        )
        : (
          <p className='debug-empty'>
            An isolated prompt process, expected while a prompt improvement runs.
          </p>
        )}
      <div className='debug-values'>
        <DebugValue
          copied={copiedKey === `child-cwd-${child.pid}`}
          label='Working directory'
          onCopy={() => onCopy(`child-cwd-${child.pid}`, child.cwd)}
          value={child.cwd}
        />
      </div>
    </DebugItem>
  )
}

function sessionMeta(session: ProcessSessionGroup, now: number): string {
  const parts: string[] = []
  if (session.piProcess) parts.push(piProcessMeta(session.piProcess, now))
  else parts.push('no Pi process')
  parts.push(
    `${plural(session.subprocessCount, 'subprocess', 'subprocesses')}${
      session.subprocessRssBytes > 0
        ? ` · ${formatBytes(session.subprocessRssBytes)}`
        : ''
    }`,
  )
  return parts.filter(Boolean).join(' · ')
}

function sessionState(session: ProcessSessionGroup): string {
  if (session.piProcess) return piProcessState(session.piProcess)
  return session.trees.some((tree) => tree.cpuPercent >= busyCpuPercent)
    ? 'running'
    : 'stopped'
}

function sessionTag(
  session: ProcessSessionGroup,
  orphaned: number,
): { label: string; tone: string } | undefined {
  if (!session.piProcess && session.subprocessCount > 0) {
    return { label: 'leftover', tone: 'warn' }
  }
  if (session.piProcess?.status === 'exited')
    return { label: 'exited', tone: 'warn' }
  if (orphaned > 0) return { label: `${orphaned} orphaned`, tone: 'warn' }
  return undefined
}
