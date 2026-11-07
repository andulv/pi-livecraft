import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import test from 'node:test'
import type { RecentSession, SessionSummary } from '../shared/types.ts'
import {
  browserSessionCommand,
  browserSessionIdentity,
  browserSessionLabel,
  browserSessionNames,
} from '../src/features/browser/browser-session-names.ts'
import {
  browserCliSessionName,
  browserSessionOwner,
  isPiSessionId,
} from '../shared/browser-session-name.ts'

const id = '01a1ae5d-84f5-7553-9f62-3a0f266dd84e'
const path = `/sessions/2026-11-06T00-58-46_${id}.jsonl`
const recent: RecentSession = {
  id,
  cwd: '/workspace',
  name: 'Polish browser UI',
  sessionPath: path,
  updatedAt: 1,
}
const live: SessionSummary = {
  id: 'resumed-manager-id',
  cwd: '/workspace',
  name: 'Updated session title',
  sessionPath: path,
  status: 'idle',
  pendingUi: [],
}

test('browser labels use loaded Pi titles and preserve extra-browser suffixes', () => {
  const names = browserSessionNames('/workspace', [recent], [live])
  assert.equal(browserSessionLabel(`livecraft-${id}`, names), 'Updated session title')
  assert.equal(
    browserSessionLabel(`livecraft-${id}-second`, names),
    'Updated session title · second',
  )
  assert.equal(browserSessionLabel('manually-named-browser', names), 'manually-named-browser')
  assert.equal(browserSessionLabel(`livecraft-${id}extra`, names), `livecraft-${id}extra`)
  assert.equal(names.has(live.id), false, 'manager ID must not replace the logical session ID')
})

test('title lookup is workspace-scoped and keeps persisted titles over unnamed live views', () => {
  assert.equal(browserSessionNames('/other', [recent], [live]).size, 0)
  const names = browserSessionNames('/workspace', [recent], [{ ...live, name: 'New session' }])
  assert.equal(names.get(id), recent.name)
  assert.equal(browserSessionLabel(`livecraft-${id}`, new Map()), `livecraft-${id}`)
  assert.equal(
    browserSessionNames('/workspace', [], [{ ...live, id, sessionPath: undefined }]).get(id),
    live.name,
  )
})

test('copy command addresses the existing browser and shell-quotes workspace and session name', () => {
  const workspace = '/workspace/a\'b $(echo unsafe)'
  const name = 'livecraft-odd\'name; $(echo unsafe)'
  const script =
    `function cd() { printf '%s\\0' "$@"; }\nfunction playwright-cli() { printf '%s\\0' "$@"; }\n${
      browserSessionCommand(workspace, name)
    }`
  const args = execFileSync('bash', ['-c', script], { encoding: 'utf8' }).split('\0')
  assert.deepEqual(args, ['--', workspace, `-s=${name}`, 'tab-list', ''])
})

test('a live session names its browser after its logical Pi ID, not the manager ID', () => {
  assert.deepEqual(browserSessionIdentity(live), { sessionId: id, name: `livecraft-${id}` })
  assert.deepEqual(
    browserSessionIdentity({ ...live, sessionPath: undefined }),
    { sessionId: live.id, name: `livecraft-${live.id}` },
  )
})

test('only a Pi session ID may name a UI-opened browser, and derived names map back to it', () => {
  assert.equal(isPiSessionId(id), true)
  assert.equal(isPiSessionId('main'), false)
  assert.equal(isPiSessionId(undefined), false)
  assert.deepEqual(browserSessionOwner(browserCliSessionName(id)), { sessionId: id })
  assert.deepEqual(browserSessionOwner(`livecraft-${id}-second`), {
    sessionId: id,
    suffix: 'second',
  })
  assert.equal(browserSessionOwner('default'), undefined)
})
