import { useEffect, useRef } from 'react'
import type { GitCommitSummary, GitSnapshot, GitWorkspace } from '../../../shared/types.ts'

interface WorktreeDetailsDialogProps {
  /** A plain folder has no Git snapshot, so the dialog narrows to path and activity. */
  folder: boolean
  workspace: GitWorkspace
  /** Compact snapshot for this path; absent while the first Git refresh is still running. */
  snapshot?: GitSnapshot
  /** mtime of the newest durable session in this workspace; 0 when it has none. */
  lastActivityAt: number
  onCopyPath: () => void
  onClose: () => void
}

/** The Git widget's History tab owns the full log; this dialog only orients the reader. */
const RECENT_COMMIT_LIMIT = 5

const activityFormat = new Intl.DateTimeFormat('en-US', { dateStyle: 'medium', timeStyle: 'short' })

/**
 * Read-only summary of one checkout: where it lives, what it tracks, and when it last saw work.
 * Every value comes from state the top bar already keeps, so the dialog starts instantly, needs
 * no request of its own, and follows Git refreshes while it stays open.
 */
export function WorktreeDetailsDialog({
  folder,
  workspace,
  snapshot,
  lastActivityAt,
  onCopyPath,
  onClose,
}: WorktreeDetailsDialogProps) {
  const closeRef = useRef<HTMLButtonElement>(null)
  const previousFocusRef = useRef<HTMLElement | null>(null)

  useEffect(() => {
    previousFocusRef.current = document.activeElement instanceof HTMLElement
      ? document.activeElement
      : null
    closeRef.current?.focus()
    return () => previousFocusRef.current?.focus()
  }, [])

  const branch = workspace.branch ?? 'Detached HEAD'
  const checkout = folder
    ? 'Local folder'
    : workspace.main
    ? 'Main checkout'
    : 'Linked worktree'

  return (
    <div
      className='modal-backdrop'
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose()
      }}
    >
      <div
        aria-labelledby='worktree-details-title'
        aria-modal='true'
        className='modal worktree-details-modal'
        onKeyDown={(event) => {
          if (event.key === 'Escape') {
            event.preventDefault()
            onClose()
          }
        }}
        onMouseDown={(event) => event.stopPropagation()}
        role='dialog'
      >
        <h2 id='worktree-details-title'>{folder ? 'Folder details' : 'Worktree details'}</h2>
        {!folder && (
          <p className='worktree-details-subtitle'>
            {workspace.main && <span className='worktree-details-kind'>Main</span>}
            <span>{branch}</span>
          </p>
        )}
        <dl className='worktree-details-facts'>
          <Fact code label='Path' value={workspace.path} wrap />
          <Fact label='Checkout' value={checkout} />
          {!folder && <Fact label='Branch' value={branch} />}
          {snapshot?.baseBranch && <Fact label='Base branch' value={snapshot.baseBranch} />}
          <Fact
            label='Last session activity'
            value={lastActivityAt > 0 ? activityFormat.format(lastActivityAt) : 'No sessions yet'}
          />
        </dl>
        {!folder && (
          <section aria-label='Git state' className='worktree-details-section'>
            <h3>Git state</h3>
            <GitFacts snapshot={snapshot} />
          </section>
        )}
        {!folder && snapshot && (
          <RecentCommits commits={snapshot.history.slice(0, RECENT_COMMIT_LIMIT)} />
        )}
        <div className='modal-actions'>
          <button onClick={onCopyPath} type='button'>Copy path</button>
          <button className='primary' onClick={onClose} ref={closeRef} type='button'>Close</button>
        </div>
      </div>
    </div>
  )
}

/** Counts and divergence for one checkout, compared the way its card compares. */
function GitFacts({ snapshot }: { snapshot?: GitSnapshot }) {
  if (!snapshot) {
    return <p className='worktree-details-empty'>Git status is still loading for this checkout.</p>
  }
  const comparison: [string, string] = snapshot.worktree
    ? snapshot.baseBranch
      ? [
        `Compared with ${snapshot.baseBranch}`,
        `${snapshot.baseAhead} ahead · ${snapshot.baseBehind} behind`,
      ]
      : ['Base branch', 'Unavailable']
    : snapshot.behind === null
    ? ['Tracked upstream', 'Not tracked']
    : ['Tracked upstream', `${snapshot.ahead} ahead · ${snapshot.behind} behind`]
  return (
    <dl className='worktree-details-facts'>
      <Fact label='Changed files' value={String(snapshot.files.length)} />
      <Fact label='Unpushed commits' value={String(snapshot.commits.length)} />
      <Fact label={comparison[0]} value={comparison[1]} wrap />
    </dl>
  )
}

function RecentCommits({ commits }: { commits: GitCommitSummary[] }) {
  return (
    <section aria-label='Recent commits' className='worktree-details-section'>
      <h3>Recent commits</h3>
      {commits.length === 0
        ? <p className='worktree-details-empty'>No commits yet.</p>
        : (
          <ul className='worktree-details-commits'>
            {commits.map(({ hash, subject }) => (
              <li className='worktree-details-commit' key={hash}>
                <code title={hash}>{hash.slice(0, 7)}</code>
                <span title={subject}>{subject}</span>
              </li>
            ))}
          </ul>
        )}
    </section>
  )
}

function Fact({
  code = false,
  label,
  value,
  wrap = false,
}: {
  code?: boolean
  label: string
  value: string
  wrap?: boolean
}) {
  return (
    <div>
      <dt>{label}</dt>
      <dd className={wrap ? 'wrap' : undefined} title={value}>
        {code ? <code>{value}</code> : value}
      </dd>
    </div>
  )
}
