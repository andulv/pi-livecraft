import assert from 'node:assert/strict'
import test from 'node:test'
import {
  browserDiscoveryCadence,
  matchWorkspaceProject,
  sameBrowserInventory,
} from '../src/features/browser/browser-inventory.ts'

test('inventory polls preserve identical rows but detect changes, including tab order', () => {
  const sessions = [{ id: 'a', name: 'first' }]
  const tabs = [{ id: 'one', title: 'Title', url: 'about:blank' }, {
    id: 'two',
    title: 'Other',
    url: 'about:blank',
  }]
  assert.equal(sameBrowserInventory(undefined, []), false)
  assert.equal(sameBrowserInventory([], []), true)
  assert.equal(sameBrowserInventory(sessions, structuredClone(sessions)), true)
  assert.equal(sameBrowserInventory(sessions, [{ id: 'a', name: 'second' }]), false)
  assert.equal(sameBrowserInventory(sessions, []), false)
  assert.equal(sameBrowserInventory(tabs, structuredClone(tabs)), true)
  assert.equal(sameBrowserInventory(tabs, tabs.toReversed()), false)
  for (const key of ['id', 'title', 'url']) {
    assert.equal(sameBrowserInventory(tabs, tabs.map(tab => ({ ...tab, [key]: 'changed' }))), false)
  }
})

test('only stable session lists back off, never recovery or a fresh mount', () => {
  const next = browserDiscoveryCadence()
  const sessions = [{ id: 'a', name: 'first' }]
  assert.deepEqual([next([]), next([]), next([]), next([])], [5000, 10000, 15000, 15000])
  assert.equal(next(sessions), 5000)
  assert.equal(next(structuredClone(sessions)), 10000)
  assert.equal(next(undefined), 5000)
  assert.equal(next(sessions), 5000)
  assert.equal(browserDiscoveryCadence()(sessions), 5000)
  const recover = browserDiscoveryCadence('a')
  assert.deepEqual([recover(sessions), recover(sessions), recover(sessions)], [5000, 5000, 5000])
})

const projects = [
  {
    id: 'one',
    name: 'First project',
    root: '/projects/one',
    workspaces: [
      { path: '/projects/one', branch: 'main', main: true },
      { path: '/worktrees/topic', branch: 'topic', main: false },
    ],
  },
  { id: 'two', name: 'Other project', root: '/projects/two', workspaces: [] },
]

test('matches a worktree to its registered project by canonical path', () => {
  const current = { projectId: 'one', workspacePath: '/worktrees/topic' }
  assert.deepEqual(matchWorkspaceProject(projects, current, '/worktrees/topic'), {
    project: projects[0],
    branch: 'topic',
  })
  assert.deepEqual(matchWorkspaceProject(projects, current, '/projects/one'), {
    project: projects[0],
    branch: 'main',
  })
  assert.deepEqual(matchWorkspaceProject(projects, current, '/projects/two'), {
    project: projects[1],
    branch: undefined,
  })
})

test('an unregistered workspace has no project and no branch', () => {
  assert.deepEqual(
    matchWorkspaceProject(
      projects,
      { projectId: 'one', workspacePath: '/projects/one' },
      '/tmp/scratch',
    ),
    { project: undefined, branch: undefined },
  )
})

test('the current workspace keeps its project before the worktree list loads', () => {
  const match = matchWorkspaceProject(
    [{ id: 'two', name: 'Other project', root: '/projects/two', workspaces: [] }],
    { projectId: 'two', workspacePath: '/projects/two/feature' },
    '/projects/two/feature',
  )
  assert.equal(match.project?.id, 'two')
  assert.equal(match.branch, undefined)
})
