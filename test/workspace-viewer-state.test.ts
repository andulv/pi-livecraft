import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import {
  activateTab,
  activeViewOf,
  atlasTabId,
  browserTabId,
  closeOtherTabs,
  closeTab,
  closeTabs,
  defaultViewerState,
  fileTabId,
  openFile,
  openGitDiff,
  openTab,
  paneViewOf,
  pinTab,
  readPersistedStates,
  tabsToTheRight,
  terminalTabId,
  type WorkspaceViewerState,
  writePersistedStates,
} from '../src/features/workspace/workspace-viewer-state.ts'

function withTabs(tabIds: string[], activeTabId: string | null = null): WorkspaceViewerState {
  return { ...defaultViewerState(), tabIds, activeTabId }
}

function diff(state: WorkspaceViewerState, path: string, commitHash?: string) {
  return openGitDiff(state, path, 'diff', 'before', true, 'after', true, commitHash)
}

describe('tab IDs', () => {
  test('name what each tab shows', () => {
    assert.deepEqual(paneViewOf(fileTabId('src/a.ts')), { kind: 'file', path: 'src/a.ts' })
    assert.deepEqual(paneViewOf('git:abc:src/a.ts'), { kind: 'git-diff', id: 'git:abc:src/a.ts' })
    assert.deepEqual(paneViewOf(terminalTabId('t1')), { kind: 'terminal', terminalId: 't1' })
    assert.deepEqual(paneViewOf(browserTabId), { kind: 'browser' })
    assert.deepEqual(paneViewOf(atlasTabId), { kind: 'atlas' })
    assert.equal(paneViewOf('other'), null)
  })
})

describe('opening tabs', () => {
  test('files open as one replaceable preview, in place', () => {
    let state = openTab(defaultViewerState(), terminalTabId('t1'))
    state = openFile(state, 'a.ts')
    state = openTab(state, browserTabId)
    state = openFile(state, 'b.ts')
    assert.deepEqual(state.tabIds, [terminalTabId('t1'), fileTabId('b.ts'), browserTabId])
    assert.equal(state.previewTabId, fileTabId('b.ts'))
    assert.equal(state.activeTabId, fileTabId('b.ts'))
  })

  test('a pinned file stays when the next file opens', () => {
    let state = openFile(defaultViewerState(), 'a.ts')
    state = pinTab(state, fileTabId('a.ts'))
    state = openFile(state, 'b.ts')
    assert.deepEqual(state.tabIds, [fileTabId('a.ts'), fileTabId('b.ts')])
  })

  test('opening an open file only activates it', () => {
    let state = openFile(defaultViewerState(), 'a.ts')
    state = pinTab(state, fileTabId('a.ts'))
    state = openTab(state, browserTabId)
    state = openFile(state, 'a.ts')
    assert.deepEqual(state.tabIds, [fileTabId('a.ts'), browserTabId])
    assert.equal(state.activeTabId, fileTabId('a.ts'))
  })

  test('a diff preview replaces a file preview and its content goes with it', () => {
    let state = openFile(defaultViewerState(), 'a.ts')
    state = diff(state, 'a.ts')
    assert.deepEqual(state.tabIds, ['git:working-tree:a.ts'])
    assert.equal(state.gitDiffTabs.length, 1)
    state = openFile(state, 'b.ts')
    assert.deepEqual(state.tabIds, [fileTabId('b.ts')])
    assert.equal(state.gitDiffTabs.length, 0)
  })

  test('terminal, browser, and Atlas tabs append once and then just activate', () => {
    let state = openTab(defaultViewerState(), terminalTabId('t1'))
    state = openTab(state, terminalTabId('t2'))
    state = openTab(state, atlasTabId)
    state = openTab(state, terminalTabId('t1'))
    assert.deepEqual(state.tabIds, [terminalTabId('t1'), terminalTabId('t2'), atlasTabId])
    assert.equal(state.activeTabId, terminalTabId('t1'))
    assert.deepEqual(activeViewOf(state), { kind: 'terminal', terminalId: 't1' })
  })

  test('activating an unknown tab changes nothing', () => {
    const state = withTabs([browserTabId], browserTabId)
    assert.equal(activateTab(state, atlasTabId), state)
  })
})

describe('closing tabs', () => {
  const a = fileTabId('a.ts')
  const b = fileTabId('b.ts')
  const t = terminalTabId('t1')

  test('the right-hand neighbour takes over, else the left one', () => {
    const state = withTabs([a, t, b], t)
    assert.equal(closeTab(state, t).activeTabId, b)
    assert.equal(closeTab(withTabs([a, b], b), b).activeTabId, a)
    assert.equal(closeTab(withTabs([a], a), a).activeTabId, null)
  })

  test('closing an inactive tab keeps the active one', () => {
    const state = closeTab(withTabs([a, t, b], a), b)
    assert.deepEqual(state.tabIds, [a, t])
    assert.equal(state.activeTabId, a)
  })

  test('several at once skip the other closing tabs', () => {
    const state = closeTabs(withTabs([a, t, b, browserTabId], t), [t, b])
    assert.equal(state.activeTabId, browserTabId)
  })

  test('closing a diff drops its content and a closed preview stops being one', () => {
    let state = diff(defaultViewerState(), 'a.ts')
    state = closeTab(state, 'git:working-tree:a.ts')
    assert.deepEqual(state.gitDiffTabs, [])
    assert.equal(state.previewTabId, null)
  })

  test('close others keeps and activates one tab; tabs to the right are listed', () => {
    const state = withTabs([a, t, b], a)
    const others = closeOtherTabs(state, t)
    assert.deepEqual(others.tabIds, [t])
    assert.equal(others.activeTabId, t)
    assert.deepEqual(tabsToTheRight(state, a), [t, b])
    assert.deepEqual(tabsToTheRight(state, b), [])
  })

  test('closing an unknown tab changes nothing', () => {
    const state = withTabs([a], a)
    assert.equal(closeTab(state, b), state)
  })
})

describe('persistence', () => {
  test('round-trips order, preview, and the active tab; diffs stay runtime-only', () => {
    let state = openTab(defaultViewerState(), terminalTabId('t1'))
    state = pinTab(openFile(state, 'docs/a.md'), fileTabId('docs/a.md'))
    state = openTab(state, atlasTabId)
    state = diff(state, 'x.ts')
    const restored = readPersistedStates(writePersistedStates({ '/w': state }))['/w']
    assert.deepEqual(restored?.tabIds, [terminalTabId('t1'), fileTabId('docs/a.md'), atlasTabId])
    assert.equal(restored?.previewTabId, null, 'the diff preview was not restored')
    assert.equal(restored?.activeTabId, null)
  })

  test('drops unsafe paths, bad terminal IDs, unknown kinds, and duplicates', () => {
    const raw = JSON.stringify({
      version: 2,
      workspaces: {
        '/w': {
          tabIds: [
            'file:../secret',
            'file:/etc/passwd',
            'file:ok.ts',
            'file:ok.ts',
            'terminal:bad id',
            'terminal:t1',
            'mystery',
          ],
          previewTabId: 'file:gone.ts',
          activeTabId: 'terminal:t1',
          touchedAt: 5,
        },
      },
    })
    const restored = readPersistedStates(raw)['/w']
    assert.deepEqual(restored?.tabIds, ['file:ok.ts', 'terminal:t1'])
    assert.equal(restored?.previewTabId, null)
    assert.equal(restored?.activeTabId, 'terminal:t1')
  })

  test('migrates version 1, which kept files and the single tool tabs apart', () => {
    const raw = JSON.stringify({
      version: 1,
      workspaces: {
        '/w': {
          openFilePaths: ['a.ts', '../b.ts'],
          previewTabId: 'file:a.ts',
          activeView: { kind: 'terminal', terminalId: 'main' },
          browserOpen: true,
          terminalOpen: true,
          atlasOpen: true,
          touchedAt: 9,
        },
        '/old': {
          openFilePaths: ['c.ts'],
          activeView: { kind: 'file', path: 'c.ts' },
          browserOpen: false,
          terminalOpen: false,
          touchedAt: 1,
        },
      },
    })
    const restored = readPersistedStates(raw)
    assert.deepEqual(restored['/w']?.tabIds, [
      'file:a.ts',
      browserTabId,
      'terminal:main',
      atlasTabId,
    ])
    assert.equal(restored['/w']?.previewTabId, 'file:a.ts')
    assert.equal(restored['/w']?.activeTabId, 'terminal:main')
    assert.equal(restored['/old']?.activeTabId, 'file:c.ts')
  })

  test('rejects malformed documents', () => {
    assert.deepEqual(readPersistedStates(null), {})
    assert.deepEqual(readPersistedStates('{'), {})
    assert.deepEqual(readPersistedStates('{"version":3,"workspaces":{}}'), {})
    assert.deepEqual(readPersistedStates('{"version":2}'), {})
    assert.deepEqual(
      readPersistedStates('{"version":2,"workspaces":{"/w":{"tabIds":"x"}}}'),
      {},
    )
  })

  test('keeps the 24 most recently touched workspaces and 60 tabs each', () => {
    const states: Record<string, WorkspaceViewerState> = {}
    for (let index = 0; index < 30; index++) {
      states[`/w${index}`] = {
        ...withTabs(Array.from({ length: 70 }, (_, tab) => fileTabId(`f${tab}.ts`))),
        touchedAt: index + 1,
      }
    }
    const restored = readPersistedStates(writePersistedStates(states))
    assert.equal(Object.keys(restored).length, 24)
    assert.equal(restored['/w0'], undefined)
    assert.equal(restored['/w29']?.tabIds.length, 60)
  })
})
