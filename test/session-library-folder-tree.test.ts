import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  buildSessionFolderTree,
  filterSessionFolderTree,
} from '../src/features/session-library/folder-tree.ts'

test('builds a compact hierarchy with aggregate counts and exact project leaves', () => {
  const tree = buildSessionFolderTree([
    { path: '/home/anders/source/agent/pi-livecraft', count: 7 },
    { path: '/home/anders/source/client/atlas-mobile', count: 3 },
    { path: '/home/anders/work/infra-ops', count: 2 },
  ])
  assert.equal(tree.length, 1)
  assert.equal(tree[0]?.label, '/home/anders')
  assert.equal(tree[0]?.count, 12)
  const source = tree[0]?.children.find(node => node.label === 'source')
  assert.equal(source?.count, 10)
  assert.deepEqual(source?.children.map(node => node.label), [
    'agent/pi-livecraft',
    'client/atlas-mobile',
  ])
  assert.equal(source?.children[0]?.path, '/home/anders/source/agent/pi-livecraft')
})

test('keeps exact-folder branches selectable and supports Windows paths', () => {
  const tree = buildSessionFolderTree([
    { path: String.raw`C:\work\pi-livecraft`, count: 4 },
    { path: String.raw`C:\work\pi-livecraft\fixtures`, count: 1 },
  ])
  const project = tree[0]
  assert.equal(project?.label, 'C:/work/pi-livecraft')
  assert.equal(project?.path, String.raw`C:\work\pi-livecraft`)
  assert.equal(project?.count, 5)
  assert.equal(project?.children[0]?.path, String.raw`C:\work\pi-livecraft\fixtures`)
})

test('filters the tree without discarding ancestors of a matching folder', () => {
  const tree = buildSessionFolderTree([
    { path: '/home/anders/source/agent/pi-livecraft', count: 7 },
    { path: '/home/anders/source/client/atlas-mobile', count: 3 },
  ])
  assert.deepEqual(filterSessionFolderTree(tree, 'atlas').flatMap(root => root.children), [{
    key: '/home/anders/source/client/atlas-mobile',
    label: 'client/atlas-mobile',
    count: 3,
    path: '/home/anders/source/client/atlas-mobile',
    children: [],
  }])
})
