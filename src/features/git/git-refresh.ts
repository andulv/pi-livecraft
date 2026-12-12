import type { GitSnapshot } from '../../../shared/types.ts'

/**
 * Pi's built-in tools that only read the workspace. Their completion cannot change Git state,
 * so it does not schedule a Git refresh; every other tool (`bash`, `edit`, `write`, extension
 * and sub-agent tools) may change files and does.
 */
const readOnlyTools = new Set(['read', 'grep', 'find', 'ls'])

/** Whether a finished tool call can have changed the workspace's Git state. */
export function toolMayChangeGitState(toolName: unknown): boolean {
  return typeof toolName !== 'string' || !readOnlyTools.has(toolName)
}

/** Keep one invalidation per displayed worktree. Hidden pages hold no timers. */
export class GitRefreshQueue {
  readonly #pending = new Map<string, ReturnType<typeof setTimeout> | undefined>()
  readonly #refresh: (path: string) => void
  #hidden = false

  readonly #paths: Set<string>

  constructor(paths: string[], refresh: (path: string) => void) {
    this.#paths = new Set(paths)
    this.#refresh = refresh
  }

  schedule(path: string): void {
    if (!this.#paths.has(path)) return
    this.cancel(path)
    this.#pending.set(
      path,
      this.#hidden ? undefined : setTimeout(() => {
        this.#pending.delete(path)
        this.#refresh(path)
      }, 250),
    )
  }

  cancel(path: string): void {
    clearTimeout(this.#pending.get(path))
    this.#pending.delete(path)
  }

  setHidden(hidden: boolean): void {
    if (this.#hidden === hidden) return
    this.#hidden = hidden
    for (const path of [...this.#pending.keys()]) this.schedule(path)
  }

  clear(): void {
    for (const path of this.#pending.keys()) this.cancel(path)
  }
}

/** Compare the ordered wire lists without serializing large worktrees on each refresh. */
export function sameGitSnapshot(previous: GitSnapshot | undefined, next: GitSnapshot): boolean {
  if (!previous) return false
  return previous.repository === next.repository && previous.root === next.root
    && previous.branch === next.branch && previous.worktree === next.worktree
    && previous.ahead === next.ahead && previous.behind === next.behind
    && previous.baseBranch === next.baseBranch && previous.baseAhead === next.baseAhead
    && previous.baseBehind === next.baseBehind
    && previous.files.length === next.files.length
    && previous.files.every((file, index) => {
      const other = next.files[index]
      return other && file.path === other.path && file.status === other.status
        && file.additions === other.additions && file.deletions === other.deletions
    })
    && sameCommits(previous.commits, next.commits)
    && sameCommits(previous.history, next.history)
}

function sameCommits(left: GitSnapshot['commits'], right: GitSnapshot['commits']): boolean {
  return left.length === right.length
    && left.every((commit, index) =>
      commit.hash === right[index]?.hash && commit.subject === right[index]?.subject
    )
}
