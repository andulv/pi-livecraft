import { useCallback, useState } from 'react'
import type {
  BrowserInstanceDebugSnapshot,
  BrowserSessionState,
  BrowserSystemDebugSnapshot,
} from '../../../shared/types.ts'
import { getBrowserDebugSnapshot, startBrowserSession, stopBrowserSession } from '../../api.ts'
import {
  DebugActions,
  DebugGroup,
  DebugHeader,
  DebugItem,
  DebugList,
  DebugMetrics,
  DebugSubheading,
  DebugSummary,
  DebugValue,
} from '../debug/DebugPanel.tsx'
import { useCopyFeedback } from '../debug/useCopyFeedback.ts'
import { formatBytes, formatCpuTime, formatCount, formatUptime, plural } from '../debug/format.ts'
import { useDebugSnapshot } from '../debug/useDebugSnapshot.ts'
import { WidgetLayout } from '../right-sidebar/WidgetLayout.tsx'
import { primaryBrowserId } from './browser-url.ts'

/**
 * Shorter than the other debug panels because the snapshot only reports what Chrome is doing
 * right now: viewer counts and capture stay current while someone watches the pane.
 */
const pollIntervalMs = 2_000

/** Lists all backend-owned browser instances without joining their frame streams. */
export function BrowserDebugWidget({ onOpenBrowser, workspacePath }: {
  onOpenBrowser: () => void
  workspacePath: string
}) {
  const load = useCallback(
    () => getBrowserDebugSnapshot(workspacePath),
    [workspacePath],
  )
  const {
    data: snapshot,
    error,
    paused,
    refresh,
    refreshing,
    sampledAt,
    setPaused,
  } = useDebugSnapshot(load, {
    errorMessage: 'Could not read browser diagnostics.',
    intervalMs: pollIntervalMs,
  })
  const [action, setAction] = useState<'start' | 'stop' | null>(null)
  const [actionError, setActionError] = useState<string | null>(null)
  const { copiedKey, copy, copyError } = useCopyFeedback()
  const target = { browserId: primaryBrowserId, workspacePath }

  const currentWorkspacePath = snapshot?.currentWorkspacePath ?? workspacePath
  const currentInstance = snapshot
    ?.workspaces
    .find((workspace) => workspace.workspacePath === currentWorkspacePath)
    ?.instances
    .find((instance) => instance.browserId === primaryBrowserId)
  const currentState = currentInstance?.status.state ?? 'off'
  const live = currentState === 'live'
  const starting = currentState === 'starting'
  const unavailable = action !== null || starting
  const instanceCount = snapshot?.workspaces.reduce(
    (total, workspace) => total + workspace.instances.length,
    0,
  ) ?? 0
  const subtitle = snapshot
    ? `${plural(instanceCount, 'browser')} · ${plural(snapshot.workspaces.length, 'workspace')}`
    : 'Reading runtime state…'

  async function changeCurrentSession(nextAction: 'start' | 'stop'): Promise<void> {
    setAction(nextAction)
    setActionError(null)
    try {
      if (nextAction === 'start') await startBrowserSession(target)
      else await stopBrowserSession(target)
    } catch (cause) {
      setActionError(
        cause instanceof Error ? cause.message : `Could not ${nextAction} the browser.`,
      )
    } finally {
      setAction(null)
      await refresh(true)
    }
  }

  return (
    <WidgetLayout
      footer={
        <DebugActions>
          <button
            className={live ? 'danger' : 'primary'}
            disabled={unavailable}
            onClick={() => void changeCurrentSession(live ? 'stop' : 'start')}
            type='button'
          >
            {action === 'start' || starting
              ? 'Starting…'
              : action === 'stop'
              ? 'Stopping…'
              : live
              ? 'Stop current'
              : 'Start current'}
          </button>
          <button className={live ? 'primary' : undefined} onClick={onOpenBrowser} type='button'>
            Open pane
          </button>
        </DebugActions>
      }
      header={
        <DebugHeader
          intervalMs={pollIntervalMs}
          onRefresh={() => void refresh(true)}
          onPauseChange={setPaused}
          paused={paused}
          refreshing={refreshing}
          sampledAt={sampledAt}
          subtitle={subtitle}
          title='Browser processes'
        />
      }
    >
      <div aria-busy={refreshing} className='debug-content'>
        {error && <p className='debug-error' role='alert'>{error}</p>}
        {actionError && <p className='debug-error' role='alert'>{actionError}</p>}
        {copyError && <p className='debug-error' role='alert'>{copyError}</p>}
        {!snapshot
          ? !error && <p className='debug-empty'>Reading browser diagnostics…</p>
          : snapshot.workspaces.length === 0
          ? <p className='debug-empty'>No browser instances are registered.</p>
          : (
            <>
              <SystemSummary snapshot={snapshot} />
              {snapshot.workspaces.map((workspace) => (
                <DebugGroup
                  badge={workspace.instances.length}
                  current={workspace.workspacePath === currentWorkspacePath}
                  key={workspace.workspacePath}
                  path={workspace.workspacePath}
                  title={workspaceName(workspace.workspacePath)}
                >
                  <div className='debug-items'>
                    {workspace.instances.map((instance) => (
                      <BrowserInstanceDetails
                        copied={copiedKey
                          === instanceKey(workspace.workspacePath, instance.browserId)}
                        current={workspace.workspacePath === currentWorkspacePath
                          && instance.browserId === primaryBrowserId}
                        instance={instance}
                        key={instance.browserId}
                        onCopy={() =>
                          copy(
                            instanceKey(workspace.workspacePath, instance.browserId),
                            instance.status.endpoint,
                          )}
                      />
                    ))}
                  </div>
                </DebugGroup>
              ))}
            </>
          )}
      </div>
    </WidgetLayout>
  )
}

/** Memory, capture, and process totals across every registered instance. */
function SystemSummary({ snapshot }: { snapshot: BrowserSystemDebugSnapshot }) {
  const instances = snapshot.workspaces.flatMap((workspace) => workspace.instances)
  const processes = instances.flatMap((instance) => instance.processes)
  const live = instances.filter((instance) => instance.status.state === 'live')
  const viewers = instances.reduce((total, instance) => total + instance.viewerCount, 0)
  const cpuSeconds = processes.reduce((total, process) => total + process.cpuTimeSeconds, 0)
  const bytesSampled = instances.some((instance) => instance.capturedBytes > 0)
  return (
    <DebugSummary
      cells={[
        { label: 'Instances', value: `${live.length} live / ${instances.length}` },
        { label: 'Viewers', value: String(viewers) },
        {
          label: 'Frames',
          value: formatCount(
            instances.reduce((total, instance) => total + instance.capturedFrames, 0),
          ),
        },
        {
          label: 'Captured',
          title: 'Screencast bytes since each instance started',
          tone: bytesSampled ? '' : 'debug-near',
          value: formatBytes(
            instances.reduce((total, instance) => total + instance.capturedBytes, 0),
          ),
        },
        { label: 'Processes', value: plural(processes.length, 'process') },
        {
          label: 'CPU total',
          title: 'Cumulative CPU time reported by Chrome across all processes',
          value: formatCpuTime(cpuSeconds),
        },
      ]}
    />
  )
}

function BrowserInstanceDetails({ copied, current, instance, onCopy }: {
  copied: boolean
  current: boolean
  instance: BrowserInstanceDebugSnapshot
  onCopy: () => void
}) {
  const processCount = instance.processes.length
  const totalCpuTime = instance.processes.reduce(
    (total, process) => total + process.cpuTimeSeconds,
    0,
  )
  const uptimeMs = instance.startedAt === undefined ? undefined : Date.now() - instance.startedAt
  return (
    <DebugItem
      current={current}
      meta={`${stateLabel(instance.status.state)} · PID ${instance.rootPid ?? '—'} · ${
        plural(processCount, 'process')
      }${uptimeMs === undefined ? '' : ` · up ${formatUptime(uptimeMs)}`}`}
      metric={formatCpuTime(totalCpuTime)}
      metricHint='Total cumulative CPU time reported by Chrome'
      state={instance.status.state}
      title={instance.browserId === primaryBrowserId ? 'Main browser' : instance.browserId}
    >
      {instance.status.error && <p className='debug-error' role='status'>{instance.status.error}
      </p>}
      <DebugMetrics
        items={[
          { label: 'Viewers', value: String(instance.viewerCount) },
          { label: 'Frames', value: formatCount(instance.capturedFrames) },
          { label: 'Captured', value: formatBytes(instance.capturedBytes) },
          {
            label: 'Viewport',
            value: instance.status.viewport
              ? `${instance.status.viewport.width}×${instance.status.viewport.height}`
              : '—',
          },
          {
            label: 'Uptime',
            value: uptimeMs === undefined ? '—' : formatUptime(uptimeMs),
          },
          {
            label: 'Capture state',
            value: stateLabel(instance.status.state),
          },
        ]}
      />
      <DebugSubheading badge={processCount} text='Processes' />
      {instance.processError && <p className='debug-warning'>{instance.processError}</p>}
      {processCount > 0
        ? (
          <DebugList
            items={instance.processes.map((process) => ({
              key: String(process.pid),
              meta: `PID ${process.pid}${process.pid === instance.rootPid ? ' · root' : ''}`,
              title: processTypeLabel(process.type),
              value: formatCpuTime(process.cpuTimeSeconds),
            }))}
          />
        )
        : <p className='debug-empty'>No Chrome processes are running.</p>}
      <div className='debug-values'>
        <DebugValue label='URL' value={instance.status.url} />
        <DebugValue label='Profile' value={instance.profilePath} />
        <DebugValue
          copied={copied}
          label='CDP endpoint'
          onCopy={onCopy}
          value={instance.status.endpoint}
        />
      </div>
    </DebugItem>
  )
}

function instanceKey(workspacePath: string, browserId: string): string {
  return `${workspacePath}\u0000${browserId}`
}

function workspaceName(workspacePath: string): string {
  return workspacePath.split(/[\\/]/).filter(Boolean).at(-1) ?? workspacePath
}

function stateLabel(state: BrowserSessionState): string {
  return {
    off: 'Off',
    starting: 'Starting',
    live: 'Live',
    stopped: 'Stopped',
    crashed: 'Crashed',
  }[state]
}

function processTypeLabel(type: string): string {
  return type
    .split(/[-_]/)
    .filter(Boolean)
    .map((part) => `${part[0]?.toUpperCase() ?? ''}${part.slice(1)}`)
    .join(' ')
}
