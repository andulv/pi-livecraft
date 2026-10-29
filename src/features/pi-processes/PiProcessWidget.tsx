import { useCallback, useState } from 'react'
import type {
  LivecraftProcessRecord,
  ManagerRuntimeStatus,
  PiChildRecord,
  PiProcessRecord,
} from '../../../shared/types.ts'
import { closeSession, getPiProcessSnapshot } from '../../api.ts'
import {
  DebugGroup,
  DebugHeader,
  DebugItem,
  DebugMetrics,
  DebugSubheading,
  DebugSummary,
  DebugTable,
  DebugValue,
} from '../debug/DebugPanel.tsx'
import { useCopyFeedback } from '../debug/useCopyFeedback.ts'
import { useDebugSnapshot } from '../debug/useDebugSnapshot.ts'
import { budgetTone, formatBytes, formatCpuTime, formatDuration } from '../debug/format.ts'
import { WidgetLayout } from '../right-sidebar/WidgetLayout.tsx'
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
  processRssNearBytes,
  processRssOverBytes,
  poolNote,
  rpcRows,
  sessionFileName,
  slowRpcMs,
  slowestRpc,
  summarizePiProcesses,
  verySlowRpcMs,
  workspaceGroups,
} from './pi-process-summary.ts'
import './pi-processes.css'

const pollIntervalMs = 5_000

/**
 * Lists every Pi `--mode rpc` process the manager owns, what it costs in memory and CPU, and what
 * Pi RPC calls its sessions paid for, plus Livecraft's own processes for comparison. The manager
 * reports the Pi processes; the backend adds OS counters and discovers its own family; nothing
 * here can start or stop a process beyond asking the manager to close one session.
 */
export function PiProcessWidget({ workspacePath }: { workspacePath: string }) {
  const {
    data: snapshot,
    error,
    paused,
    refresh,
    refreshing,
    sampledAt,
    setPaused,
  } = useDebugSnapshot(getPiProcessSnapshot, {
    errorMessage: 'Could not read Pi process diagnostics.',
    intervalMs: pollIntervalMs,
  })
  const [closing, setClosing] = useState<string | null>(null)
  const [actionError, setActionError] = useState<string | null>(null)
  const { copiedKey, copy, copyError } = useCopyFeedback()
  // Uptimes are measured against the poll, not against each render, so the numbers stay still.
  const now = snapshot?.sampledAt ?? Date.now()

  const closeProcess = useCallback(async (process: PiProcessRecord): Promise<void> => {
    setClosing(process.sessionId)
    setActionError(null)
    try {
      await closeSession(process.sessionId)
    } catch (cause) {
      setActionError(cause instanceof Error ? cause.message : 'Could not close the process.')
    } finally {
      setClosing(null)
      await refresh(true)
    }
  }, [refresh])

  const totals = snapshot ? summarizePiProcesses(snapshot) : null
  const groups = snapshot ? workspaceGroups(snapshot) : []
  const children = snapshot?.children ?? []
  const livecraft = snapshot?.livecraft ?? []
  const managerRuntime = snapshot?.managerRuntime ?? null

  return (
    <WidgetLayout
      header={
        <DebugHeader
          intervalMs={pollIntervalMs}
          onRefresh={() => void refresh(true)}
          onPauseChange={setPaused}
          paused={paused}
          refreshing={refreshing}
          sampledAt={sampledAt}
          subtitle={totals
            ? `${totals.live} process${
              totals.live === 1 ? '' : 'es'
            } · ${totals.running} running · ${formatBytes(totals.rssBytes)} RSS`
            : 'Reading Pi processes…'}
          title='Pi processes'
        />
      }
    >
      <div aria-busy={refreshing} className='debug-content'>
        {error && <p className='debug-error' role='alert'>{error}</p>}
        {actionError && <p className='debug-error' role='alert'>{actionError}</p>}
        {copyError && <p className='debug-error' role='alert'>{copyError}</p>}
        {!snapshot
          ? !error && <p className='debug-empty'>Reading Pi process diagnostics…</p>
          : snapshot.sampleError && <p className='debug-warning'>{snapshot.sampleError}</p>}
        {totals
          && (
            <DebugSummary
              cells={[
                {
                  label: 'Live processes',
                  title: `Spawned ${snapshot?.spawned ?? 0}, reused ${
                    snapshot?.reused ?? 0
                  }, closed ${snapshot?.closed ?? 0} by this manager run`,
                  value: String(totals.live),
                },
                {
                  label: 'Largest process',
                  title: totals.largest
                    ? `${totals.largest.sessionName}: resident memory. Budget is ${
                      formatBytes(processRssNearBytes)
                    } for a resting process.`
                    : 'No process to measure',
                  tone: totals.largest?.rssBytes === undefined
                    ? ''
                    : budgetTone(totals.largest.rssBytes, processRssNearBytes, processRssOverBytes),
                  value: totals.largest?.rssBytes === undefined
                    ? '—'
                    : formatBytes(totals.largest.rssBytes),
                },
                {
                  label: 'Total memory',
                  title: totals.unsampled > 0
                    ? `Sum over ${totals.sampled} sampled processes; ${totals.unsampled} unsampled`
                    : 'Sum of resident memory over every sampled process',
                  value: formatBytes(totals.rssBytes),
                },
                {
                  label: 'Total CPU',
                  title: 'Cumulative user plus system time since each process started',
                  value: formatCpuTime(totals.cpuSeconds),
                },
                {
                  label: 'Busy now',
                  title: 'Processes running an agent or switching a session in',
                  tone: budgetTone(totals.running + totals.switching, 4, 8),
                  value: `${totals.running} running${
                    totals.switching > 0 ? ` · ${totals.switching} switching` : ''
                  }`,
                },
                {
                  label: 'Without a session',
                  title:
                    'Pi children the manager spawned that no session claims. Isolated prompt processes are expected; unattached ones are leaks.',
                  tone: budgetTone(totals.unattached, 1, 2),
                  value: `${totals.unattached} unattached · ${totals.isolated} isolated`,
                },
              ]}
            />
          )}
        {livecraft.length > 0
          ? (
            <DebugGroup badge={livecraft.length} title='Livecraft processes'>
              <div className='debug-items'>
                {livecraft.map((record) => (
                  <LivecraftProcessDetails
                    copiedKey={copiedKey}
                    key={record.pid}
                    now={now}
                    onCopy={copy}
                    record={record}
                    status={managerRuntime}
                  />
                ))}
              </div>
            </DebugGroup>
          )
          : snapshot && !snapshot.sampleError
            && <p className='debug-empty'>No Livecraft processes were found for this checkout.</p>}
        {groups.length === 0
          ? <p className='debug-empty'>No Pi processes are running.</p>
          : groups.map((group) => (
            <DebugGroup
              badge={group.processes.length}
              current={group.cwd === workspacePath}
              key={group.cwd}
              path={group.cwd}
              title={workspaceName(group.cwd)}
            >
              <div className='debug-items'>
                {group.processes.map((process) => (
                  <PiProcessDetails
                    closing={closing === process.sessionId}
                    copiedKey={copiedKey}
                    key={process.sessionId}
                    now={now}
                    onCopy={copy}
                    onClose={() => void closeProcess(process)}
                    process={process}
                  />
                ))}
              </div>
            </DebugGroup>
          ))}
        {children.length > 0
          && (
            <DebugGroup badge={children.length} title='Pi children without a session'>
              <div className='debug-items'>
                {children.map((child) => (
                  <PiChildDetails
                    child={child}
                    copiedKey={copiedKey}
                    key={child.pid}
                    now={now}
                    onCopy={copy}
                  />
                ))}
              </div>
            </DebugGroup>
          )}
      </div>
    </WidgetLayout>
  )
}

function PiProcessDetails({ closing, copiedKey, now, onCopy, onClose, process }: {
  closing: boolean
  copiedKey: string | null
  now: number
  onCopy: (key: string, value: string | undefined) => void
  onClose: () => void
  process: PiProcessRecord
}) {
  const rows = rpcRows(process)
  const slowest = slowestRpc(process)
  const idleSince = process.idleSince === undefined ? null : now - process.idleSince
  return (
    <DebugItem
      current={false}
      meta={piProcessMeta(process, now)}
      metric={process.rssBytes === undefined ? '—' : formatBytes(process.rssBytes)}
      metricHint={process.cpuSeconds === undefined
        ? 'Memory and CPU unavailable for this pid'
        : `CPU ${formatCpuTime(process.cpuSeconds)}`}
      state={piProcessState(process)}
      tag={process.status === 'exited' ? { label: 'exited', tone: 'warn' } : undefined}
      title={process.sessionName}
    >
      <DebugMetrics
        items={[
          { label: 'State', value: poolNote(process, now) },
          { label: 'Pi RPC in flight', value: String(process.inFlightRequests) },
          { label: 'Pending UI requests', value: String(process.pendingUiRequests) },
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
      <DebugSubheading badge={rows.length} text='Pi RPC calls by command' />
      {rows.length > 0
        ? (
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
        )
        : <p className='debug-empty'>No Pi RPC calls recorded for this process.</p>}
      <div className='debug-actions pi-process-actions'>
        <button
          className='danger'
          disabled={closing || process.status === 'exited'}
          onClick={onClose}
          type='button'
        >
          {closing ? 'Closing…' : 'Close process'}
        </button>
      </div>
      <div className='debug-values'>
        <DebugValue
          copied={copiedKey === `session-${process.pid}`}
          label='Session id'
          onCopy={() => onCopy(`session-${process.pid}`, process.sessionId)}
          value={process.sessionId}
        />
        <DebugValue
          copied={copiedKey === `file-${process.pid}`}
          label='Session file'
          onCopy={() => onCopy(`file-${process.pid}`, process.sessionPath)}
          value={sessionFileName(process.sessionPath)}
        />
      </div>
    </DebugItem>
  )
}

function LivecraftProcessDetails({ copiedKey, now, onCopy, record, status }: {
  copiedKey: string | null
  now: number
  onCopy: (key: string, value: string | undefined) => void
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
            value: record.role === 'manager' ? (status?.state ?? 'unknown') : 'running',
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
      <p className='debug-empty'>Read only: this panel never signals Livecraft processes.</p>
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
      </div>
    </DebugItem>
  )
}

function PiChildDetails({ child, copiedKey, now, onCopy }: {
  child: PiChildRecord
  copiedKey: string | null
  now: number
  onCopy: (key: string, value: string | undefined) => void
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
      tag={unattached ? { label: 'leak?', tone: 'danger' } : { label: 'transient', tone: 'warn' }}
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

function workspaceName(path: string): string {
  return path.split(/[\\/]/).filter(Boolean).at(-1) ?? path
}
