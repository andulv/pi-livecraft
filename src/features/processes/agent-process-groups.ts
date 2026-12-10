import type { AgentProcessRecord, AgentProcessScan, RecentSession } from '../../../shared/types.ts'

/**
 * Current CPU of a tree, in percent of one core, at which its row turns amber and red. A leftover
 * that keeps half a core busy is worth a look; one that keeps a whole core busy is spinning.
 */
export const busyCpuPercent = 50
export const spinningCpuPercent = 100

/** Parents that adopt orphans: the command that started the root has already exited. */
const reaperNames = new Set(['systemd', 'init'])

const shellCommandPattern = /^(?:\S*\/)?(?:ba|da|z)?sh\s+-c\s+([\s\S]+)$/
/** Agents prefix most commands with `cd <dir> &&`; the directory is shown separately. */
const leadingCdPattern = /^cd\s+(?:"[^"]*"|'[^']*'|\S+)\s*&&\s*/
/** An absolute path deep enough that its last segment says more than its prefix. */
const longPathPattern = /^\/(?:[^/\s]+\/){2,}([^/\s]+)$/

export interface AgentProcessMember {
  record: AgentProcessRecord
  /** Levels below the tree's root; the root is 0. */
  depth: number
}

/** One root process and its listed descendants from the same session. */
export interface AgentProcessTree {
  root: AgentProcessRecord
  /** Root first, then descendants depth first. */
  members: AgentProcessMember[]
  rssBytes: number
  cpuSeconds: number
  cpuPercent: number
  /** Adopted by init or a subreaper: nothing in the session is waiting for it any more. */
  orphaned: boolean
}

/** Every tree one session launched. */
export interface AgentProcessGroup {
  key: string
  title: string
  cwd?: string
  sessionFile?: string
  sessionId?: string
  session?: RecentSession
  trees: AgentProcessTree[]
  processCount: number
  rssBytes: number
  cpuPercent: number
}

export interface AgentProcessTotals {
  processes: number
  trees: number
  sessions: number
  orphanedTrees: number
  rssBytes: number
  cpuPercent: number
}

/** Processes from the same session share a key; the file is preferred over the id. */
export function sessionKey(record: AgentProcessRecord): string {
  if (record.sessionFile) return `file:${record.sessionFile}`
  return `id:${record.sessionId ?? ''}`
}

/**
 * Groups a scan by session, then into process trees. A process starts its own tree when its
 * parent is not listed or belongs to another session, so a command one Livecraft instance's agent
 * ran inside another instance's process tree is attributed to the session that ran it.
 */
export function groupAgentProcesses(
  scan: Pick<AgentProcessScan, 'processes' | 'sessions'>,
): AgentProcessGroup[] {
  const byPid = new Map(scan.processes.map((record) => [record.pid, record]))
  const children = new Map<number, AgentProcessRecord[]>()
  const roots: AgentProcessRecord[] = []
  for (const record of scan.processes) {
    const parent = byPid.get(record.parentPid)
    if (!parent || sessionKey(parent) !== sessionKey(record) || parent.pid === record.pid) {
      roots.push(record)
      continue
    }
    const siblings = children.get(parent.pid)
    if (siblings) siblings.push(record)
    else children.set(parent.pid, [record])
  }

  const sessions = new Map(scan.sessions.map((session) => [session.sessionPath, session]))
  const groups = new Map<string, AgentProcessGroup>()
  for (const root of roots) {
    const key = sessionKey(root)
    const tree = buildTree(root, children)
    const group = groups.get(key) ?? createGroup(key, root, sessions)
    group.trees.push(tree)
    group.processCount += tree.members.length
    group.rssBytes += tree.rssBytes
    group.cpuPercent += tree.cpuPercent
    groups.set(key, group)
  }
  for (const group of groups.values()) group.trees.sort(compareTrees)
  return [...groups.values()].sort((left, right) =>
    right.rssBytes - left.rssBytes || left.title.localeCompare(right.title)
  )
}

function buildTree(
  root: AgentProcessRecord,
  children: Map<number, AgentProcessRecord[]>,
): AgentProcessTree {
  const members: AgentProcessMember[] = []
  const visit = (record: AgentProcessRecord, depth: number): void => {
    members.push({ record, depth })
    const ordered = [...(children.get(record.pid) ?? [])].sort((left, right) =>
      left.startTicks - right.startTicks || left.pid - right.pid
    )
    for (const child of ordered) visit(child, depth + 1)
  }
  visit(root, 0)
  return {
    root,
    members,
    rssBytes: members.reduce((total, { record }) => total + (record.rssBytes ?? 0), 0),
    cpuSeconds: members.reduce((total, { record }) => total + (record.cpuSeconds ?? 0), 0),
    cpuPercent: members.reduce((total, { record }) => total + (record.cpuPercent ?? 0), 0),
    orphaned: root.parentPid === 1 || reaperNames.has(root.parentName ?? ''),
  }
}

function createGroup(
  key: string,
  root: AgentProcessRecord,
  sessions: Map<string, RecentSession>,
): AgentProcessGroup {
  const session = root.sessionFile ? sessions.get(root.sessionFile) : undefined
  const cwd = session?.cwd ?? root.cwd
  return {
    key,
    title: session?.name.trim() || fallbackSessionTitle(root),
    ...(cwd === undefined ? {} : { cwd }),
    ...(root.sessionFile === undefined ? {} : { sessionFile: root.sessionFile }),
    ...(root.sessionId === undefined ? {} : { sessionId: root.sessionId }),
    ...(session === undefined ? {} : { session }),
    trees: [],
    processCount: 0,
    rssBytes: 0,
    cpuPercent: 0,
  }
}

/** A session Pi's directory no longer holds (or an isolated one) is named by its file or id. */
function fallbackSessionTitle(record: AgentProcessRecord): string {
  const file = record.sessionFile?.split(/[\\/]/).at(-1)?.replace(/\.jsonl$/, '')
  if (file) return file
  return record.sessionId ? `Session ${record.sessionId.slice(0, 8)}` : 'Unknown session'
}

function compareTrees(left: AgentProcessTree, right: AgentProcessTree): number {
  return right.rssBytes - left.rssBytes || left.root.startTicks - right.root.startTicks
}

export function summarizeAgentProcesses(groups: AgentProcessGroup[]): AgentProcessTotals {
  const trees = groups.flatMap((group) => group.trees)
  return {
    processes: groups.reduce((total, group) => total + group.processCount, 0),
    trees: trees.length,
    sessions: groups.length,
    orphanedTrees: trees.filter((tree) => tree.orphaned).length,
    rssBytes: groups.reduce((total, group) => total + group.rssBytes, 0),
    cpuPercent: groups.reduce((total, group) => total + group.cpuPercent, 0),
  }
}

/**
 * The command a person would recognise in a narrow row: Pi's bash tool wraps every command in
 * `bash -c`, so the script is shown instead of the shell, without the `cd` prefix agents add, and
 * long absolute paths are cut to their last segment. The full command line stays copyable.
 */
export function displayCommand(record: AgentProcessRecord): string {
  const script = shellCommandPattern.exec(record.command)?.[1]
  if (script) return script.replace(leadingCdPattern, '') || script
  const [executable = '', ...rest] = record.command.split(' ')
  const name = executable.split('/').at(-1) || executable
  return [name, ...rest.map((argument) => argument.replace(longPathPattern, '…/$1'))].join(' ')
}

/** Dot state shared with the other diagnostics panels. */
export function treeState(tree: AgentProcessTree): string {
  if (tree.members.some(({ record }) => record.state === 'Z' || record.state === 'T')) {
    return 'stopped'
  }
  return tree.cpuPercent >= busyCpuPercent
      || tree.members.some(({ record }) => record.state === 'R')
    ? 'running'
    : 'idle'
}

/** The same state vocabulary for one process, used by the flat grid. */
export function treeRecordState(record: AgentProcessRecord): string {
  if (record.state === 'Z' || record.state === 'T') return 'stopped'
  return record.state === 'R' || (record.cpuPercent ?? 0) >= busyCpuPercent ? 'running' : 'idle'
}

export function formatCpuPercent(percent: number | undefined): string {
  if (percent === undefined) return '—'
  if (percent < 0.1) return '0%'
  return percent < 10 ? `${percent.toFixed(1)}%` : `${Math.round(percent)}%`
}

/** Removes processes a kill ended, keeping the rest of the scan as it was read. */
export function withoutProcesses(
  scan: AgentProcessScan,
  pids: readonly number[],
): AgentProcessScan {
  const ended = new Set(pids)
  return { ...scan, processes: scan.processes.filter((record) => !ended.has(record.pid)) }
}
