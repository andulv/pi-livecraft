import { useCallback, useMemo, useState } from 'react'
import type { AgentProcessKillResult, BrowserSessionInfo } from '../../../shared/types.ts'
import type { AgentProcessTree } from './agent-process-groups.ts'
import { closeSession, killAgentProcessTree, killSessionProcesses } from '../../api.ts'
import { Tooltip } from '../../components/Tooltip.tsx'
import { DebugGroup, DebugHeader, DebugSortTable } from '../debug/DebugPanel.tsx'
import { useCopyFeedback } from '../debug/useCopyFeedback.ts'
import {
  budgetTone,
  formatAgo,
  formatBytes,
  formatCpuTime,
  formatUptime,
  plural,
} from '../debug/format.ts'
import { WidgetLayout } from '../right-sidebar/WidgetLayout.tsx'
import { BrowserSessions, type BrowserSelection } from '../browser/BrowserSessions.tsx'
import { useBrowserLifecycle } from '../browser/use-browser-lifecycle.ts'
import { projectPageUrl } from '../workspace/project-url.ts'
import {
  type BrowserInventoryProject,
  matchWorkspaceProject,
} from '../browser/browser-inventory.ts'
import { LivecraftRuntimeSection, PiChildItem, SessionProcessItem } from './process-items.tsx'
import {
  busyGroupCpuPercent,
  flattenProcessRows,
  groupProcessPanel,
  matchesQuery,
  spinningGroupCpuPercent,
  type ProcessPanelGroups,
  type ProcessRowColumn,
  processRowColumns,
  sortProcessRows,
  summarizeProcessPanel,
  type WorkspaceGroup,
} from './process-tree.ts'
import { useProcessPanelData } from './useProcessPanelData.ts'
import { busyCpuPercent, formatCpuPercent, spinningCpuPercent } from './agent-process-groups.ts'
import { maxScanSeconds, minScanSeconds } from './panel-controls.ts'
import { processRssNearBytes, processRssOverBytes } from './pi-process-rows.ts'
import './processes.css'

/**
 * One headline pair. The label is short and the overlay tooltip says what it counts, because the
 * grid fits three pairs across the default panel width.
 */
function Fact({ explain, hint, label, tone, value }: {
  explain: string
  hint?: string
  label: string
  tone?: string
  value: string
}) {
  return (
    <div className='process-fact'>
      <Tooltip hint={hint} label={explain}>
        <dt>{label}</dt>
      </Tooltip>
      <dd className={tone}>{value}</dd>
    </div>
  )
}

/** A headline count only earns colour once it is non-zero. */
function countTone(count: number): string {
  return count === 0 ? 'process-fact-none' : budgetTone(count, 1, 2)
}

/**
 * One surface for everything this application started. Livecraft's own runtime is a collapsible
 * section of its own above the filter; everything below it is what the Pi sessions hold: the Pi
 * process the manager owns for each session, the processes those sessions launched, the Pi children
 * no session claims, and each workspace's browser sessions. Workspace rows carry counts and summed
 * memory and CPU and expand to sessions, which expand to their process trees; the search and the
 * flat sortable grid answer "what costs the most".
 */
export function ProcessSessionWidget({
  projects,
  projectId,
  workspacePath,
  sessionId,
  sessionNames,
  selection,
  interactivePage,
  provisionalBrowser,
  onOpenBrowser,
  onPageCreated,
}: {
  projects: readonly BrowserInventoryProject[]
  projectId: string
  workspacePath: string
  /** The Pi session a new browser is named after; absent when none is selected. */
  sessionId?: string
  sessionNames: ReadonlyMap<string, string>
  selection?: BrowserSelection
  interactivePage?: BrowserSelection
  /** A browser this UI started, listed until discovery reports it. */
  provisionalBrowser?: BrowserSessionInfo
  onOpenBrowser: (selection: BrowserSelection) => void
  onPageCreated: (selection: BrowserSelection) => void
}) {
  const {
    autoRefresh,
    browsers,
    dropBrowser,
    dropScannedProcesses,
    errors,
    intervalSeconds,
    piCpuPercent,
    refresh,
    refreshing,
    sampledAt,
    scan,
    scanSampledAt,
    setAutoRefresh,
    setIntervalSeconds,
    snapshot,
  } = useProcessPanelData()
  const lifecycle = useBrowserLifecycle({
    onPageCreated,
    onSessionClosed: dropBrowser,
    sessionId,
    workspacePath,
  })
  const [query, setQuery] = useState('')
  const [flat, setFlat] = useState(false)
  const [sort, setSort] = useState<{
    column: ProcessRowColumn
    direction: 'asc' | 'desc'
  }>({
    column: 'rss',
    direction: 'desc',
  })
  const [closing, setClosing] = useState<string | null>(null)
  const [actionError, setActionError] = useState<string | null>(null)
  const { copiedKey, copy, copyError } = useCopyFeedback()
  // Uptimes and idle durations are measured against the poll, not against each render.
  const now = snapshot?.sampledAt ?? Date.now()

  const closeProcess = useCallback(
    async (closeSessionId: string): Promise<void> => {
      setClosing(closeSessionId)
      setActionError(null)
      try {
        await closeSession(closeSessionId)
      } catch (cause) {
        setActionError(
          cause instanceof Error
            ? cause.message
            : 'Could not close the process.',
        )
      } finally {
        setClosing(null)
        await refresh(true)
      }
    },
    [refresh],
  )

  const killTree = useCallback(
    async (tree: AgentProcessTree) => {
      const result = await killAgentProcessTree(
        tree.root.pid,
        tree.root.startTicks,
      )
      // The ended pids leave the displayed scan; nothing rescans implicitly.
      dropScannedProcesses(result.ended)
      return result
    },
    [dropScannedProcesses],
  )

  const endProcesses = useCallback(
    async (sessionIdToEnd: string) => {
      const result = await killSessionProcesses(sessionIdToEnd)
      dropScannedProcesses(result.ended)
      return result
    },
    [dropScannedProcesses],
  )

  const groups: ProcessPanelGroups | null = snapshot || browsers
    ? groupProcessPanel({
      browsers: browsers ?? [],
      piCpuPercent,
      provisionalBrowser,
      scan,
      snapshot,
      workspacePath,
    })
    : null
  const loading = refreshing && (!snapshot || !scan || !browsers)
  const totals = groups && snapshot && !loading ? summarizeProcessPanel(groups) : null
  const allRows = snapshot
    ? flattenProcessRows(snapshot, scan, piCpuPercent)
    : []
  const rows = sortProcessRows(allRows, sort.column, sort.direction).filter(
    (row) =>
      matchesQuery(query, [
        row.kind,
        row.name,
        row.workspace,
        row.session,
        row.pid,
        row.state,
      ]),
  )
  const visibleWorkspaces = useMemo(
    () => (groups ? visibleGroups(groups.workspaces, query) : []),
    [groups, query],
  )
  // The numbers belong to one line below; the header only says how current they are.
  const subtitle = totals
    ? autoRefresh
      ? `auto-refresh every ${intervalSeconds} s`
      : 'auto-refresh off — ↻ reads now'
    : 'Reading processes…'
  const scanNotice = scan
    ? `Subprocesses scanned ${
      formatAgo(scanSampledAt ?? snapshot?.sampledAt ?? Date.now())
    }; each scan takes about a second.`
    : 'Subprocesses appear after the first scan.'

  return (
    <WidgetLayout
      header={
        <DebugHeader
          intervalMs={autoRefresh ? intervalSeconds * 1000 : undefined}
          onRefresh={() => void refresh(true)}
          refreshing={refreshing}
          sampledAt={sampledAt}
          subtitle={subtitle}
          title='Processes and sessions'
        />
      }
    >
      <div aria-busy={refreshing} className='debug-content'>
        {errors.snapshot && (
          <p className='debug-error' role='alert'>
            {errors.snapshot}
          </p>
        )}
        {errors.scan && (
          <p className='debug-error' role='alert'>
            {errors.scan}
          </p>
        )}
        {errors.browsers && (
          <p className='debug-error' role='alert'>
            {errors.browsers}
          </p>
        )}
        {actionError && (
          <p className='debug-error' role='alert'>
            {actionError}
          </p>
        )}
        {copyError && (
          <p className='debug-error' role='alert'>
            {copyError}
          </p>
        )}
        {snapshot?.sampleError && <p className='debug-warning'>{snapshot.sampleError}</p>}
        {scan?.sampleError && <p className='debug-warning'>{scan.sampleError}</p>}
        {totals && (
          <dl className='process-facts'>
            <Fact
              label='processes'
              explain='Every process this panel accounts for: the live Pi processes plus everything they spawned.'
              hint={`Livecraft's own manager, supervisor, backend, watcher and dev server are counted in their own section above.`}
              value={String(totals.processes)}
            />
            <Fact
              label='pi'
              explain='Live Pi processes: the manager keeps one per session it serves.'
              hint='Sessions that ended and processes that exited are not counted.'
              value={String(totals.pi)}
            />
            <Fact
              label='launched'
              explain='Processes an agent command started: dev servers, builds, test runners, browsers.'
              hint='They keep running after the command that started them exits.'
              value={String(totals.agent)}
            />
            <Fact
              label='orphaned'
              explain={`${totals.orphanedTrees} of ${totals.trees} process trees whose launching command has exited, so init adopted them.`}
              hint='Nothing waits for them any more. Expand the session row to kill the tree.'
              tone={countTone(totals.orphanedTrees)}
              value={String(totals.orphanedTrees)}
            />
            <Fact
              label='leaked'
              explain='Pi processes the manager spawned that no session claims any more.'
              hint='They hold memory until the manager closes them or the guarded restart runs.'
              tone={countTone(totals.unattached)}
              value={String(totals.unattached)}
            />
            <Fact
              label='sessions'
              explain='Sessions the manager knows about, whether their Pi process is alive or not.'
              hint='Each one is a row under its workspace.'
              value={String(totals.sessions)}
            />
            <Fact
              label='leftover'
              explain='Sessions whose processes outlived their Pi process.'
              hint='Expand the session row to kill what is still running.'
              tone={countTone(totals.sessionsWithoutProcess)}
              value={String(totals.sessionsWithoutProcess)}
            />
            <Fact
              label='browsers'
              explain='Browser sessions this application started.'
              hint='Their tabs and controls sit in the Browsers section of each workspace.'
              value={String(totals.browsers)}
            />
            <Fact
              label='transient'
              explain='Isolated Pi prompt processes, expected while prompt improvement runs.'
              hint='They exit on their own; a count that keeps growing does not.'
              tone={countTone(totals.isolated)}
              value={String(totals.isolated)}
            />
            <Fact
              label='memory'
              explain='Resident memory summed over every process this panel could read.'
              hint={totals.unsampled > 0
                ? `${totals.unsampled} processes could not be read, so the real total is higher`
                : `Livecraft's own memory is in its own section above`}
              value={formatBytes(totals.rssBytes)}
            />
            <Fact
              label='cpu now'
              explain='Share of one core used across the last sample of each source.'
              hint={`${
                formatCpuTime(totals.cpuSeconds)
              } used in total since these processes started`}
              tone={budgetTone(
                totals.cpuPercent,
                busyGroupCpuPercent,
                spinningGroupCpuPercent,
              )}
              value={formatCpuPercent(totals.cpuPercent)}
            />
          </dl>
        )}

        {groups?.livecraft.records.length
          ? (
            <LivecraftRuntimeSection
              copiedKey={copiedKey}
              group={groups.livecraft}
              managerRuntime={snapshot?.managerRuntime ?? null}
              now={now}
              onCopy={copy}
            />
          )
          : null}
        <div className='process-toolbar'>
          <input
            aria-label='Filter processes'
            className='process-search'
            onChange={(event) => setQuery(event.target.value)}
            placeholder='Search processes, sessions, paths'
            type='search'
            value={query}
          />
          <select
            aria-label='Group processes'
            className='process-grouping'
            onChange={(event) => setFlat(event.target.value === 'flat')}
            value={flat ? 'flat' : 'workspace'}
          >
            <option value='workspace'>
              Workspaces ({groups?.workspaces.length ?? 0})
            </option>
            <option value='flat'>All processes ({allRows.length})</option>
          </select>
          <div className='process-refresh-control'>
            <input
              aria-label={autoRefresh
                ? `Pause auto-refresh every ${intervalSeconds} s`
                : `Resume auto-refresh every ${intervalSeconds} s`}
              checked={autoRefresh}
              className='process-refresh-toggle'
              id='processes-auto-refresh'
              onChange={(event) => setAutoRefresh(event.target.checked)}
              title={`Auto-refresh: read all three sources every ${intervalSeconds} s while this panel is open and the page is visible. The process scan takes about a second.`}
              type='checkbox'
            />
            <label htmlFor='processes-auto-refresh'>Auto</label>
            <input
              aria-label='Seconds between refreshes'
              className='process-refresh-seconds'
              disabled={!autoRefresh}
              max={maxScanSeconds}
              min={minScanSeconds}
              onChange={(event) => {
                const value = Number(event.target.value)
                if (Number.isFinite(value) && value >= minScanSeconds) setIntervalSeconds(value)
              }}
              step={1}
              title={`Seconds between refreshes (${minScanSeconds}–${maxScanSeconds}).`}
              type='number'
              value={intervalSeconds}
            />
            <span className='process-refresh-unit'>s</span>
          </div>
        </div>
        {flat
          ? (
            rows.length > 0
              ? (
                <DebugSortTable
                  columns={processRowColumns}
                  onSortChange={(column) =>
                    setSort((current) => ({
                      column,
                      direction: current.column === column && current.direction === 'desc'
                        ? 'asc'
                        : 'desc',
                    }))}
                  rows={rows.map((row) => [
                    { value: row.kind },
                    { title: row.name, value: row.name },
                    { title: row.workspace, value: row.workspace || '—' },
                    { title: row.session, value: row.session || '—' },
                    { value: String(row.pid) },
                    {
                      tone: row.rssBytes === undefined
                        ? ''
                        : budgetTone(
                          row.rssBytes,
                          processRssNearBytes,
                          processRssOverBytes,
                        ),
                      value: row.rssBytes === undefined
                        ? '—'
                        : formatBytes(row.rssBytes),
                    },
                    {
                      tone: budgetTone(
                        row.cpuPercent ?? 0,
                        busyCpuPercent,
                        spinningCpuPercent,
                      ),
                      value: formatCpuPercent(row.cpuPercent),
                    },
                    { value: formatCpuTime(row.cpuSeconds ?? 0) },
                    { value: formatUptime(now - row.startedAt) },
                    { value: row.state },
                  ])}
                  sort={sort}
                />
              )
              : (
                <p className='debug-empty'>
                  {query
                    ? `No process matches “${query.trim()}”.`
                    : 'No processes to show yet.'}
                </p>
              )
          )
          : (
            <>
              {visibleWorkspaces.length === 0
                ? (
                  <p className='debug-empty'>
                    {loading
                      ? 'Reading processes…'
                      : query
                      ? `No workspace has a process matching “${query.trim()}”.`
                      : 'No Pi process, agent process, or browser session is running.'}
                  </p>
                )
                : (
                  visibleWorkspaces.map((group) => (
                    <WorkspaceSection
                      closing={closing}
                      copiedKey={copiedKey}
                      group={group}
                      key={group.cwd}
                      lifecycle={lifecycle}
                      now={now}
                      onClose={(sessionIdToClose) => void closeProcess(sessionIdToClose)}
                      onCopy={copy}
                      onEndProcesses={endProcesses}
                      onKillTree={killTree}
                      onOpenBrowser={onOpenBrowser}
                      projects={projects}
                      projectId={projectId}
                      query={query}
                      scanned={scan !== null}
                      sessionNames={sessionNames}
                      interactivePage={interactivePage}
                      selection={selection}
                      workspacePath={workspacePath}
                    />
                  ))
                )}
              <p className='debug-empty'>{scanNotice}</p>
            </>
          )}
      </div>
    </WidgetLayout>
  )
}

function WorkspaceSection({
  closing,
  copiedKey,
  group,
  interactivePage,
  lifecycle,
  now,
  onClose,
  onCopy,
  onEndProcesses,
  onKillTree,
  onOpenBrowser,
  projects,
  projectId,
  query,
  scanned,
  selection,
  sessionNames,
  workspacePath,
}: {
  closing: string | null
  copiedKey: string | null
  group: WorkspaceGroup
  interactivePage?: BrowserSelection
  lifecycle: ReturnType<typeof useBrowserLifecycle>
  now: number
  onClose: (sessionId: string) => void
  onCopy: (key: string, value: string | undefined) => void
  onEndProcesses: (sessionId: string) => Promise<AgentProcessKillResult>
  onKillTree: (tree: AgentProcessTree) => Promise<AgentProcessKillResult>
  onOpenBrowser: (selection: BrowserSelection) => void
  projects: readonly BrowserInventoryProject[]
  projectId: string
  query: string
  scanned: boolean
  selection?: BrowserSelection
  sessionNames: ReadonlyMap<string, string>
  workspacePath: string
}) {
  const { branch, project } = matchWorkspaceProject(
    projects,
    { projectId, workspacePath },
    group.cwd,
  )
  const label = branch ?? group.cwd.split(/[\\/]/).filter(Boolean).at(-1) ?? group.cwd
  return (
    <DebugGroup
      badge={group.processCount}
      current={group.current}
      path={group.cwd}
      title={label}
      tools={
        <span className='process-group-sums'>
          {plural(group.sessions.length, 'session')} · {formatBytes(group.rssBytes)} ·{' '}
          {formatCpuPercent(group.cpuPercent)} CPU
        </span>
      }
    >
      {group.sessions.length > 0 && (
        <div className='debug-items'>
          {group.sessions.map((session) => (
            <SessionProcessItem
              closing={closing === (session.sessionId ?? '')}
              copiedKey={copiedKey}
              key={session.key}
              now={now}
              onClose={() => onClose(session.sessionId ?? '')}
              onCopy={onCopy}
              onEndProcesses={() => onEndProcesses(session.sessionId ?? '')}
              onKillTree={onKillTree}
              scanned={scanned}
              session={session}
            />
          ))}
        </div>
      )}
      {group.children.length > 0 && (
        <>
          <h4 className='process-subsection'>Pi processes without a session</h4>
          <div className='debug-items'>
            {group.children.map((child) => (
              <PiChildItem
                child={child}
                copiedKey={copiedKey}
                key={child.pid}
                now={now}
                onCopy={onCopy}
              />
            ))}
          </div>
        </>
      )}
      {group.browsers.length > 0 && (
        <>
          <h4 className='process-subsection'>
            Browsers · {plural(group.browsers.length, 'session')}
          </h4>
          {group.current
            ? (
              <BrowserSessions
                compactEmpty
                heading='Current workspace'
                interactivePage={interactivePage}
                lifecycle={lifecycle}
                onSelect={onOpenBrowser}
                selection={selection}
                sessionNames={sessionNames}
                sessions={group.browsers}
                workspacePath={workspacePath}
              />
            )
            : (
              <ul
                aria-label={`Browsers in ${label}`}
                className='process-browser-names'
              >
                {group.browsers.map(({ id, name }) => (
                  <li key={id} title={name}>
                    <span>{sessionNames.get(name) ?? name}</span>
                    {project && (
                      <a
                        aria-label={`Open workspace ${label} in ${project.name}`}
                        className='process-browser-open'
                        href={projectPageUrl(project.id, project.name, group.cwd)}
                      >
                        Open workspace
                      </a>
                    )}
                  </li>
                ))}
              </ul>
            )}
        </>
      )}
      {query
          && group.sessions.length + group.children.length + group.browsers.length
            === 0
        ? <p className='debug-empty'>Nothing here matches the filter.</p>
        : null}
    </DebugGroup>
  )
}

/** A query prunes rows, and a workspace with nothing left disappears rather than showing empty. */
function visibleGroups(
  groups: readonly WorkspaceGroup[],
  query: string,
): WorkspaceGroup[] {
  if (!query.trim()) return [...groups]
  return groups
    .map((group) => ({
      ...group,
      sessions: group.sessions.filter((session) =>
        matchesQuery(query, [
          session.title,
          session.sessionId,
          session.sessionFile,
          session.cwd,
          session.piProcess?.pid,
          ...session.trees.flatMap((tree) =>
            tree.members.flatMap((member) => [
              member.record.command,
              member.record.name,
              member.record.pid,
            ])
          ),
        ])
      ),
      children: group.children.filter((child) =>
        matchesQuery(query, [child.pid, child.cwd, child.kind])
      ),
      browsers: group.browsers.filter((browser) =>
        matchesQuery(query, [browser.name, browser.id, group.cwd])
      ),
    }))
    .filter(
      (group) =>
        group.sessions.length > 0
        || group.children.length > 0
        || group.browsers.length > 0,
    )
}
