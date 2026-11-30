import assert from 'node:assert/strict'
import test from 'node:test'
import {
  projectFromDetails,
  projectId,
  repositoryProjectName,
  worktreeColor,
} from '../src/features/workspace/project-definition.ts'

test('creates stable URL-safe project identities and colors', () => {
  const root = '/home/user/source/example'
  const first = projectFromDetails({ root, kind: 'git' })
  const second = projectFromDetails({ root, kind: 'git' })

  assert.equal(first.id, projectId(root))
  assert.match(first.id, /^project-[a-f0-9]{8}$/)
  assert.match(first.color, /^#[a-f0-9]{6}$/i)
  assert.deepEqual(first, second)
  assert.equal(first.name, 'example')
})

test('uses the repository root rather than its display name as identity', () => {
  assert.notEqual(projectId('/source/one/example'), projectId('/source/two/example'))
})

test('uses a stable distinct color for a linked worktree', () => {
  const projectRoot = '/source/example'
  const mainColor = '#3c6fa8'
  const linked = worktreeColor(projectRoot, '/source/example-feature', mainColor)

  assert.equal(worktreeColor(projectRoot, projectRoot, mainColor), mainColor)
  assert.notEqual(linked, mainColor)
  assert.equal(worktreeColor(projectRoot, '/source/example-feature', mainColor), linked)
})

test('allocates a different palette color to registered projects', () => {
  const first = projectFromDetails({ root: '/source/one', kind: 'git' })
  const second = projectFromDetails({ root: '/source/two', kind: 'folder' }, [first])
  assert.notEqual(first.color, second.color)
})

test('a plain folder keeps the same identity and colour if registered as Git later', () => {
  const root = '/source/plain'
  const folder = projectFromDetails({ root, kind: 'folder' })
  const git = projectFromDetails({ root, kind: 'git' }, [folder])
  assert.equal(folder.kind, 'folder')
  assert.equal(git.kind, undefined)
  assert.equal(git.id, folder.id)
  assert.equal(git.color, folder.color)
})

test('suggests names from clone URLs, SSH shorthand and local paths', () => {
  assert.equal(repositoryProjectName('https://example.com/team/toolbox.git'), 'toolbox')
  assert.equal(repositoryProjectName('ssh://git@example.com:22/team/toolbox.git'), 'toolbox')
  assert.equal(repositoryProjectName('git@example.com:toolbox.git'), 'toolbox')
  assert.equal(repositoryProjectName('C:\\source\\toolbox'), 'toolbox')
  assert.equal(repositoryProjectName('https://example.com'), '')
})
