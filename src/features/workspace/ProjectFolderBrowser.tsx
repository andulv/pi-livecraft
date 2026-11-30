import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
} from 'react'
import type { ProjectDirectoryListing } from '../../../shared/types.ts'
import { listProjectDirectories } from '../../api.ts'

interface ProjectFolderBrowserProps {
  purpose: 'add' | 'parent'
  initialPath: string
  busy: boolean
  submitError: string
  onCancel: () => void
  onConfirm: (listing: ProjectDirectoryListing) => void
}

export function ProjectFolderBrowser({
  purpose,
  initialPath,
  busy,
  submitError,
  onCancel,
  onConfirm,
}: ProjectFolderBrowserProps) {
  const [listing, setListing] = useState<ProjectDirectoryListing | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [editMode, setEditMode] = useState<'select' | 'append' | null>(null)
  const [showHidden, setShowHidden] = useState(false)
  const [activeRow, setActiveRow] = useState(0)
  const [path, setPath] = useState(initialPath)
  const requests = useRef({ version: 0 })
  const focusAfterNavigation = useRef(false)
  const rowsRef = useRef<HTMLElement>(null)
  const editRef = useRef<HTMLButtonElement>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  const confirmRef = useRef<HTMLButtonElement>(null)

  const navigate = useCallback(async (target: string, initial = false): Promise<void> => {
    const version = ++requests.current.version
    setLoading(true)
    setError('')
    try {
      const next = await listProjectDirectories(target, purpose).catch((cause: unknown) => {
        if (initial && target !== '~') return listProjectDirectories('~', purpose)
        throw cause
      })
      if (version !== requests.current.version) return
      focusAfterNavigation.current = !initial
      setListing(next)
      setActiveRow(0)
      if (!initial) setEditMode(null)
    } catch (cause) {
      if (version === requests.current.version) {
        setError(cause instanceof Error ? cause.message : String(cause))
      }
    } finally {
      if (version === requests.current.version) setLoading(false)
    }
  }, [purpose])

  useEffect(() => {
    const requestState = requests.current
    void navigate(initialPath, true)
    return () => {
      requestState.version++
    }
  }, [initialPath, navigate])

  useLayoutEffect(() => {
    if (!listing) return
    if (rowsRef.current) rowsRef.current.scrollTop = 0
    if (focusAfterNavigation.current) {
      focusAfterNavigation.current = false
      const target = rowsRef.current?.querySelector('button') ?? confirmRef.current
      target?.focus()
    }
  }, [listing])

  useLayoutEffect(() => {
    const input = inputRef.current
    if (!editMode || !input) return
    input.focus()
    if (editMode === 'select') input.select()
    else input.setSelectionRange(input.value.length, input.value.length)
  }, [editMode])

  function editPath(mode: 'select' | 'append'): void {
    setPath(listing?.path ?? initialPath)
    setEditMode(mode)
  }

  function onRowKeyDown(event: KeyboardEvent<HTMLElement>): void {
    const rows = Array.from(event.currentTarget.querySelectorAll('button'))
    const index = rows.findIndex((row) => row === event.target)
    if (index < 0 || !['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return
    event.preventDefault()
    const next = event.key === 'Home' ? 0 : event.key === 'End'
      ? rows.length - 1
      : Math.max(0, Math.min(rows.length - 1, index + (event.key === 'ArrowDown' ? 1 : -1)))
    rows[next]?.focus()
  }

  const directories = showHidden
    ? listing?.directories
    : listing?.directories.filter(({ name }) => !name.startsWith('.'))
  const count = directories?.length
  const breadcrumbs = listing?.breadcrumbs ?? []
  const nested = listing?.gitRoot && listing.gitRoot !== listing.path ? listing.gitRoot : null
  const title = purpose === 'add' ? 'Add folder' : 'Choose parent folder'

  return (
    <>
      <header className='project-picker-heading'>
        <div className='project-folder-heading-copy'>
          <h2 id='project-picker-title' tabIndex={-1}>{title}</h2>
          {count !== undefined && <span>{count} {count === 1 ? 'folder' : 'folders'}</span>}
        </div>
        <button
          aria-pressed={showHidden}
          className='quiet project-folder-hidden-toggle'
          disabled={busy}
          onClick={() => {
            setShowHidden(!showHidden)
            setActiveRow(0)
            if (rowsRef.current) rowsRef.current.scrollTop = 0
          }}
          type='button'
        >
          Show hidden
        </button>
      </header>
      <div className='project-folder-body'>
        <div className='project-folder-location'>
          <button
            aria-label='Parent folder'
            className='project-folder-up'
            disabled={!listing?.parentPath || busy}
            onClick={() => listing?.parentPath && void navigate(listing.parentPath)}
            title='Parent folder'
            type='button'
          >
            ↑
          </button>
          {editMode
            ? (
              <form
                className='project-folder-path-edit'
                onSubmit={(event) => {
                  event.preventDefault()
                  if (path.trim() && !busy) void navigate(path)
                }}
              >
                <input
                  aria-label='Folder path'
                  aria-invalid={Boolean(error)}
                  aria-describedby={error ? 'project-folder-error' : undefined}
                  autoComplete='off'
                  disabled={busy}
                  onChange={(event) => {
                    setPath(event.target.value)
                    setError('')
                  }}
                  onKeyDown={(event) => {
                    if (event.key !== 'Escape') return
                    event.preventDefault()
                    setEditMode(null)
                    setError('')
                    requestAnimationFrame(() => editRef.current?.focus())
                  }}
                  ref={inputRef}
                  spellCheck={false}
                  value={path}
                />
                <button disabled={!path.trim() || busy} type='submit'>Go</button>
              </form>
            )
            : (
              <>
                <nav aria-label='Folder path' className='project-folder-crumbs'>
                  {breadcrumbs.map((crumb, index) => {
                    if (breadcrumbs.length > 4 && index > 0 && index < breadcrumbs.length - 2) {
                      return index === 1
                        ? <span aria-hidden='true' key={crumb.path}>› …</span>
                        : null
                    }
                    return index === breadcrumbs.length - 1
                      ? (
                        <strong aria-current='location' key={crumb.path} title={crumb.path}>
                          {index > 0 && '› '}
                          {crumb.name}
                        </strong>
                      )
                      : (
                        <button
                          className='quiet'
                          disabled={busy}
                          key={crumb.path}
                          onClick={() => void navigate(crumb.path)}
                          title={crumb.path}
                          type='button'
                        >
                          {index > 0 && '› '}
                          {crumb.name}
                        </button>
                      )
                  })}
                  <button
                    aria-label='Edit path at end'
                    className='quiet project-folder-path-space'
                    disabled={busy}
                    onClick={() => editPath('append')}
                    tabIndex={-1}
                    type='button'
                  />
                </nav>
                <button
                  className='quiet'
                  disabled={busy}
                  onClick={() => editPath('select')}
                  ref={editRef}
                  type='button'
                >
                  Edit path
                </button>
              </>
            )}
        </div>
        {error && (
          <p className='project-picker-error' id='project-folder-error' role='alert'>{error}</p>
        )}
        <section
          aria-busy={loading}
          aria-label='Subfolders'
          className='project-folder-rows'
          onKeyDown={onRowKeyDown}
          ref={rowsRef}
        >
          {directories?.map((directory, index) => (
            <button
              className='project-folder-row'
              disabled={busy}
              key={directory.path}
              onClick={() => void navigate(directory.path)}
              onFocus={() => setActiveRow(index)}
              tabIndex={index === activeRow ? 0 : -1}
              title={directory.name}
              type='button'
            >
              <svg
                aria-hidden='true'
                fill='none'
                height='15'
                stroke='currentColor'
                strokeWidth='1.6'
                viewBox='0 0 24 24'
                width='15'
              >
                <path d='M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z' />
              </svg>
              <span>{directory.name}</span>
              <span aria-hidden='true'>›</span>
            </button>
          ))}
          {!listing && loading && (
            <p className='project-folder-empty' role='status'>Loading folders…</p>
          )}
          {listing && count === 0 && <p className='project-folder-empty'>No subfolders</p>}
        </section>
        {nested && (
          <div className='project-folder-repository'>
            <span>Inside a Git repository</span>
            <button
              className='quiet'
              disabled={busy}
              onClick={() => void navigate(nested)}
              type='button'
            >
              Go to repository root
            </button>
          </div>
        )}
        {submitError && <p className='project-picker-error' role='alert'>{submitError}</p>}
      </div>
      <footer className='project-picker-footer'>
        <div className='project-folder-current'>
          <small>Current folder</small>
          <div className='project-picker-path' aria-live='polite' title={listing?.path}>
            {listing?.path ?? '—'}
          </div>
        </div>
        <div className='project-picker-actions'>
          <button disabled={busy} onClick={onCancel} type='button'>Cancel</button>
          <button
            className='primary'
            disabled={busy || loading || !listing}
            onClick={() => listing && onConfirm(listing)}
            ref={confirmRef}
            type='button'
          >
            {purpose === 'parent' ? 'Use this folder' : busy ? 'Adding…' : 'Add this folder'}
          </button>
        </div>
      </footer>
    </>
  )
}
