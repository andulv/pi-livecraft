import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile, mkdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import {
  AtlasServer,
  injectPageRuntime,
  parseSampleMessages,
  sampleArguments,
  sessionReplay,
} from '../pi-extensions/atlas/server.ts'

test('the page runtime is injected before the viewer scripts', () => {
  const html = injectPageRuntime(
    '<html><head><title>x</title></head><body><script>const DATA=1</script></body></html>',
  )
  assert.ok(html.indexOf('window.claude = {') < html.indexOf('const DATA'))
  assert.ok(html.startsWith('<html><head><script>'))
})

test('sample messages accept the viewer shapes only', () => {
  assert.deepEqual(parseSampleMessages('q'), [{ role: 'user', content: 'q' }])
  const turns = [
    { role: 'user', content: 'a' },
    { role: 'assistant', content: 'b' },
    { role: 'user', content: 'c' },
  ]
  assert.deepEqual(parseSampleMessages(turns), turns)
  assert.equal(parseSampleMessages(''), undefined)
  assert.equal(parseSampleMessages(turns.slice(0, 2)), undefined)
  assert.equal(parseSampleMessages([{ role: 'assistant', content: 'x' }]), undefined)
  assert.equal(parseSampleMessages([{ role: 'user', content: 1 }]), undefined)
})

test('earlier turns replay as a linked session and the question runs without tools', () => {
  const lines = sessionReplay(
    [
      { role: 'user', content: 'a' },
      { role: 'assistant', content: 'b' },
    ],
    '/repo',
    'anthropic/claude-sonnet-5-5',
  )
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line) as Record<string, any>)
  assert.equal(lines[0]!.type, 'session')
  assert.equal(lines[1]!.parentId, null)
  assert.equal(lines[2]!.parentId, lines[1]!.id)
  assert.deepEqual(lines[2]!.message.content, [{ type: 'text', text: 'b' }])
  assert.equal(lines[2]!.message.provider, 'anthropic')

  const args = sampleArguments('-q', 'anthropic/m', undefined)
  assert.ok(args.includes('--no-tools') && args.includes('--no-session'))
  assert.deepEqual(args.slice(-2), ['--', '-q'])
})

test('a published folder serves only the page files behind its token', async (t) => {
  const repo = await mkdtemp(join(tmpdir(), 'atlas-test-'))
  t.after(() => rm(repo, { recursive: true, force: true }))
  await mkdir(join(repo, '.atlas'))
  await writeFile(join(repo, '.atlas', 'atlas.html'), '<html><head></head></html>')
  await writeFile(join(repo, '.atlas', 'model.json'), '{}')
  const server = new AtlasServer()
  t.after(() => server.close())

  const url = await server.publish(repo, join(repo, '.atlas'))
  assert.equal(await server.publish(repo, join(repo, '.atlas')), url)
  assert.match(url, /^http:\/\/127\.0\.0\.1:\d+\/[\w-]{20,}\/atlas\.html$/)

  assert.match(await (await fetch(url)).text(), /window\.claude/)
  assert.equal((await fetch(url.replace('atlas.html', 'model.json'))).status, 404)
  assert.equal(
    (await fetch(url.replace(/\/[\w-]+\/atlas\.html$/, '/wrong/atlas.html'))).status,
    404,
  )
  const sample = url.replace('atlas.html', 'sample')
  assert.equal((await fetch(sample, { method: 'POST', body: '{}' })).status, 415)
  const invalid = await fetch(sample, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ messages: [] }),
  })
  assert.equal(invalid.status, 400)
})
