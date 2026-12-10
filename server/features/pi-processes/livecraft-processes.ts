import { readlink, readdir, readFile, realpath } from 'node:fs/promises'
import { basename, dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { clockTicksPerSecond, parseProcStatIdentity, readProcessUsage } from './process-snapshot.ts'
import type { LivecraftProcessRecord, LivecraftProcessRole } from '../../../shared/types.ts'

/**
 * Entry files that name a Livecraft process. The supervisor is listed before the manager so a
 * supervisor command line can never be read as a manager one.
 */
const entryRoles: Array<{ entry: string; role: LivecraftProcessRole }> = [
  { entry: 'server/manager-supervisor.ts', role: 'supervisor' },
  { entry: 'server/manager.ts', role: 'manager' },
  { entry: 'server/backend.ts', role: 'backend' },
  { entry: 'server/dev-watcher.ts', role: 'backend-watcher' },
]

/**
 * `node --watch server/backend.ts`, which `server/dev-watcher.ts` replaced, is a watcher as well,
 * not the process serving requests.
 */
const watchFlag = '--watch'

/** Binaries that mean "the Vite dev server" when run from this checkout. */
const devServerExecutables = new Set(['vite', 'vite.js', 'vite.mjs'])

/** Display order for the panel; the process the user watches most often comes first. */
const roleOrder: LivecraftProcessRole[] = [
  'manager',
  'supervisor',
  'backend',
  'backend-watcher',
  'dev-server',
]

export interface LivecraftProcessScan {
  processes: LivecraftProcessRecord[]
  /** Why the list is empty, e.g. a platform without `/proc`. */
  sampleError?: string
}

/**
 * Finds the Livecraft processes serving this checkout by reading `/proc`. A process qualifies only
 * when its working directory is this checkout and its command line names one of the entry files,
 * which keeps another checkout or an unrelated Node process out of the panel.
 *
 * This is discovery, not supervision: the backend never signals these processes, and the manager
 * keeps its own guarded restart.
 */
export async function scanLivecraftProcesses(options: {
  /** Real path of this checkout; defaults to the repository this module lives in. */
  repoRoot?: string
  procDirectory?: string
  platform?: NodeJS.Platform
} = {}): Promise<LivecraftProcessScan> {
  const procDirectory = options.procDirectory ?? '/proc'
  if ((options.platform ?? process.platform) !== 'linux') {
    return {
      processes: [],
      sampleError: 'Livecraft process discovery reads /proc, which this platform does not provide.',
    }
  }
  const [repoRoot, bootSeconds] = await Promise.all([
    resolveRepoRoot(options.repoRoot),
    readBootSeconds(procDirectory),
  ])
  if (repoRoot === null || bootSeconds === null) {
    return {
      processes: [],
      sampleError: 'Livecraft process discovery could not read this checkout or the boot time.',
    }
  }

  const pids = await readdir(procDirectory)
    .then((entries) => entries.filter((name) => /^\d+$/.test(name)).map(Number))
    .catch(() => [] as number[])
  const processes: LivecraftProcessRecord[] = []
  for (const pid of pids) {
    const record = await readLivecraftProcess(pid, repoRoot, procDirectory, bootSeconds)
    if (record) processes.push(record)
  }
  return {
    processes: processes.sort(
      (left, right) =>
        roleOrder.indexOf(left.role) - roleOrder.indexOf(right.role)
        || left.startedAt - right.startedAt
        || left.pid - right.pid,
    ),
  }
}

async function readLivecraftProcess(
  pid: number,
  repoRoot: string,
  procDirectory: string,
  bootSeconds: number,
): Promise<LivecraftProcessRecord | null> {
  const procPath = `${procDirectory}/${pid}`
  try {
    const argv = (await readFile(`${procPath}/cmdline`, 'utf8')).split('\0').filter(Boolean)
    // Kernel threads and processes that exited mid-scan have no command line to classify.
    if (argv.length === 0) return null
    const cwd = await readlink(`${procPath}/cwd`)
    if (cwd !== repoRoot) return null
    const identified = classifyRole(argv)
    if (!identified) return null
    const identity = parseProcStatIdentity(await readFile(`${procPath}/stat`, 'utf8'))
    if (!identity) return null
    const usage = await readProcessUsage(pid, procDirectory)
    const executable = await readlink(`${procPath}/exe`).catch(() => '')
    return {
      pid,
      parentPid: identity.parentPid,
      role: identified.role,
      startedAt: Math.round((bootSeconds + identity.startTimeTicks / clockTicksPerSecond) * 1000),
      executable,
      entry: identified.entry,
      cwd,
      ...usage,
    }
  } catch {
    // A pid owned by another user, or one that exited during the scan, is simply not a row.
    return null
  }
}

/**
 * Maps a command line onto a Livecraft role. Shell wrappers pass a whole command string as one
 * argument, so each argument is also split into whitespace-separated tokens before it is matched.
 */
export function classifyRole(
  argv: string[],
): { role: LivecraftProcessRole; entry: string } | null {
  const tokens = argv.slice(1).flatMap((argument) => argument.split(/\s+/)).filter(Boolean)
  for (const token of tokens) {
    const match = entryRoles.find(({ entry }) => token.endsWith(entry))
    if (!match) continue
    const role = match.role === 'backend' && tokens.includes(watchFlag)
      ? 'backend-watcher'
      : match.role
    return { role, entry: token }
  }
  for (const token of tokens) {
    if (devServerExecutables.has(basename(token))) return { role: 'dev-server', entry: token }
  }
  return null
}

/** Seconds since boot, from the `btime` line that turns kernel tick start times into wall clock. */
export async function readBootSeconds(procDirectory: string): Promise<number | null> {
  try {
    const match = /^btime\s+(\d+)$/m.exec(await readFile(`${procDirectory}/stat`, 'utf8'))
    return match ? Number(match[1]) : null
  } catch {
    return null
  }
}

async function resolveRepoRoot(repoRoot: string | undefined): Promise<string | null> {
  const candidate = repoRoot
    ?? resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', '..')
  try {
    return await realpath(candidate)
  } catch {
    return null
  }
}
