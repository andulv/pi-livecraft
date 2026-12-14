/**
 * Kept subagent sessions: runs whose processes were kept for follow-ups.
 *
 * The bookkeeping lives in the parent Pi process. A run that asked to be kept open is
 * remembered by its child session id, with its turn count and cost, and closed by an
 * idle timer; a follow-up that does not ask again ends it at once. If the parent
 * process exits first, the processes stay until a follow-up, the process panel, or the
 * browser's own idle timeout ends them.
 */
import { execFile } from 'node:child_process'
import { browserCliSessionName } from '../../shared/browser-session-name.ts'
import { browserCloseArgs } from './browser-cleanup.ts'

/** How long a kept session stays open after its last run. */
export const defaultKeptIdleMs = 15 * 60_000
const closeTimeoutMs = 3_000

export interface KeptRun {
  agentName: string
  totalTokens: number
  costUsd: number
  /** Whether this run asked to keep the session's processes for further follow-ups. */
  keepOpen: boolean
}

export interface KeptSessionState {
  agentName: string
  turns: number
  totalTokens: number
  costUsd: number
}

type Timer = ReturnType<typeof setTimeout>

export class KeptSessions {
  readonly #sessions = new Map<string, { state: KeptSessionState; timer?: Timer }>()

  readonly options: {
    idleMs: number
    /** Ends what the session left behind; called with the child session id and its browser name. */
    endSession: (sessionId: string, browserSession: string) => Promise<void>
    setTimer?: (callback: () => void, ms: number) => Timer
    clearTimer?: (timer: Timer) => void
  }

  constructor(options: KeptSessions['options']) {
    this.options = options
  }

  get(sessionId: string): KeptSessionState | undefined {
    return this.#sessions.get(sessionId)?.state
  }

  /**
   * Records a finished run. The first kept run opens the session; a run without
   * `keepOpen` ends it, whichever turn it is, because nothing is implied on follow-ups.
   */
  async record(sessionId: string, run: KeptRun): Promise<KeptSessionState & { ended: boolean }> {
    const existing = this.#sessions.get(sessionId)
    if (existing?.timer) this.#clear(existing.timer)
    const state: KeptSessionState = existing?.state ?? {
      agentName: run.agentName,
      turns: 0,
      totalTokens: 0,
      costUsd: 0,
    }
    state.turns += 1
    state.totalTokens += run.totalTokens
    state.costUsd += run.costUsd
    if (!run.keepOpen) {
      this.#sessions.delete(sessionId)
      await this.options.endSession(sessionId, browserCliSessionName(sessionId))
      return { ...state, ended: true }
    }
    const arm = this.options.setTimer
      ?? ((callback: () => void, ms: number) => setTimeout(callback, ms))
    const timer = arm(() => void this.end(sessionId), this.options.idleMs)
    timer.unref?.()
    this.#sessions.set(sessionId, { state, timer })
    return { ...state, ended: false }
  }

  /** Ends a kept session now; false when it was not open. */
  async end(sessionId: string): Promise<boolean> {
    const existing = this.#sessions.get(sessionId)
    if (!existing) return false
    if (existing.timer) this.#clear(existing.timer)
    this.#sessions.delete(sessionId)
    await this.options.endSession(sessionId, browserCliSessionName(sessionId))
    return true
  }

  #clear(timer: Timer): void {
    const cancel = this.options.clearTimer ?? ((handle: Timer) => clearTimeout(handle))
    cancel(timer)
  }
}

/**
 * Ends what a kept session left behind: its browser by name, then every process that
 * carries the child session's marker, through the backend route the process panel uses.
 * Both are best effort; a session that already lost its processes ends quietly.
 */
export async function endKeptSessionProcesses(
  sessionId: string,
  browserSession: string,
): Promise<void> {
  const args = browserCloseArgs(browserSession)
  if (args) {
    await new Promise<void>((resolve) => {
      execFile(
        'playwright-cli',
        args,
        { timeout: closeTimeoutMs, windowsHide: true },
        () => resolve(),
      )
    })
  }
  const port = process.env.PI_LIVECRAFT_BACKEND_PORT ?? '43121'
  await fetch(new URL('/api/agent-processes/kill', `http://127.0.0.1:${port}`), {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ sessionId }),
  })
    .then(
      (response) => response.arrayBuffer(),
      () => undefined,
    )
}
