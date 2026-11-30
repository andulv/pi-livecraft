import { useLayoutEffect, useRef, useState } from 'react'
import type {
  CreateProjectInput,
  ProjectDetails,
  ProjectDirectoryListing,
} from '../../../shared/types.ts'
import { createProject, getProjectDetails } from '../../api.ts'
import { repositoryProjectName } from './project-definition.ts'
import { ProjectFolderBrowser } from './ProjectFolderBrowser.tsx'

export type ProjectPickerMode = 'add' | 'create'

const lastFolderKey = 'pi-livecraft.project-picker-path'
const gitOptions = [
  ['init', 'Init new repository'],
  ['clone', 'Clone existing repository'],
  ['folder', 'No git'],
] as const

export function ProjectPicker({ mode, onClose, onSelect }: {
  mode: ProjectPickerMode
  onClose: () => void
  onSelect: (project: ProjectDetails) => void
}) {
  const [page, setPage] = useState<ProjectPickerMode | 'parent'>(mode)
  const [parentPath, setParentPath] = useState(() =>
    window.localStorage.getItem(lastFolderKey) || '~'
  )
  const [gitMode, setGitMode] = useState<CreateProjectInput['mode']>('init')
  const [name, setName] = useState('')
  const [source, setSource] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const dialogRef = useRef<HTMLDialogElement>(null)
  const browseRef = useRef<HTMLButtonElement>(null)
  const suggestedName = useRef('')
  const returnToBrowse = useRef(false)

  useLayoutEffect(() => {
    const dialog = dialogRef.current
    if (!dialog) return
    dialog.showModal()
    return () => dialog.close()
  }, [])
  useLayoutEffect(() => {
    if (page === 'create' && returnToBrowse.current) {
      returnToBrowse.current = false
      browseRef.current?.focus()
    } else dialogRef.current?.querySelector('h2')?.focus()
  }, [page])

  function closePanel(): void {
    if (busy) return
    if (page === 'parent') {
      returnToBrowse.current = true
      setPage('create')
    } else onClose()
  }

  async function finish(
    work: () => Promise<ProjectDetails>,
    remember: (details: ProjectDetails) => string,
  ) {
    setBusy(true)
    setError('')
    try {
      const project = await work()
      window.localStorage.setItem(lastFolderKey, remember(project))
      onSelect(project)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setBusy(false)
    }
  }

  function confirmFolder(listing: ProjectDirectoryListing): void {
    if (page === 'parent') {
      setParentPath(listing.path)
      closePanel()
      return
    }
    const kind = listing.gitRoot === listing.path ? 'git' : 'folder'
    void finish(() => getProjectDetails(listing.path, 'projects:pick', kind), ({ root }) => root)
  }

  const clone = gitMode === 'clone'
  const separator = parentPath.startsWith('~') || parentPath.startsWith('/') ? '/' : '\\'
  const destination = `${parentPath}${parentPath.endsWith(separator) ? '' : separator}${
    name.trim() || '…'
  }`
  const canCreate = Boolean(name.trim() && (!clone || source.trim()))

  return (
    <dialog
      aria-labelledby='project-picker-title'
      className={`project-picker${page === 'create' ? '' : ' project-picker-browse'}`}
      onCancel={(event) => {
        event.preventDefault()
        closePanel()
      }}
      ref={dialogRef}
    >
      {page === 'create'
        ? (
          <form
            className='project-create-form'
            onSubmit={(event) => {
              event.preventDefault()
              if (!canCreate || busy) return
              const fields = { parentPath, name: name.trim() }
              void finish(
                () =>
                  createProject(
                    clone
                      ? { ...fields, mode: 'clone', repositoryUrl: source }
                      : { ...fields, mode: gitMode },
                  ),
                () => parentPath,
              )
            }}
          >
            <header className='project-picker-heading'>
              <h2 id='project-picker-title' tabIndex={-1}>New project</h2>
            </header>
            <div className='project-create-fields'>
              <fieldset disabled={busy}>
                <legend>Git</legend>
                <div className='project-create-options'>
                  {gitOptions.map(([value, label]) => (
                    <label key={value}>
                      <input
                        checked={gitMode === value}
                        name='project-git'
                        onChange={() => {
                          setGitMode(value)
                          setError('')
                        }}
                        type='radio'
                        value={value}
                      />
                      {label}
                    </label>
                  ))}
                </div>
              </fieldset>
              {clone && (
                <label>
                  Repository URL
                  <input
                    autoComplete='off'
                    className='project-picker-path'
                    disabled={busy}
                    onChange={(event) => {
                      const value = event.target.value
                      setSource(value)
                      if (!name || name === suggestedName.current) {
                        suggestedName.current = repositoryProjectName(value)
                        setName(suggestedName.current)
                      }
                      setError('')
                    }}
                    placeholder='https://github.com/owner/repository.git'
                    spellCheck={false}
                    value={source}
                  />
                </label>
              )}
              <label>
                Name
                <input
                  autoComplete='off'
                  disabled={busy}
                  onChange={(event) => {
                    setName(event.target.value)
                    suggestedName.current = ''
                    setError('')
                  }}
                  placeholder='my-project'
                  spellCheck={false}
                  value={name}
                />
              </label>
              <div className='project-create-parent'>
                <span id='project-create-parent-label'>Create in</span>
                <div>
                  <output
                    aria-labelledby='project-create-parent-label'
                    className='project-picker-path'
                  >
                    {parentPath}
                  </output>
                  <button
                    disabled={busy}
                    onClick={() => {
                      setPage('parent')
                      setError('')
                    }}
                    ref={browseRef}
                    type='button'
                  >
                    Browse…
                  </button>
                </div>
              </div>
              <div className='project-create-destination'>
                <small id='project-create-destination-label'>Destination</small>
                <output
                  aria-labelledby='project-create-destination-label'
                  className='project-picker-path'
                >
                  {destination}
                </output>
              </div>
              {error && <p className='project-picker-error' role='alert'>{error}</p>}
            </div>
            <footer className='project-picker-footer project-picker-actions'>
              <button disabled={busy} onClick={onClose} type='button'>Cancel</button>
              <button className='primary' disabled={busy || !canCreate} type='submit'>
                {clone
                  ? busy ? 'Cloning…' : 'Clone project'
                  : busy
                  ? 'Creating…'
                  : 'Create project'}
              </button>
            </footer>
          </form>
        )
        : (
          <ProjectFolderBrowser
            busy={busy}
            initialPath={parentPath}
            onCancel={closePanel}
            onConfirm={confirmFolder}
            purpose={page}
            submitError={error}
          />
        )}
    </dialog>
  )
}
