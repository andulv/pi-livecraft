import assert from 'node:assert/strict'
import test from 'node:test'
import {
  atlasBridgeProtocol,
  atlasBridgeVersion,
  atlasSamplePrompt,
  buildAtlasDocument,
  parseAtlasFrameMessage,
} from '../src/features/atlas/atlas-document.ts'
import { readAtlasStorage, writeAtlasStorage } from '../src/features/atlas/atlas-storage.ts'
import { parseAtlasModelChoice } from '../src/features/atlas/atlas-mapping.ts'

const envelope = { protocol: atlasBridgeProtocol, version: atlasBridgeVersion }

test('the runtime and policy come before the viewer and inline data cannot close the script', () => {
  const document = buildAtlasDocument(
    '<!DOCTYPE html>\n<html><head><meta charset="utf-8"><script>const DATA=1</script></head></html>',
    { 'atlas:theme': '</script><script>alert(1)</script>' },
    'http://127.0.0.1:5173',
  )
  const policy = document.indexOf('Content-Security-Policy')
  const runtime = document.indexOf('window.claude')
  assert.ok(policy > 0 && policy < runtime && runtime < document.indexOf('const DATA'))
  assert.ok(!document.includes('</script><script>alert(1)'))
  assert.match(document, /connect-src 'none'/)
})

test('frame messages are accepted only in the current protocol and shape', () => {
  assert.deepEqual(parseAtlasFrameMessage({ ...envelope, type: 'storage', key: 'k', value: 'v' }), {
    type: 'storage',
    key: 'k',
    value: 'v',
  })
  assert.deepEqual(
    parseAtlasFrameMessage({ ...envelope, type: 'file', id: 3, name: 'diffs.json' }),
    {
      type: 'file',
      id: 3,
      name: 'diffs.json',
    },
  )
  const turns = [
    { role: 'user', content: 'MAP\n\nQUESTION\nfirst' },
    { role: 'assistant', content: 'answer' },
    { role: 'user', content: 'second' },
  ]
  assert.deepEqual(
    parseAtlasFrameMessage({ ...envelope, type: 'sample', id: 1, messages: turns })?.type,
    'sample',
  )
  for (
    const invalid of [
      { ...envelope, type: 'file', id: 1, name: 'model.json' },
      { ...envelope, type: 'file', id: 1.5, name: 'diffs.json' },
      { ...envelope, type: 'sample', id: 1, messages: turns.slice(0, 2) },
      { ...envelope, type: 'sample', id: 1, messages: [{ role: 'assistant', content: 'x' }] },
      { ...envelope, type: 'storage', key: '', value: 'v' },
      { ...envelope, version: 2, type: 'file', id: 1, name: 'diffs.json' },
      { type: 'file', id: 1, name: 'diffs.json' },
    ]
  ) assert.equal(parseAtlasFrameMessage(invalid), undefined, JSON.stringify(invalid))
})

test('a follow-up quotes earlier turns with the viewer labels', () => {
  assert.equal(
    atlasSamplePrompt([{ role: 'user', content: 'MAP\n\nQUESTION\nq1' }]),
    'MAP\n\nQUESTION\nq1',
  )
  assert.equal(
    atlasSamplePrompt([
      { role: 'user', content: 'MAP\n\nQUESTION\nq1' },
      { role: 'assistant', content: 'a1' },
      { role: 'user', content: 'q2' },
    ]),
    'MAP\n\nQUESTION\nq1\n\nANSWER\na1\n\nQUESTION\nq2',
  )
})

test('viewer storage is kept per workspace and removed keys disappear', () => {
  let raw = writeAtlasStorage(null, '/a', 'atlas:theme', 'dark', 1)
  raw = writeAtlasStorage(raw, '/b', 'atlas:theme', 'light', 2)
  assert.deepEqual(readAtlasStorage(raw, '/a'), { 'atlas:theme': 'dark' })
  raw = writeAtlasStorage(raw, '/a', 'atlas:theme', null, 3)
  assert.deepEqual(readAtlasStorage(raw, '/a'), {})
  assert.deepEqual(readAtlasStorage(raw, '/b'), { 'atlas:theme': 'light' })
  assert.deepEqual(readAtlasStorage('not json', '/a'), {})
})

test('a mapping model is provider/model, and the model id may contain slashes', () => {
  assert.deepEqual(parseAtlasModelChoice(' anthropic/claude-opus-5-5 '), {
    provider: 'anthropic',
    modelId: 'claude-opus-5-5',
  })
  assert.deepEqual(parseAtlasModelChoice('openrouter/anthropic/claude-sonnet-5'), {
    provider: 'openrouter',
    modelId: 'anthropic/claude-sonnet-5',
  })
  for (const invalid of ['', 'claude', '/claude', 'anthropic/']) {
    assert.equal(parseAtlasModelChoice(invalid), undefined, invalid)
  }
})
