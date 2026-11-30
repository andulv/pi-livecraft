import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtemp, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test, { type TestContext } from 'node:test'
import { getGitWorktreeRoot } from '../server/features/git/git.ts'
import {
  createProject,
  ProjectCreationError,
  projectBreadcrumbs,
} from '../server/features/projects/projects.ts'

async function temporaryParent(t: TestContext): Promise<string> {
  const path = await realpath(await mkdtemp(join(tmpdir(), 'livecraft-projects-')))
  t.after(() => rm(path, { force: true, recursive: true }))
  return path
}

test('creates plain and unborn Git projects without touching their parent', async (t) => {
  const parent = await temporaryParent(t)
  const folder = await createProject({ parentPath: parent, name: 'Plain folder', mode: 'folder' })
  assert.deepEqual(folder, {
    kind: 'folder',
    root: join(parent, 'Plain folder'),
    workspaces: [{ path: join(parent, 'Plain folder'), branch: null, main: true }],
  })
  assert.equal(await getGitWorktreeRoot(folder.root), null)
  const git = await createProject({ parentPath: parent, name: 'Empty repo', mode: 'init' })
  assert.equal(git.kind, 'git')
  assert.deepEqual(git.workspaces.map(({ path }) => path), [git.root])
  assert.equal(await getGitWorktreeRoot(git.root), git.root)
  const nested = await createProject({ parentPath: git.root, name: 'Nested notes', mode: 'folder' })
  assert.equal(nested.kind, 'folder')
  assert.equal(await getGitWorktreeRoot(nested.root), git.root)
  assert.deepEqual(projectBreadcrumbs(nested.root, parent).map(({ name }) => name), [
    'Home',
    'Empty repo',
    'Nested notes',
  ])
})

test('clones a local repository and leaves existing destinations unchanged', async (t) => {
  const parent = await temporaryParent(t)
  const source = await createProject({ parentPath: parent, name: 'source', mode: 'init' })
  await writeFile(join(source.root, 'example.txt'), 'keep me')
  const git = (...args: string[]): void => {
    execFileSync('git', args, { cwd: source.root, stdio: 'ignore' })
  }
  git('add', 'example.txt')
  git(
    '-c',
    'user.name=Test',
    '-c',
    'user.email=test@example.invalid',
    '-c',
    'commit.gpgSign=false',
    'commit',
    '-m',
    'First commit',
  )
  const clone = await createProject({
    parentPath: parent,
    name: 'clone',
    mode: 'clone',
    repositoryUrl: './source',
  })
  assert.equal(clone.kind, 'git')
  assert.equal(await readFile(join(clone.root, 'example.txt'), 'utf8'), 'keep me')
  await assert.rejects(
    createProject({ parentPath: parent, name: 'clone', mode: 'init' }),
    (error: unknown) => error instanceof ProjectCreationError && error.conflict,
  )
  assert.equal(await readFile(join(clone.root, 'example.txt'), 'utf8'), 'keep me')
})

test('rejects path-like names and releases an empty destination after a failed clone', async (t) => {
  const parent = await temporaryParent(t)
  for (const name of ['..', '../escape', 'C:drive', 'a\\b']) {
    await assert.rejects(
      createProject({ parentPath: parent, name, mode: 'folder' }),
      /Enter a folder name/,
    )
  }
  await assert.rejects(
    createProject({ parentPath: parent, name: 'retry', mode: 'clone', repositoryUrl: './missing' }),
    /Could not clone the repository/,
  )
  await assert.rejects(stat(join(parent, 'retry')), { code: 'ENOENT' })
})
