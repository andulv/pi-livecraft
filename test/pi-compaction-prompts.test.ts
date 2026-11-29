import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { readPiCompactionPrompts } from '../server/pi-compaction-prompts.ts'

async function fakePi(chunk: string): Promise<{ root: string; entry: string }> {
  const root = await mkdtemp(join(tmpdir(), 'livecraft-pi-'))
  await writeFile(
    join(root, 'package.json'),
    JSON.stringify({ name: '@earendil-works/pi-coding-agent', version: '9.9.9' }),
  )
  await mkdir(join(root, 'dist', 'bundle', 'chunks'), { recursive: true })
  const entry = join(root, 'dist', 'bundle', 'cli.js')
  await writeFile(entry, 'import "./chunks/a.js"\n')
  await writeFile(join(root, 'dist', 'bundle', 'chunks', 'a.js'), chunk)
  return { root, entry }
}

test('reads Pi compaction instructions from the bundle Livecraft runs', async () => {
  const { root, entry } = await fakePi([
    'var SUMMARIZATION_SYSTEM_PROMPT=`You are a \\`summarizer\\`.`;',
    'var SUMMARIZATION_PROMPT=`First:\n## Goal`,UPDATE_RULES=`Keep it short.`,',
    'UPDATE_SUMMARIZATION_PROMPT=`Update.\n\n${UPDATE_RULES}`;',
    'var TURN_PREFIX_SUMMARIZATION_PROMPT=`Prefix ${dynamicValue}`;',
  ]
    .join('\n'))
  try {
    const report = readPiCompactionPrompts({ PI_LIVECRAFT_PI_COMMAND: entry, PATH: '' })
    assert.equal(report.version, '9.9.9')
    assert.deepEqual(report.sources, [join('dist', 'bundle', 'chunks', 'a.js')])
    const byId = Object.fromEntries(report.prompts.map((prompt) => [prompt.id, prompt]))
    assert.equal(byId.system?.text, 'You are a `summarizer`.')
    assert.equal(byId.first?.text, 'First:\n## Goal')
    assert.equal(byId.update?.text, 'Update.\n\nKeep it short.')
    // A runtime interpolation cannot be shown faithfully, so that prompt reports why.
    assert.match(byId.turnPrefix?.error ?? '', /runtime value/)
    assert.equal(report.error, undefined)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('reports why nothing could be read instead of failing', () => {
  const report = readPiCompactionPrompts({ PI_LIVECRAFT_PI_COMMAND: 'missing-pi', PATH: '' })
  assert.deepEqual(report.prompts, [])
  assert.match(report.error ?? '', /Cannot find/)
})
