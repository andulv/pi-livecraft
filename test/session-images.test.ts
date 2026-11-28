import assert from 'node:assert/strict'
import test from 'node:test'
import { externalizeImages, SessionImageStore } from '../server/session-images.ts'
import { SessionHistoryCache } from '../server/session-history.ts'
import { isSessionImagePart } from '../shared/session-image.ts'

const png = (seed: number, length = 600) => Buffer.alloc(length, seed).toString('base64')

test('stores an image once by content and serves its decoded bytes', () => {
  const store = new SessionImageStore()
  const data = png(1)
  const first = store.put(data, 'image/png')
  assert.match(first ?? '', /^[0-9a-f]{64}$/)
  assert.equal(store.put(data, 'image/png'), first, 'the same image is one entry')
  assert.equal(store.bytes, 600)
  const image = store.get(first!)
  assert.equal(image?.mimeType, 'image/png')
  assert.deepEqual(image?.bytes, Buffer.alloc(600, 1))
  assert.equal(store.get('0'.repeat(64)), undefined)
})

test('keeps images referenced by a retained conversation while evicting unpinned images', () => {
  const store = new SessionImageStore({ maxBytes: 1_500 })
  const a = store.put(png(1), 'image/png')!
  const b = store.put(png(2), 'image/png')!
  store.replacePins('session-a', {
    messages: [{ content: [{ type: 'image', mimeType: 'image/png', imageRef: a }] }],
  })
  store.put(png(3), 'image/png')!
  assert.ok(store.get(a), 'pinned image stays available')
  assert.equal(store.get(b), undefined, 'an unpinned oldest image is evicted')
  store.releasePins('session-a')
  store.put(png(4), 'image/png')!
  assert.ok(store.bytes <= 1_500, 'released pins become evictable again')
})

test('refuses types the conversation does not render, SVG included', () => {
  const store = new SessionImageStore()
  assert.equal(store.put(png(2), 'image/svg+xml'), undefined)
  assert.equal(store.put(png(2), 'text/html'), undefined)
  assert.equal(store.put('', 'image/png'), undefined, 'empty data is not an image')
})

test('drops the least recently used images past its byte bound', () => {
  const store = new SessionImageStore({ maxBytes: 1_500 })
  const a = store.put(png(1), 'image/png')!
  const b = store.put(png(2), 'image/png')!
  store.get(a) // a is now the most recently used
  const c = store.put(png(3), 'image/png')!
  assert.ok(store.get(a), 'recently read image kept')
  assert.equal(store.get(b), undefined, 'least recently used image dropped')
  assert.ok(store.get(c))
  assert.ok(store.bytes <= 1_500)
})

test('replaces inline images wherever Pi nests them, copying only what changes', () => {
  const store = new SessionImageStore()
  const screenshot = { type: 'image', data: png(4), mimeType: 'image/png' }
  const untouched = { type: 'text', text: 'page loaded' }
  const event = {
    type: 'tool_execution_end',
    toolName: 'read',
    result: { content: [untouched, screenshot], details: { path: 'shot.png' } },
  }
  const replaced = externalizeImages(event, store)

  const part = replaced.result.content[1] as Record<string, unknown>
  assert.equal(part.data, undefined, 'the base64 is gone')
  assert.equal(part.type, 'image')
  assert.equal(part.mimeType, 'image/png')
  assert.ok(isSessionImagePart(part), 'the reference is still a renderable image part')
  assert.ok(store.get(part.imageRef as string))

  assert.equal(event.result.content[1], screenshot, 'the input is not modified')
  assert.equal(screenshot.data.length > 0, true)
  assert.equal(replaced.result.content[0], untouched, 'unchanged parts keep their identity')
  assert.equal(replaced.result.details, event.result.details)

  const message = { role: 'user', content: [{ type: 'text', text: 'no images here' }] }
  assert.equal(
    externalizeImages(message, store),
    message,
    'a value without images is returned as is',
  )
  const svg = { type: 'image', data: png(5), mimeType: 'image/svg+xml' }
  assert.equal(externalizeImages(svg, store), svg, 'an image type that is not served stays inline')
})

test('recognises inline and referenced image parts, and nothing else', () => {
  assert.ok(isSessionImagePart({ type: 'image', mimeType: 'image/png', data: 'AAAA' }))
  assert.ok(isSessionImagePart({ type: 'image', mimeType: 'image/webp', imageRef: 'a'.repeat(64) }))
  assert.equal(
    isSessionImagePart({ type: 'image', mimeType: 'image/png', imageRef: '../x' }),
    false,
  )
  assert.equal(
    isSessionImagePart({ type: 'image', mimeType: 'image/svg+xml', data: 'AAAA' }),
    false,
  )
  assert.equal(isSessionImagePart({ type: 'image', mimeType: 'image/png' }), false)
})

test('equivalent base64 encodings deduplicate, but a different MIME type gets a different ref', () => {
  const store = new SessionImageStore()
  const bytes = Buffer.from('same image bytes')
  const compact = bytes.toString('base64')
  const padded = compact.replace(/(.{16})/g, '$1\n')
  const pngRef = store.put(compact, 'image/png')!
  assert.equal(store.put(padded, 'image/png'), pngRef)
  assert.notEqual(store.put(compact, 'image/jpeg'), pngRef)
})

test('an image referenced by a retained history survives a soft-cap eviction', () => {
  const store = new SessionImageStore({ maxBytes: 1200 })
  const cache = new SessionHistoryCache({ images: store })
  const ref = store.put(png(8), 'image/png')!
  const history = {
    messages: [{
      role: 'assistant',
      content: [{ type: 'image', mimeType: 'image/png', imageRef: ref }],
    }],
    cursor: 'count:m1',
    thinkingLevel: '',
    controls: {},
    bytes: 64,
  }
  cache.set('kept', history)
  store.put(png(9), 'image/png')
  store.put(png(10), 'image/png')
  assert.ok(store.get(ref), 'history image is pinned even though the unpinned cap has passed')
  cache.dropSession('kept')
})

test('a newly externalized image survives long enough to pin, after the old cap is reached', () => {
  const store = new SessionImageStore({ maxBytes: 1200 })
  const old = store.put(png(8, 1000), 'image/png')!
  store.replacePins('session-a', { imageRef: old })
  const next = store.put(png(9, 600), 'image/png')!
  assert.ok(store.get(next), 'put must not return a ref it evicted immediately')
  store.replacePins('session-a', {
    content: [{ imageRef: old }, { imageRef: next }],
  })
  assert.ok(store.get(old))
  assert.ok(store.get(next))
})
