import assert from 'node:assert/strict'
import { gunzipSync } from 'node:zlib'
import test from 'node:test'
import { acceptsGzip, encodeSnapshotJson } from '../server/snapshot-encoding.ts'

test('recognises gzip in Accept-Encoding, including quality exclusions', () => {
  assert.equal(acceptsGzip('gzip, br'), true)
  assert.equal(acceptsGzip('br, gzip; q=0.8, *; q=0.1'), true)
  assert.equal(acceptsGzip('br, gzip;q=0'), false)
  assert.equal(acceptsGzip('gzip;q=0, *;q=1'), false)
  assert.equal(acceptsGzip('*;q=0.5'), true)
  assert.equal(acceptsGzip('*;q=0'), false)
  assert.equal(acceptsGzip(['br', 'gzip;q=0.8']), true)
  assert.equal(acceptsGzip('br'), false)
  assert.equal(acceptsGzip(undefined), false)
})

test('keeps small payloads and clients without gzip on the existing plain JSON path', async () => {
  const small = { hello: 'world' }
  const supported = await encodeSnapshotJson(small, true)
  assert.equal(supported.compressed, false)
  assert.equal(supported.body, JSON.stringify(small))

  const large = { text: 'x'.repeat(100_000) }
  const unsupported = await encodeSnapshotJson(large, false)
  assert.equal(unsupported.compressed, false)
  assert.equal(unsupported.body, JSON.stringify(large))
})

test('compresses a large snapshot into bytes that round-trip to the same JSON', async () => {
  const value = {
    message: 'x'.repeat(100_000),
    images: [{ type: 'image', mimeType: 'image/png', imageRef: 'a'.repeat(64) }],
  }
  const encoded = await encodeSnapshotJson(value, true)
  assert.equal(encoded.compressed, true)
  assert.ok(Buffer.isBuffer(encoded.body))
  assert.equal(encoded.byteLength, encoded.body.length)
  assert.ok(encoded.byteLength < Buffer.byteLength(JSON.stringify(value)) / 20)
  assert.deepEqual(JSON.parse(gunzipSync(encoded.body).toString()), value)
})
