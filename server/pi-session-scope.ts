import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { readdir } from 'node:fs/promises'
import { join } from 'node:path'
import type { PiLauncherInvocation } from './pi-launcher.ts'

/**
 * systemd scopes for Pi processes: the one cgroup each persistent Pi process and everything it
 * starts belong to. Membership is a kernel fact that survives a cleared environment and adoption
 * by a reaper, which the session marker in `environ` is not, so the process panel can list and
 * end what a session launched. Nothing here ends processes when a Pi process exits: a scope
 * stays alive while any member does and is removed by systemd once the last one is gone.
 *
 * `systemd-run --scope` creates the unit and then execs the command, so the process the manager
 * spawned stays Pi itself: its pid, exit status, and signals are unchanged, and only the cgroup
 * is new around it.
 */

const disableVariable = 'PI_LIVECRAFT_SESSION_SCOPES'
const probeTimeoutMs = 5_000

/** One scope, named here and placed under the user's `app.slice` once systemd created it. */
export interface SessionScope {
  unit: string
  /** The cgroup v2 directory of the scope; its `cgroup.procs` lists every member. */
  cgroupDirectory: string
}

export interface NamedSessionScope extends SessionScope {
  sessionId: string
}

function scopeToken(): string {
  return randomUUID().replaceAll('-', '').slice(0, 8)
}

/** `livecraft-<sessionId>-<token>.scope`; the token keeps one scope per Pi process. */
export function sessionScopeUnit(sessionId: string, token: string): string {
  return `livecraft-${sessionId}-${token}.scope`
}

/** The session a scope was started for, or null for any other unit. */
export function parseSessionScopeUnit(unit: string): { sessionId: string } | null {
  const match = /^livecraft-(.+)-[0-9a-f]{8}\.scope$/.exec(unit)
  return match ? { sessionId: match[1] } : null
}

/** Where `systemd-run --user --scope` places transient scopes for this user. */
export function userScopeDirectory(uid: number, cgroupRoot = '/sys/fs/cgroup'): string {
  return join(cgroupRoot, 'user.slice', `user-${uid}.slice`, `user@${uid}.service`, 'app.slice')
}

export function createSessionScope(
  sessionId: string,
  uid: number | undefined = process.getuid?.(),
  cgroupRoot?: string,
): SessionScope {
  if (uid === undefined) throw new Error('Session scopes need a user id.')
  const unit = sessionScopeUnit(sessionId, scopeToken())
  return { unit, cgroupDirectory: join(userScopeDirectory(uid, cgroupRoot), unit) }
}

/**
 * Starts the resolved Pi invocation inside a scope. `--` keeps systemd-run from reading Pi's
 * own flags as its options; everything after it stays argument-array data.
 */
export function scopedLauncher(launcher: PiLauncherInvocation, unit: string): PiLauncherInvocation {
  return {
    command: 'systemd-run',
    argsPrefix: [
      '--user',
      '--quiet',
      '--scope',
      `--unit=${unit}`,
      '--',
      launcher.command,
      ...launcher.argsPrefix,
    ],
  }
}

export async function probeSessionScopes(input: {
  env: NodeJS.ProcessEnv
  platform: NodeJS.Platform
  uid: number | undefined
  /** Creates and immediately releases a probe scope; the default runs `systemd-run`. */
  runScope?: (unit: string) => Promise<void>
  socketExists?: (path: string) => boolean
}): Promise<boolean> {
  if (input.platform !== 'linux' || input.uid === undefined) return false
  if (
    ['0', 'off', 'false', 'no'].includes((input.env[disableVariable] ?? '').trim().toLowerCase())
  ) {
    return false
  }
  const runtimeDirectory = input.env.XDG_RUNTIME_DIR
  if (!runtimeDirectory) return false
  if (!(input.socketExists ?? existsSync)(join(runtimeDirectory, 'systemd', 'private')))
    return false
  try {
    await (input.runScope ?? runScope)(sessionScopeUnit('probe', scopeToken()))
    return true
  } catch {
    return false
  }
}

async function runScope(unit: string): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    execFile(
      'systemd-run',
      ['--user', '--quiet', '--scope', '--unit', unit, 'true'],
      { timeout: probeTimeoutMs, windowsHide: true },
      (error: Error | null) => (error ? reject(error) : resolve()),
    )
  })
}

let probed: Promise<boolean> | undefined

/** Whether this manager can start Pi processes in scopes, answered once per process. */
export function sessionScopesAvailable(): Promise<boolean> {
  probed ??= probeSessionScopes({
    env: process.env,
    platform: process.platform,
    uid: process.getuid?.(),
  })
  return probed
}

/** The scope a new Pi process for this session gets, or undefined where scopes are unavailable. */
export async function sessionScopeFor(sessionId: string): Promise<SessionScope | undefined> {
  return (await sessionScopesAvailable()) ? createSessionScope(sessionId) : undefined
}

/** Every Livecraft scope of the user's `app.slice`, or an empty list without the cgroup hierarchy. */
export async function listSessionScopes(
  scopeDirectory = userScopeDirectory(process.getuid?.() ?? -1),
): Promise<NamedSessionScope[]> {
  const entries = await readdir(scopeDirectory).catch(() => [] as string[])
  const scopes: NamedSessionScope[] = []
  for (const entry of entries) {
    const parsed = parseSessionScopeUnit(entry)
    if (parsed) {
      scopes.push({
        unit: entry,
        sessionId: parsed.sessionId,
        cgroupDirectory: join(scopeDirectory, entry),
      })
    }
  }
  return scopes
}
