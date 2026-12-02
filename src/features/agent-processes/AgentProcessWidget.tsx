import { useCallback, useState } from 'react'
import type { AgentProcessKillResult, AgentProcessScan } from '../../../shared/types.ts'
import { killAgentProcessTree, scanAgentProcesses } from '../../api.ts'
import {
  DebugGroup,
  DebugItem,
  DebugList,
  DebugMetrics,
  DebugSubheading,
  DebugSummary,
  DebugValue,
} from '../debug/DebugPanel.tsx'
import { useCopyFeedback } from '../debug/useCopyFeedback.ts'
import {
  budgetTone,
  formatBytes,
  formatClockTime,
  formatCpuTime,
  formatDuration,
  formatUptime,
  plural,
} from '../debug/format.ts'
import { WidgetLayout } from '../right-sidebar/WidgetLayout.tsx'
import {
  type AgentProcessTree,
  busyCpuPercent,
  displayCommand,
  formatCpuPercent,
  groupAgentProcesses,
  spinningCpuPercent,
  summarizeAgentProcesses,
  treeState,
  withoutProcesses,
} from './agent-process-groups.ts'

/** Mirrors the backend's SIGTERM grace so the confirmation states what will happen. */
const terminateGraceSeconds = 3

/**
 * Lists the processes Pi sessions launched — commands still running and leftovers adopted by a
 * reaper — with their memory and current CPU, grouped by session and process tree. The OS process
 * table is read only when the user presses Scan; the result stays as read until the next scan.
 */
export function AgentProcessWidget() {
  const [scan, setScan] = useState<AgentProcessScan | null>(null)
  const [scanning, setScanning] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const { copiedKey, copy, copyError } = useCopyFeedback()

  const runScan = useCallback(async (): Promise<void> => {
    setScanning(true)
    setError(null)
    setNotice(null)
    try {
      setScan(await scanAgentProcesses('agent-processes:scan'))
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not scan for agent processes.')
    } finally {
      setScanning(false)
    }
  }, [])

  const killTree = useCallback(async (tree: AgentProcessTree): Promise<AgentProcessKillResult> => {
    const result = await killAgentProcessTree(tree.root.pid, tree.root.startTicks)
    // The rows that ended are removed from the scan as read; nothing is rescanned implicitly.
    setScan((current) => current && withoutProcesses(current, result.ended))
    setNotice(
      `Ended ${plural(result.ended.length, 'process', 'processes')} from ${
        displayCommand(tree.root)
      }.`,
    )
    return result
  }, [])

  const groups = scan ? groupAgentProcesses(scan) : []
  const totals = scan ? summarizeAgentProcesses(groups) : null
  const now = scan?.sampledAt ?? Date.now()

  return (
    <WidgetLayout
      header={
        <>
          <div>
            <strong>Agent processes</strong>
            <span aria-live='polite'>
              {scanning
                ? 'Scanning the process table…'
                : scan && totals
                ? `${plural(totals.processes, 'process', 'processes')} · ${
                  formatBytes(totals.rssBytes)
                } · scanned ${formatClockTime(scan.sampledAt)}`
                : 'Not scanned yet'}
            </span>
          </div>
          <div className='debug-header-tools'>
            <button
              className='agent-process-scan'
              disabled={scanning}
              onClick={() => void runScan()}
              type='button'
            >
              {scanning ? 'Scanning…' : 'Scan'}
            </button>
          </div>
        </>
      }
    >
      <div aria-busy={scanning} className='debug-content'>
        {error && <p className='debug-error' role='alert'>{error}</p>}
        {copyError && <p className='debug-error' role='alert'>{copyError}</p>}
        {notice && <p className='debug-empty' role='status'>{notice}</p>}
        {!scan
          ? (
            <p className='debug-empty'>
              Scan reads the OS process table once and lists every process whose environment carries
              the session marker Pi’s bash tool sets (PI_SESSION_FILE or PI_SESSION_ID): commands
              still running and leftovers that kept running in the background. Nothing is read until
              you press Scan.
            </p>
          )
          : (
            <>
              {scan.sampleError && <p className='debug-warning'>{scan.sampleError}</p>}
              {totals && (
                <DebugSummary
                  cells={[
                    {
                      label: 'Processes',
                      title: `${plural(totals.trees, 'process tree')} in ${
                        plural(totals.sessions, 'session')
                      }`,
                      value: `${totals.processes} in ${plural(totals.trees, 'tree')}`,
                    },
                    {
                      label: 'Total memory',
                      title: 'Sum of resident memory over every listed process',
                      value: formatBytes(totals.rssBytes),
                    },
                    {
                      label: 'CPU now',
                      title: `Share of one core over a ${
                        formatDuration(scan.cpuWindowMs)
                      } sample, summed over every listed process`,
                      tone: budgetTone(totals.cpuPercent, busyCpuPercent, spinningCpuPercent),
                      value: formatCpuPercent(totals.cpuPercent),
                    },
                    {
                      label: 'Orphaned trees',
                      title:
                        'Trees whose launching command has exited; init or a subreaper adopted them',
                      tone: totals.orphanedTrees > 0 ? 'debug-near' : '',
                      value: String(totals.orphanedTrees),
                    },
                  ]}
                />
              )}
              {groups.length === 0
                ? (
                  !scan.sampleError && (
                    <p className='debug-empty'>
                      No running process carries a Pi session marker.
                    </p>
                  )
                )
                : groups.map((group) => (
                  <DebugGroup
                    badge={group.processCount}
                    key={group.key}
                    path={group.cwd ?? group.sessionFile ?? group.sessionId ?? ''}
                    title={group.title}
                  >
                    <div className='debug-items'>
                      {group.trees.map((tree) => (
                        <AgentProcessTreeDetails
                          copiedKey={copiedKey}
                          key={`${tree.root.pid}-${tree.root.startTicks}`}
                          now={now}
                          onCopy={copy}
                          onKill={() => killTree(tree)}
                          tree={tree}
                        />
                      ))}
                    </div>
                  </DebugGroup>
                ))}
              <p className='debug-empty'>
                Scan took {formatDuration(scan.durationMs)}, including the{' '}
                {formatDuration(scan.cpuWindowMs)} CPU sample.
              </p>
            </>
          )}
      </div>
    </WidgetLayout>
  )
}

function AgentProcessTreeDetails({ copiedKey, now, onCopy, onKill, tree }: {
  copiedKey: string | null
  now: number
  onCopy: (key: string, value: string | undefined) => void
  onKill: () => Promise<AgentProcessKillResult>
  tree: AgentProcessTree
}) {
  const [confirming, setConfirming] = useState(false)
  const [killing, setKilling] = useState(false)
  const [killError, setKillError] = useState<string | null>(null)
  const { root } = tree
  const key = `${root.pid}-${root.startTicks}`
  const count = tree.members.length

  const kill = async (): Promise<void> => {
    setKilling(true)
    setKillError(null)
    try {
      const result = await onKill()
      if (result.survived.length > 0) {
        setKillError(
          `${plural(result.survived.length, 'process', 'processes')} survived SIGKILL: ${
            result.survived.join(', ')
          }.`,
        )
      }
    } catch (cause) {
      setKillError(cause instanceof Error ? cause.message : 'Could not kill the process tree.')
    } finally {
      setKilling(false)
      setConfirming(false)
    }
  }

  return (
    <DebugItem
      meta={`pid ${root.pid} · ${plural(count, 'process', 'processes')} · up ${
        formatUptime(now - root.startedAt)
      }`}
      metric={formatBytes(tree.rssBytes)}
      metricHint={`CPU now ${formatCpuPercent(tree.cpuPercent)} · CPU total ${
        formatCpuTime(tree.cpuSeconds)
      }`}
      state={treeState(tree)}
      tag={tree.orphaned ? { label: 'orphaned', tone: 'warn' } : undefined}
      title={displayCommand(root)}
    >
      <DebugMetrics
        items={[
          { label: 'Memory', value: formatBytes(tree.rssBytes) },
          {
            label: 'CPU now',
            title: 'Share of one core during the scan’s CPU sample',
            tone: budgetTone(tree.cpuPercent, busyCpuPercent, spinningCpuPercent),
            value: formatCpuPercent(tree.cpuPercent),
          },
          {
            label: 'CPU total',
            title: 'Cumulative user plus system time since each process started',
            value: formatCpuTime(tree.cpuSeconds),
          },
          { label: 'Uptime', value: formatUptime(now - root.startedAt) },
          {
            label: 'Parent',
            title: tree.orphaned
              ? 'The command that started this tree has exited; a reaper adopted it'
              : 'The process that started this tree is still running',
            value: `${root.parentName ?? 'unknown'} (${root.parentPid})`,
          },
        ]}
      />
      <DebugSubheading badge={count} text='Processes' />
      <DebugList
        items={tree.members.map(({ depth, record }) => ({
          key: String(record.pid),
          meta: displayCommand(record),
          title: `${'\u00a0\u00a0'.repeat(Math.max(0, depth - 1))}${
            depth > 0 ? '└ ' : ''
          }${record.name} · ${record.pid}`,
          tone: budgetTone(record.cpuPercent ?? 0, busyCpuPercent, spinningCpuPercent),
          value: `${record.rssBytes === undefined ? '—' : formatBytes(record.rssBytes)} · ${
            formatCpuPercent(record.cpuPercent)
          }`,
        }))}
      />
      {killError && <p className='debug-error' role='alert'>{killError}</p>}
      {confirming && (
        <p className='debug-warning'>
          Sends SIGTERM to{' '}
          {plural(count, 'process', 'processes')}, then SIGKILL to any still running after{' '}
          {terminateGraceSeconds} s.
        </p>
      )}
      <div className={`debug-actions agent-process-actions${confirming ? '' : ' single'}`}>
        {confirming
          ? (
            <>
              <button
                className='danger'
                disabled={killing}
                onClick={() => void kill()}
                type='button'
              >
                {killing ? 'Killing…' : 'Confirm kill'}
              </button>
              <button disabled={killing} onClick={() => setConfirming(false)} type='button'>
                Cancel
              </button>
            </>
          )
          : (
            <button className='danger' onClick={() => setConfirming(true)} type='button'>
              {count === 1 ? 'Kill process' : `Kill ${count} processes`}
            </button>
          )}
      </div>
      <div className='debug-values'>
        <DebugValue
          copied={copiedKey === `command-${key}`}
          label='Command'
          onCopy={() => onCopy(`command-${key}`, root.command)}
          value={root.command}
        />
        <DebugValue
          copied={copiedKey === `cwd-${key}`}
          label='Directory'
          onCopy={() => onCopy(`cwd-${key}`, root.cwd)}
          value={root.cwd}
        />
        <DebugValue
          copied={copiedKey === `session-${key}`}
          label='Session'
          onCopy={() => onCopy(`session-${key}`, root.sessionFile ?? root.sessionId)}
          value={root.sessionFile ?? root.sessionId}
        />
      </div>
    </DebugItem>
  )
}
