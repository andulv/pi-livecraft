import { mkdir, realpath, rmdir } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import type { CreateProjectInput, DirectoryEntry, ProjectDetails } from '../../../shared/types.ts'
import { cloneProjectRepository, getGitProject, initProjectRepository } from '../git/git.ts'

export class ProjectCreationError extends Error {
  readonly conflict: boolean

  constructor(message: string, conflict = false) {
    super(message)
    this.conflict = conflict
  }
}

export function folderProject(root: string): ProjectDetails {
  return { kind: 'folder', root, workspaces: [{ path: root, main: true, branch: null }] }
}

/** Paths come from the server platform so drive roots, shares and literal backslashes work. */
export function projectBreadcrumbs(path: string, home: string): DirectoryEntry[] {
  const crumbs: DirectoryEntry[] = []
  let current = path
  for (;;) {
    crumbs.unshift({
      name: current === home ? 'Home' : basename(current) || current,
      path: current,
    })
    const parent = dirname(current)
    if (current === home || current === parent) return crumbs
    current = parent
  }
}

/** Reserves a brand-new child of a canonical parent before handing it to Git. */
export async function createProject(input: CreateProjectInput): Promise<ProjectDetails> {
  const name = input.name.trim()
  if (!name || name === '.' || name === '..' || /[\\/:]/.test(name) || name.includes('\0')) {
    throw new ProjectCreationError('Enter a folder name, not a path.')
  }
  if (input.mode === 'clone' && !input.repositoryUrl.trim()) {
    throw new ProjectCreationError('Enter a repository URL or local path.')
  }
  const destination = join(input.parentPath, name)
  try {
    await mkdir(destination)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') {
      throw new ProjectCreationError(
        'That destination already exists. Use Add folder instead.',
        true,
      )
    }
    throw new ProjectCreationError('Could not create the folder in this location.')
  }
  try {
    const root = await realpath(destination)
    if (input.mode === 'folder') return folderProject(root)
    if (input.mode === 'clone') {
      await cloneProjectRepository(input.parentPath, input.repositoryUrl.trim(), root)
    } else await initProjectRepository(root)
    const project = await getGitProject(root)
    if (!project) throw new Error('Git did not create a working repository.')
    return { ...project, kind: 'git' }
  } catch (error) {
    // Roll back only the empty reservation. Never delete directory contents.
    const removed = await rmdir(destination).then(() => true, () => false)
    const message = error instanceof Error ? error.message : 'Could not create the project.'
    throw new ProjectCreationError(
      removed ? message : `${message} The destination folder remains on disk.`,
    )
  }
}
