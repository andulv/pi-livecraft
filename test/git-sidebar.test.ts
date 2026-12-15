import assert from 'node:assert/strict'
import test from 'node:test'
import { parseGitDiff } from '../src/features/git/git-diff.ts'
import {
  clampRightSidebarWidth,
  defaultRightSidebarWidth,
  isRightWidget,
  maxRightSidebarWidth,
  readActiveRightWidget,
  minRightSidebarWidth,
  readRightSidebarWidth,
} from '../src/features/right-sidebar/right-sidebar.ts'

test('borne et restaure la largeur de la sidebar droite', () => {
  assert.equal(maxRightSidebarWidth, 720)
  assert.equal(clampRightSidebarWidth(100), minRightSidebarWidth)
  assert.equal(clampRightSidebarWidth(999), maxRightSidebarWidth)
  assert.equal(clampRightSidebarWidth(320.6), 321)
  assert.equal(readRightSidebarWidth(null), defaultRightSidebarWidth)
  assert.equal(readRightSidebarWidth('invalid'), defaultRightSidebarWidth)
  assert.equal(isRightWidget('index'), false)
  assert.equal(isRightWidget('processes'), true)
  assert.equal(isRightWidget('browser'), false, 'merged into Processes and sessions')
  assert.equal(isRightWidget('git'), false)
  assert.equal(isRightWidget('unknown'), false)
})

test('restores saved sidebar tools while keeping the moved outline collapsed', () => {
  assert.equal(readActiveRightWidget(null, null), null)
  assert.equal(readActiveRightWidget(null, 'false'), null)
  assert.equal(readActiveRightWidget('analysis', null), 'analysis')
  assert.equal(readActiveRightWidget('processes', null), 'processes')
  assert.equal(
    readActiveRightWidget('pi-processes', null),
    null,
    'retired widgets leave the sidebar closed',
  )
  assert.equal(readActiveRightWidget('none', null), null)
  assert.equal(readActiveRightWidget('index', null), null)
  assert.equal(readActiveRightWidget('git', null), null)
  assert.equal(
    readActiveRightWidget('quotas', null),
    'providers',
    'quotas moved into providers and logins',
  )
})

test('parse un diff unifié sans ses métadonnées Git', () => {
  const lines = parseGitDiff(
    'diff --git a/file.ts b/file.ts\nindex 123..456 100644\n--- a/file.ts\n+++ b/file.ts\n@@ -2,2 +2,3 @@\n keep\n-old\n+new\n+added\n',
  )

  assert.deepEqual(lines, [
    { content: '@@ -2,2 +2,3 @@', kind: 'hunk', oldLine: null, newLine: null },
    { content: 'keep', kind: 'context', oldLine: 2, newLine: 2 },
    { content: 'old', kind: 'removed', oldLine: 3, newLine: null },
    { content: 'new', kind: 'added', oldLine: null, newLine: 3 },
    { content: 'added', kind: 'added', oldLine: null, newLine: 4 },
  ])
})
