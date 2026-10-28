import assert from 'node:assert/strict'
import test from 'node:test'
import {
  addFolderTab,
  folderTabLabel,
  MAX_FOLDER_TABS,
  readPersistedFolderTabs,
  removeFolderTab,
  writePersistedFolderTabs,
  type FolderTab,
} from '../src/features/workspace/folder-tabs.ts'

test('labels plan folders by their number prefix and keeps other names', () => {
  assert.equal(folderTabLabel('plan186-chat-steering-and-queued-followups'), 'plan186')
  assert.equal(folderTabLabel('plan042'), 'plan042')
  assert.equal(folderTabLabel('backlogs'), 'backlogs')
})

test('adds folder tabs, deduplicates, normalises the path, and bounds the list', () => {
  const tabs: FolderTab[] = []
  const first = addFolderTab(tabs, '.catherder/plans/plan186-chat-steering-and-queued-followups')
  assert.deepEqual(first, [{
    path: '.catherder/plans/plan186-chat-steering-and-queued-followups',
    label: 'plan186',
  }])
  assert.equal(
    addFolderTab(first, '.catherder/plans/plan186-chat-steering-and-queued-followups'),
    null,
  )
  // A trailing slash normalises to the already-present path.
  assert.equal(
    addFolderTab(first, '.catherder/plans/plan186-chat-steering-and-queued-followups/'),
    null,
  )
  assert.equal(addFolderTab(first, '../outside'), null)
  assert.equal(addFolderTab(first, ''), null)

  let grown = first
  for (let index = 2; index <= MAX_FOLDER_TABS; index += 1) {
    grown = addFolderTab(grown, `docs/folder${index}`) ?? grown
  }
  assert.equal(grown.length, MAX_FOLDER_TABS)
  assert.equal(addFolderTab(grown, 'docs/one-too-many'), null)
})

test('removes folder tabs by path and rejects unknown paths', () => {
  const tabs: FolderTab[] = [
    { path: 'docs/specs', label: 'specs' },
    { path: '.catherder/backlogs', label: 'backlogs' },
  ]
  assert.deepEqual(removeFolderTab(tabs, 'docs/specs'), [tabs[1]])
  assert.equal(removeFolderTab(tabs, 'missing'), null)
})

test('round-trips the per-workspace record and ignores malformed state', () => {
  const states = {
    '/ws/a': [{ path: 'docs', label: 'docs' }],
    '/ws/b': [],
  }
  const raw = writePersistedFolderTabs(states, { '/ws/a': 5, '/ws/b': 9 })
  assert.deepEqual(readPersistedFolderTabs(raw), { '/ws/a': [{ path: 'docs', label: 'docs' }] })
  assert.deepEqual(readPersistedFolderTabs(null), {})
  assert.deepEqual(readPersistedFolderTabs('not json'), {})
  assert.deepEqual(readPersistedFolderTabs('{"version":2,"workspaces":{}}'), {})
  assert.deepEqual(
    readPersistedFolderTabs(JSON.stringify({
      version: 1,
      workspaces: {
        '/ws/c': [{ path: 'docs', label: 'docs' }, { path: 'docs', label: 'dupe' }, 'junk', 7],
      },
    })),
    { '/ws/c': [{ path: 'docs', label: 'docs' }] },
  )
})
