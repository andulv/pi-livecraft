import assert from 'node:assert/strict'
import test from 'node:test'
import type { GitSnapshot } from '../shared/types.ts'
import { GitRefreshQueue, sameGitSnapshot } from '../src/features/git/git-refresh.ts'

test('hidden tool bursts resume once per displayed worktree and respect explicit reads', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const reads: string[] = []
  const queue = new GitRefreshQueue(['a', 'b', 'c'], (path) => reads.push(path))
  queue.schedule('a')
  queue.setHidden(true)
  queue.schedule('b')
  queue.schedule('b')
  queue.schedule('c')
  queue.schedule('other-project')
  t.mock.timers.tick(500)
  assert.deepEqual(reads, [])
  queue.setHidden(false)
  queue.cancel('c')
  t.mock.timers.tick(200)
  queue.schedule('b')
  t.mock.timers.tick(50)
  assert.deepEqual(reads, ['a'])
  t.mock.timers.tick(200)
  assert.deepEqual(reads, ['a', 'b'])
  queue.schedule('a')
  queue.clear()
  t.mock.timers.tick(500)
  assert.deepEqual(reads, ['a', 'b'])
})

test('a fresh Git read is unchanged only if file, history and branch details match', () => {
  const snapshot: GitSnapshot = {
    repository: true,
    root: '/a',
    branch: 'main',
    worktree: false,
    ahead: 0,
    behind: 0,
    baseBranch: null,
    baseAhead: 0,
    baseBehind: 0,
    commits: [],
    history: [{ hash: 'abc', subject: 'old' }],
    files: [{ path: 'file', status: 'added', additions: 1, deletions: 0 }],
  }
  assert.ok(sameGitSnapshot(snapshot, structuredClone(snapshot)))
  assert.ok(!sameGitSnapshot(undefined, snapshot))
  assert.ok(!sameGitSnapshot(snapshot, { ...snapshot, behind: null }))
  assert.ok(!sameGitSnapshot(snapshot, { ...snapshot, commits: snapshot.history }))
  assert.ok(!sameGitSnapshot(snapshot, { ...snapshot, history: [{ hash: 'abc', subject: 'new' }] }))
  const next = structuredClone(snapshot)
  const file = next.files[0]
  assert.ok(file)
  file.additions = 2
  assert.ok(!sameGitSnapshot(snapshot, next))
})
