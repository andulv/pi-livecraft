import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtemp, writeFile, readFile, symlink, appendFile, rename } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { SessionLibrary } from '../server/features/session-library/library.ts'

test('offline library discovers uncapped history and filters only the saved conversation', async t => {
  const root = await mkdtemp(join(tmpdir(), 'library-test-'))
  const lib = new SessionLibrary(root)
  t.after(() => lib.close())
  const file = join(root, 'one.jsonl')
  const msg = (id: string, parentId: string | null, role: string, content: string) => ({
    type: 'message',
    id,
    parentId,
    message: { role, content },
  })
  const input = [
    { type: 'session', version: 3, id: 'one', cwd: '/missing/folder' },
    msg('a', null, 'user', 'hello'),
    msg('b', 'a', 'assistant', 'abandoned'),
    msg('c', 'a', 'assistant', 'literal_[hello]'),
    msg('d', 'c', 'toolResult', 'private output'),
  ]
    .map(v => JSON.stringify(v))
    .join('\n')
  await writeFile(file, input)
  await symlink(file, join(root, 'link.jsonl'))
  for (let i = 0; i < 31; i++) await writeFile(join(root, `${i}.jsonl`), input)
  const first = lib.catalog()
  assert.equal(first, lib.catalog())
  const { sessions, skipped } = await first
  assert.equal(sessions.length, 32)
  assert.equal(skipped, 1, 'the symlink is reported as excluded')
  const originalKey = createHash('sha256').update(file).digest('hex')
  const s = sessions.find(session => session.key === originalKey)!
  assert.equal(s.cwd, '/missing/folder')
  const history = await lib.run({ op: 'read', key: s.key })
  assert.deepEqual(history.map(m => m.entryId), ['a', 'c', 'd'])
  assert.equal(await readFile(file, 'utf8'), input)
  const search = (text: string) => lib.run({ op: 'search', folder: null, text, page: 0 })
  assert.equal((await search('_[HELLO]')).matched, 32)
  await rename(file, file + '.moved')
  assert.equal((await search('_[HELLO]')).matched, 32, 'warm searches do not reopen files')
  await rename(file + '.moved', file)
  assert.equal((await search('abandoned')).matched, 0)
  assert.equal((await search('private output')).matched, 0)
  await appendFile(file, '\n' + JSON.stringify(msg('x', 'a', 'user', 'new branch')) + '\n{"')
  assert.equal((await search('new branch')).matched, 0)
  await assert.rejects(
    lib.run({ op: 'read', key: s.key }),
    error => error instanceof Error && error.message.includes('changed'),
  )
  await lib.catalog()
  assert.equal((await search('new branch')).matched, 1)
  assert.equal((await search('_[hello]')).matched, 31)
  await assert.rejects(
    lib.run({ op: 'read', key: '../outside' }),
    error => error instanceof Error && error.message.includes('no longer exists'),
  )
})

test('catalog keeps the latest rename across a large tail and honors a later clear', async t => {
  const root = await mkdtemp(join(tmpdir(), 'library-metadata-test-'))
  const lib = new SessionLibrary(root)
  t.after(() => lib.close())
  const path = join(root, 'session.jsonl')
  const entries = [
    { type: 'session', version: 3, id: 'large', cwd: '/folder/that/is/not/present' },
    {
      type: 'message',
      id: 'u',
      parentId: null,
      message: { role: 'user', content: 'Fallback title' },
    },
    { type: 'session_info', id: 'old', parentId: 'u', name: 'Old title' },
    {
      type: 'message',
      id: 'a',
      parentId: 'old',
      message: { role: 'assistant', content: 'x'.repeat(70_000) },
    },
    { type: 'session_info', id: 'new', parentId: 'a', name: 'Newest title' },
    {
      type: 'message',
      id: 'b',
      parentId: 'new',
      message: { role: 'assistant', content: 'y'.repeat(70_000) },
    },
  ]
  await writeFile(path, entries.map(entry => JSON.stringify(entry)).join('\n') + '\n')
  assert.equal((await lib.catalog()).sessions[0]?.name, 'Newest title')
  await appendFile(
    path,
    JSON.stringify({ type: 'session_info', id: 'clear', parentId: 'b' }) + '\n'
      + JSON.stringify({
        type: 'message',
        id: 'c',
        parentId: 'clear',
        message: { role: 'assistant', content: 'z'.repeat(70_000) },
      }) + '\n',
  )
  assert.equal((await lib.catalog()).sessions[0]?.name, 'Fallback title')
})
