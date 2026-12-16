import type {
  AgentProcessScan,
  BrowserSessionInfo,
  BrowserWorkspaceSessions,
  LivecraftProcessRecord,
  PiChildRecord,
  PiProcessRecord,
  PiProcessSnapshot,
} from '../../../shared/types.ts'
import {
  type AgentProcessTree,
  displayCommand,
  groupAgentProcesses,
  type LivePiProcess,
  treeRecordState,
} from './agent-process-groups.ts'
import { piProcessState } from './pi-process-rows.ts'

/**
 * A whole CPU core busy across every process of one workspace turns the group amber; two cores turn
 * it red. A workspace holding a dev server, a browser, and an agent routinely passes one core, so
 * the first threshold means "worth opening" and the second "something is spinning".
 */
export const busyGroupCpuPercent = 100
export const spinningGroupCpuPercent = 200

/** One Pi session inside a workspace: its Pi process, the processes it launched, or both. */
export interface ProcessSessionGroup {
  /** The session file when known, otherwise its id; joins the two data sources. */
  key: string
  title: string
  sessionFile?: string
  sessionId?: string
  cwd: string
  /** The manager-owned `pi --mode rpc` process, absent when only its children survived. */
  piProcess?: PiProcessRecord
  /** CPU share of one core, measured between two consecutive Pi snapshots. */
  piCpuPercent?: number
  /** Process trees the session launched, root first. */
  trees: AgentProcessTree[]
  subprocessCount: number
  subprocessRssBytes: number
  /** Pi process plus subprocesses. */
  rssBytes: number
  cpuPercent: number
  cpuSeconds: number
}

/** One workspace and everything the panel can attribute to it. */
export interface WorkspaceGroup {
  cwd: string
  current: boolean
  sessions: ProcessSessionGroup[]
  /** Pi processes the manager spawned that no session claims. */
  children: PiChildRecord[]
  /** CLI browsers discovered in this workspace; the panel lists them but does not measure them. */
  browsers: BrowserSessionInfo[]
  processCount: number
  rssBytes: number
  cpuPercent: number
  cpuSeconds: number
}

export interface LivecraftGroup {
  records: LivecraftProcessRecord[]
  rssBytes: number
  cpuSeconds: number
  unsampled: number
}

export interface ProcessPanelGroups {
  livecraft: LivecraftGroup
  workspaces: WorkspaceGroup[]
}

/**
 * Everything the panel shows, as one tree below the Livecraft section: one group per workspace
 * holding its Pi sessions — each session carrying the processes it launched — the Pi children no
 * session claims, and the workspace's browser sessions. A session is one node whether or not it
 * still has a live Pi process, which is what makes a leftover dev server findable.
 */
export function groupProcessPanel({
  snapshot,
  scan,
  browsers,
  provisionalBrowser,
  piCpuPercent,
  workspacePath,
}: {
  snapshot: PiProcessSnapshot | null
  scan: AgentProcessScan | null
  browsers: readonly BrowserWorkspaceSessions[]
  provisionalBrowser?: BrowserSessionInfo
  piCpuPercent: ReadonlyMap<string, number>
  workspacePath: string
}): ProcessPanelGroups {
  const workspaces = new Map<string, WorkspaceGroup>()
  const sessions = new Map<string, ProcessSessionGroup>()
  const workspaceFor = (cwd: string): WorkspaceGroup => {
    const existing = workspaces.get(cwd)
    if (existing) return existing
    const created: WorkspaceGroup = {
      cwd,
      current: cwd === workspacePath,
      sessions: [],
      children: [],
      browsers: [],
      processCount: 0,
      rssBytes: 0,
      cpuPercent: 0,
      cpuSeconds: 0,
    }
    workspaces.set(cwd, created)
    return created
  }
  const sessionFor = (key: string, cwd: string): ProcessSessionGroup => {
    const existing = sessions.get(key)
    if (existing) return existing
    const created: ProcessSessionGroup = {
      key,
      title: '',
      cwd,
      trees: [],
      subprocessCount: 0,
      subprocessRssBytes: 0,
      rssBytes: 0,
      cpuPercent: 0,
      cpuSeconds: 0,
    }
    sessions.set(key, created)
    workspaceFor(cwd).sessions.push(created)
    return created
  }

  // Subprocesses first: their session metadata names a session the manager no longer owns.
  // The inventory's Pi pids drop the Pi processes out of the scan, which lists them as members
  // of their own scope.
  // Browser rows can arrive first. Do not classify subprocesses until the Pi
  // inventory can identify the manager's own PIDs.
  for (
    const group of scan && snapshot
      ? groupAgentProcesses(scan, livePiProcesses(snapshot))
      : []
  ) {
    const session = sessionFor(group.key, group.cwd ?? '')
    session.title = group.title
    if (group.sessionFile) session.sessionFile = group.sessionFile
    if (group.sessionId) session.sessionId = group.sessionId
    session.trees = group.trees
    session.subprocessCount = group.processCount
    session.subprocessRssBytes = group.rssBytes
  }
  // The Pi process then names the same session and decides which workspace row it belongs to.
  for (const process of snapshot?.processes ?? []) {
    const session = sessionFor(piSessionKey(process), process.cwd)
    session.piProcess = process
    session.title = process.sessionName || session.title
    session.sessionFile = process.sessionPath ?? session.sessionFile
    session.sessionId = process.sessionId
    if (session.cwd !== process.cwd) {
      const previous = workspaceFor(session.cwd)
      previous.sessions = previous.sessions.filter(
        (entry) => entry !== session,
      )
      session.cwd = process.cwd
      workspaceFor(process.cwd).sessions.push(session)
    }
  }
  for (const child of snapshot?.children ?? []) {
    workspaceFor(child.cwd).children.push(child)
  }

  for (const entry of browsers) {
    const workspace = workspaceFor(entry.workspacePath)
    workspace.browsers = [...entry.sessions]
  }
  // A browser this UI just started is listed before discovery reports it.
  if (provisionalBrowser) {
    const workspace = workspaceFor(workspacePath)
    if (
      !workspace.browsers.some(
        (browser) => browser.id === provisionalBrowser.id,
      )
    ) {
      workspace.browsers = [...workspace.browsers, provisionalBrowser]
    }
  }

  for (const session of sessions.values()) {
    const process = session.piProcess
    session.piCpuPercent = piCpuPercent.get(session.key)
    session.rssBytes = (process?.rssBytes ?? 0) + session.subprocessRssBytes
    session.cpuPercent = (session.piCpuPercent ?? 0)
      + session.trees.reduce((total, tree) => total + tree.cpuPercent, 0)
    session.cpuSeconds = (process?.cpuSeconds ?? 0)
      + session.trees.reduce((total, tree) => total + tree.cpuSeconds, 0)
    session.title = session.title
      || sessionFileNameOf(session.sessionFile)
      || 'Session without a name'
  }

  for (const group of workspaces.values()) {
    group.sessions.sort(
      (left, right) => right.rssBytes - left.rssBytes || left.title.localeCompare(right.title),
    )
    group.children.sort(
      (left, right) => (right.rssBytes ?? 0) - (left.rssBytes ?? 0),
    )
    group.processCount = group.children.length
      + group.sessions.reduce(
        (total, session) =>
          total
          + session.subprocessCount
          + (session.piProcess && session.piProcess.status !== 'exited' ? 1 : 0),
        0,
      )
    group.rssBytes = group.sessions.reduce((total, session) => total + session.rssBytes, 0)
      + group.children.reduce((total, child) => total + (child.rssBytes ?? 0), 0)
    group.cpuPercent = group.sessions.reduce(
      (total, session) => total + session.cpuPercent,
      0,
    )
    group.cpuSeconds = group.sessions.reduce((total, session) => total + session.cpuSeconds, 0)
      + group.children.reduce(
        (total, child) => total + (child.cpuSeconds ?? 0),
        0,
      )
  }

  return {
    livecraft: summarizeLivecraftGroup(snapshot?.livecraft ?? []),
    workspaces: [...workspaces.values()]
      .filter(
        (group) =>
          group.sessions.length > 0
          || group.children.length > 0
          || group.browsers.length > 0,
      )
      .sort(
        (left, right) =>
          Number(right.current) - Number(left.current)
          || right.rssBytes - left.rssBytes
          || left.cwd.localeCompare(right.cwd),
      ),
  }
}

export function summarizeLivecraftGroup(
  records: readonly LivecraftProcessRecord[],
): LivecraftGroup {
  return {
    records: [...records],
    rssBytes: records.reduce(
      (total, record) => total + (record.rssBytes ?? 0),
      0,
    ),
    cpuSeconds: records.reduce(
      (total, record) => total + (record.cpuSeconds ?? 0),
      0,
    ),
    unsampled: records.filter((record) => record.rssBytes === undefined).length,
  }
}

/** The key that joins a Pi process to the processes its session launched. */
export function piSessionKey(process: PiProcessRecord): string {
  if (process.sessionPath) return `file:${process.sessionPath}`
  return `id:${process.sessionId ?? ''}`
}

/**
 * The Pi processes the manager's inventory reports, as the scan join needs them: the scan lists
 * each of them as a member of its own scope, and the join drops that record in their favour.
 */
export function livePiProcesses(snapshot: PiProcessSnapshot): LivePiProcess[] {
  return snapshot.processes.map((process) => ({
    pid: process.pid,
    sessionId: process.sessionId,
    sessionPath: process.sessionPath,
  }))
}

/**
 * Totals for what the list below the Livecraft section holds: the Pi processes the manager owns and
 * everything they spawned. Livecraft's own runtime reports its own sums in its section, because it
 * is the observer rather than the thing being watched.
 */
export interface ProcessPanelTotals {
  /** Live processes in the list. Browsers are counted separately. */
  processes: number
  pi: number
  agent: number
  children: number
  browsers: number
  sessions: number
  /** Process trees a live session holds. */
  trees: number
  /** Sessions whose processes outlived their Pi process. */
  sessionsWithoutProcess: number
  orphanedTrees: number
  unattached: number
  isolated: number
  rssBytes: number
  cpuPercent: number
  cpuSeconds: number
  /** Processes the backend could not read, e.g. one that exited mid-poll. */
  unsampled: number
  largest: { name: string; rssBytes: number } | undefined
}

export function summarizeProcessPanel(
  groups: ProcessPanelGroups,
): ProcessPanelTotals {
  const sessions = groups.workspaces.flatMap((group) => group.sessions)
  const trees = sessions.flatMap((session) => session.trees)
  const members = trees.flatMap((tree) => tree.members)
  const children = groups.workspaces.flatMap((group) => group.children)
  const browsers = groups.workspaces.reduce(
    (total, group) => total + group.browsers.length,
    0,
  )
  const live = sessions
    .map((session) => session.piProcess)
    .filter(
      (process): process is PiProcessRecord => process !== undefined && process.status !== 'exited',
    )
  const unsampled = live.filter((process) => process.rssBytes === undefined).length
    + members.filter((member) => member.record.rssBytes === undefined).length
    + children.filter((child) => child.rssBytes === undefined).length
  const candidates = [
    ...live.map((process) => ({
      name: process.sessionName,
      rssBytes: process.rssBytes ?? 0,
    })),
    ...members.map((member) => ({
      name: displayCommand(member.record),
      rssBytes: member.record.rssBytes ?? 0,
    })),
  ]
  return {
    processes: live.length + members.length + children.length,
    pi: live.length,
    agent: members.length,
    children: children.length,
    browsers,
    sessions: sessions.length,
    trees: trees.length,
    sessionsWithoutProcess: sessions
      .filter((session) => !session.piProcess)
      .length,
    orphanedTrees: trees.filter((tree) => tree.orphaned).length,
    unattached: children.filter((child) => child.kind === 'unattached').length,
    isolated: children.filter((child) => child.kind === 'isolated').length,
    rssBytes: groups.workspaces.reduce((total, group) => total + group.rssBytes, 0),
    cpuPercent: groups.workspaces.reduce(
      (total, group) => total + group.cpuPercent,
      0,
    ),
    cpuSeconds: groups.workspaces.reduce((total, group) => total + group.cpuSeconds, 0),
    unsampled,
    largest: candidates.reduce(
      (largest, candidate) =>
        largest === undefined || candidate.rssBytes > largest.rssBytes
          ? candidate
          : largest,
      undefined as { name: string; rssBytes: number } | undefined,
    ),
  }
}

/**
 * One process in the flat grid. Livecraft's own runtime is never a row: it has its own section
 * above the filter, and mixing the observer into the list would hide what the Pi sessions hold.
 */
export interface ProcessRow {
  key: string
  kind: 'pi' | 'child' | 'agent'
  name: string
  workspace: string
  session: string
  pid: number
  rssBytes: number | undefined
  cpuPercent: number | undefined
  cpuSeconds: number | undefined
  startedAt: number
  state: string
}

export type ProcessRowColumn =
  | 'kind'
  | 'name'
  | 'workspace'
  | 'session'
  | 'pid'
  | 'rss'
  | 'cpuNow'
  | 'cpuTotal'
  | 'uptime'
  | 'state'

export const processRowColumns: Array<{
  key: ProcessRowColumn
  label: string
  title: string
}> = [
  {
    key: 'kind',
    label: 'Kind',
    title: 'Pi process, unclaimed Pi child, or process a session started',
  },
  { key: 'name', label: 'Process', title: 'Session name, role, or command' },
  {
    key: 'workspace',
    label: 'Workspace',
    title: 'Working directory of the process',
  },
  {
    key: 'session',
    label: 'Session',
    title: 'Pi session the process belongs to',
  },
  { key: 'pid', label: 'PID', title: 'Process id' },
  { key: 'rss', label: 'Memory', title: 'Resident memory' },
  {
    key: 'cpuNow',
    label: 'CPU now',
    title: 'Share of one core over the last sample',
  },
  {
    key: 'cpuTotal',
    label: 'CPU total',
    title: 'Cumulative user plus system time',
  },
  { key: 'uptime', label: 'Uptime', title: 'Longest running first' },
  {
    key: 'state',
    label: 'State',
    title: 'Kernel or manager state of the process',
  },
]

/** Every Pi-session process as one sortable row; Livecraft's own runtime is not here. */
export function flattenProcessRows(
  snapshot: PiProcessSnapshot,
  scan: AgentProcessScan | null,
  piCpuPercent: ReadonlyMap<string, number>,
): ProcessRow[] {
  const rows: ProcessRow[] = []
  for (const process of snapshot.processes) {
    rows.push({
      key: `pi:${process.sessionId}:${process.pid}`,
      kind: 'pi',
      name: process.sessionName,
      workspace: process.cwd,
      session: sessionFileNameOf(process.sessionPath),
      pid: process.pid,
      rssBytes: process.rssBytes,
      cpuPercent: piCpuPercent.get(piSessionKey(process)),
      cpuSeconds: process.cpuSeconds,
      startedAt: process.startedAt,
      state: piProcessState(process),
    })
  }
  // The same joined records as the grouped view: a Pi process is not listed twice, and a scope
  // member without the marker sits under the session its Pi process serves now.
  for (const group of scan ? groupAgentProcesses(scan, livePiProcesses(snapshot)) : []) {
    for (const tree of group.trees) {
      for (const { record } of tree.members) {
        rows.push({
          key: `agent:${record.pid}:${record.startTicks}`,
          kind: 'agent',
          name: displayCommand(record),
          workspace: record.cwd ?? '',
          session: sessionFileNameOf(record.sessionFile) || record.sessionId || '',
          pid: record.pid,
          rssBytes: record.rssBytes,
          cpuPercent: record.cpuPercent,
          cpuSeconds: record.cpuSeconds,
          startedAt: record.startedAt,
          state: treeRecordState(record),
        })
      }
    }
  }
  for (const child of snapshot.children) {
    rows.push({
      key: `child:${child.pid}`,
      kind: 'child',
      name: `Pi ${child.kind}`,
      workspace: child.cwd,
      session: '',
      pid: child.pid,
      rssBytes: child.rssBytes,
      cpuPercent: undefined,
      cpuSeconds: child.cpuSeconds,
      startedAt: child.startedAt,
      state: child.kind === 'unattached' ? 'failed' : 'stopped',
    })
  }
  return rows
}

/** An unmeasurable value sorts last, so an unknown never hides a heavy process. */
export function compareProcessRows(
  left: ProcessRow,
  right: ProcessRow,
  column: ProcessRowColumn,
): number {
  switch (column) {
    case 'pid':
      return left.pid - right.pid
    case 'rss':
      return orderedBy(left.rssBytes, right.rssBytes)
    case 'cpuNow':
      return orderedBy(left.cpuPercent, right.cpuPercent)
    case 'cpuTotal':
      return orderedBy(left.cpuSeconds, right.cpuSeconds)
    // Uptime grows as the start time recedes, so a longer uptime compares greater.
    case 'uptime':
      return right.startedAt - left.startedAt
    case 'kind':
      return left.kind.localeCompare(right.kind)
    case 'workspace':
      return left.workspace.localeCompare(right.workspace)
    case 'session':
      return left.session.localeCompare(right.session)
    case 'state':
      return left.state.localeCompare(right.state)
    default:
      return left.name.localeCompare(right.name)
  }
}

function orderedBy(
  left: number | undefined,
  right: number | undefined,
): number {
  if (left === undefined && right === undefined) return 0
  if (left === undefined) return 1
  if (right === undefined) return -1
  return left - right
}

export function sortProcessRows(
  rows: readonly ProcessRow[],
  column: ProcessRowColumn,
  direction: 'asc' | 'desc',
): ProcessRow[] {
  const factor = direction === 'asc' ? 1 : -1
  return [...rows].sort((left, right) => {
    // A column this source cannot measure stays at the bottom in either direction.
    const unranked = unmeasured(left, column) - unmeasured(right, column)
    if (unranked !== 0) return unranked
    return compareProcessRows(left, right, column) * factor || left.pid - right.pid
  })
}

function unmeasured(row: ProcessRow, column: ProcessRowColumn): number {
  const value = column === 'rss'
    ? row.rssBytes
    : column === 'cpuNow'
    ? row.cpuPercent
    : column === 'cpuTotal'
    ? row.cpuSeconds
    : 0
  return value === undefined ? 1 : 0
}

/** Case-insensitive substring match over the fields a row or group can be searched by. */
export function matchesQuery(
  query: string,
  fields: readonly (string | number | undefined)[],
) {
  const needle = query.trim().toLowerCase()
  if (!needle) return true
  return fields.some((field) =>
    String(field ?? '')
      .toLowerCase()
      .includes(needle)
  )
}

/** One Pi process's own CPU, measured between two snapshots of the same pid. */
export interface CpuSample {
  pid: number
  cpuSeconds: number
  at: number
}

/**
 * Percent of one core a process used between two polls, the same unit the agent scan reports. It
 * needs the same pid in both samples and a positive wall-clock gap, so the first poll of a process
 * reports nothing rather than a made-up share.
 */
export function cpuPercentFromDelta(
  previous: CpuSample | undefined,
  current: CpuSample,
): number | undefined {
  if (!previous || previous.pid !== current.pid) return undefined
  const elapsedMs = current.at - previous.at
  const spent = current.cpuSeconds - previous.cpuSeconds
  if (elapsedMs <= 0 || spent < 0) return undefined
  return (spent / (elapsedMs / 1000)) * 100
}

function sessionFileNameOf(sessionPath: string | undefined): string {
  if (!sessionPath) return ''
  return (
    sessionPath
      .split(/[\\/]/)
      .filter(Boolean)
      .at(-1)
      ?.replace(/\.jsonl$/, '') ?? ''
  )
}
