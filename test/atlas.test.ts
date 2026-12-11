import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { AtlasFileError, readAtlasFile, readAtlasStatus } from '../server/features/atlas/atlas.ts'

async function workspace(t: test.TestContext): Promise<string> {
  const path = await mkdtemp(join(tmpdir(), 'atlas-workspace-'))
  t.after(() => rm(path, { recursive: true, force: true }))
  return path
}

test('a workspace without an atlas reports neither model nor page', async (t) => {
  assert.deepEqual(await readAtlasStatus(await workspace(t)), { model: false, page: null })
})

test('status reports the model and the page modification time', async (t) => {
  const path = await workspace(t)
  await mkdir(join(path, '.atlas'))
  await writeFile(join(path, '.atlas', 'model.json'), '{}')
  assert.deepEqual(await readAtlasStatus(path), { model: true, page: null })
  await writeFile(join(path, '.atlas', 'atlas.html'), '<html></html>')
  const status = await readAtlasStatus(path)
  assert.equal(status.model, true)
  assert.equal(status.page?.size, 13)
  assert.ok((status.page?.mtimeMs ?? 0) > 0)
})

test('only generated files are readable, by allow-listed name', async (t) => {
  const path = await workspace(t)
  await mkdir(join(path, '.atlas'))
  await writeFile(join(path, '.atlas', 'model.json'), '{"secret":true}')
  await writeFile(join(path, '.atlas', 'diffs.json'), '{"a":1}')

  assert.deepEqual(await readAtlasFile(path, 'diffs.json'), { name: 'diffs.json', text: '{"a":1}' })
  for (const name of ['model.json', 'index.json', '../package.json', '.atlas/diffs.json', null]) {
    await assert.rejects(
      readAtlasFile(path, name),
      (error) => error instanceof AtlasFileError && error.status === 400,
    )
  }
  await assert.rejects(
    readAtlasFile(path, 'source.json'),
    (error) => error instanceof AtlasFileError && error.status === 404,
  )
})
