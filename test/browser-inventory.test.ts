import assert from 'node:assert/strict'
import test from 'node:test'
import { groupBrowserInventory } from '../src/features/browser/browser-inventory.ts'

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

const localBrowser = { id: 'local', name: 'local-browser' }

test('groups CLI browsers by registered worktrees, retains unknown workspaces, and favors the current workspace', () => {
  const groups = groupBrowserInventory(
    [
      { workspacePath: '/projects/two', sessions: [{ id: 'foreign', name: 'foreign-browser' }] },
      { workspacePath: '/worktrees/topic', sessions: [localBrowser] },
      { workspacePath: '/projects/one', sessions: [{ id: 'main', name: 'main-browser' }] },
      { workspacePath: '/projects/two/nested', sessions: [{ id: 'other', name: 'unregistered' }] },
    ],
    projects,
    { projectId: 'one', workspacePath: '/worktrees/topic', provisional: localBrowser },
  )

  assert.deepEqual(groups.map(({ project }) => project?.id), ['one', 'two', undefined])
  assert.deepEqual(groups[0].workspaces, [
    { workspacePath: '/worktrees/topic', current: true, branch: 'topic', sessions: [localBrowser] },
    {
      workspacePath: '/projects/one',
      current: false,
      branch: 'main',
      sessions: [{ id: 'main', name: 'main-browser' }],
    },
  ])
  assert.deepEqual(groups[2].workspaces.map(({ workspacePath }) => workspacePath), [
    '/projects/two/nested',
  ])
})

test('keeps the current workspace available for local actions when discovery has no browsers there', () => {
  const current = { projectId: 'two', workspacePath: '/projects/two' }
  const [empty] = groupBrowserInventory([], projects, current)
  assert.equal(empty.project?.id, 'two')
  assert.deepEqual(empty.workspaces[0].sessions, [])
  const [provisional] = groupBrowserInventory([], projects, {
    ...current,
    provisional: localBrowser,
  })
  assert.deepEqual(provisional.workspaces[0].sessions, [localBrowser])
})
