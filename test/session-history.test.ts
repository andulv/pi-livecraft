import assert from 'node:assert/strict'
import test from 'node:test'
import { loadSessionHistory, SessionHistoryCache } from '../server/session-history.ts'
import { SessionImageStore } from '../server/session-images.ts'
import type { JsonObject } from '../shared/types.ts'
import type { SessionHistory } from '../server/session-snapshot.ts'

function messageEntry(id: string, parentId: string | null, role = 'user'): JsonObject {
  return { type: 'message', id, parentId, message: { role, content: [] } }
}

/**
 * Builds a `command` stub that answers each `get_entries` in the order its responses are
 * declared, reusing the last one afterwards, and records the cursors it was asked with.
 */
function commandStub(
  responses: Record<string, { entries: JsonObject[]; leafId: string }>,
  calls: { since?: unknown }[] = [],
) {
  const order = Object.values(responses)
  let index = 0
  return async (_sessionId: string, command: JsonObject) => {
    calls.push({ since: command.since })
    const response = order[Math.min(index++, order.length - 1)]
    return { data: { entries: response.entries, leafId: response.leafId } }
  }
}

/** Reads the same session twice, which is when the second read uses the Pi cursor. */
async function readTwice(
  command: Parameters<typeof loadSessionHistory>[1],
  cache: SessionHistoryCache,
  forkEntryIds?: ReadonlySet<string>,
): Promise<SessionHistory> {
  await loadSessionHistory('s', command, cache, forkEntryIds)
  return loadSessionHistory('s', command, cache, forkEntryIds)
}

test('builds a history from a full read and extends it with the Pi cursor', async () => {
  const cache = new SessionHistoryCache()
  const calls: { since?: unknown }[] = []
  const command = commandStub({
    full: { entries: [messageEntry('one', null)], leafId: 'one' },
    tail: { entries: [messageEntry('two', 'one')], leafId: 'two' },
  }, calls)

  const first = await loadSessionHistory('s', command, cache)
  const second = await loadSessionHistory('s', command, cache)

  assert.deepEqual(calls, [{ since: undefined }, { since: 'one' }])
  assert.equal(first.cursor, 'one')
  assert.equal(second.cursor, 'two')
  assert.deepEqual(second.messages.map((message) => message.entryId), ['one', 'two'])
})

test('keeps the message array when Pi reports no new entries', async () => {
  const cache = new SessionHistoryCache()
  const command = commandStub({
    full: { entries: [messageEntry('one', null)], leafId: 'one' },
    empty: { entries: [], leafId: 'one' },
  })

  const first = await loadSessionHistory('s', command, cache)
  const second = await loadSessionHistory('s', command, cache)

  assert.equal(second.messages, first.messages)
  assert.equal(second.cursor, 'one')
})

test('falls back to a full read when Pi rejects the cursor', async () => {
  const cache = new SessionHistoryCache()
  const calls: { since?: unknown }[] = []
  let reads = 0
  const command = async (_sessionId: string, request: JsonObject) => {
    calls.push({ since: request.since })
    if (request.since === 'one') throw new Error('Entry not found: one')
    const entries = reads++ === 0
      ? [messageEntry('one', null)]
      : [messageEntry('one', null), messageEntry('two', 'one')]
    return { data: { entries, leafId: String(entries.at(-1)?.id) } }
  }

  const history = await readTwice(command, cache)

  assert.deepEqual(calls, [{ since: undefined }, { since: 'one' }, { since: undefined }])
  // The tail read was rejected as an unknown entry, so the third read is full.
  assert.deepEqual(history.messages.map((message) => message.entryId), ['one', 'two'])
})

test('falls back to a full read when the chain no longer continues from the cursor', async () => {
  const cache = new SessionHistoryCache()
  const calls: { since?: unknown }[] = []
  // The leaf moved to an abandoned branch: the tail never walks back to `one`.
  const branch = [messageEntry('abandoned', null), messageEntry('child', 'abandoned')]
  const command = commandStub({
    full: { entries: [messageEntry('one', null)], leafId: 'one' },
    branch: { entries: branch, leafId: 'child' },
  }, calls)

  const history = await readTwice(command, cache)

  assert.deepEqual(calls, [{ since: undefined }, { since: 'one' }, { since: undefined }])
  assert.deepEqual(history.messages.map((message) => message.entryId), ['abandoned', 'child'])
})

test('carries the thinking level and response controls across the cursor', async () => {
  const cache = new SessionHistoryCache()
  const command = commandStub({
    full: {
      entries: [
        messageEntry('one', null),
        { type: 'thinking_level_change', id: 'level', parentId: 'one', thinkingLevel: 'high' },
        {
          type: 'custom',
          id: 'controls',
          parentId: 'level',
          customType: 'pi-livecraft.response-controls',
          data: { verbosity: 'low' },
        },
      ],
      leafId: 'controls',
    },
    tail: { entries: [messageEntry('answer', 'controls', 'assistant')], leafId: 'answer' },
  })

  const history = await readTwice(command, cache)

  assert.deepEqual(history.controls, { verbosity: 'low' })
  assert.deepEqual(history.messages.map((message) => message.thinkingLevel), [undefined, 'high'])
  assert.equal(history.messages.length, 2)
  assert.equal(history.cursor, 'answer')
})

test('clears carried response controls when a later entry removes them', async () => {
  const cache = new SessionHistoryCache()
  const command = commandStub({
    full: {
      entries: [{
        type: 'custom',
        id: 'controls',
        parentId: null,
        customType: 'pi-livecraft.response-controls',
        data: { verbosity: 'low' },
      }],
      leafId: 'controls',
    },
    tail: {
      entries: [{
        type: 'custom',
        id: 'cleared',
        parentId: 'controls',
        customType: 'pi-livecraft.response-controls',
        data: {},
      }],
      leafId: 'cleared',
    },
  })

  const history = await readTwice(command, cache)

  assert.deepEqual(history.controls, {})
  assert.equal(history.cursor, 'cleared')
})

test('carries the Basalt sampling preset across the cursor until an entry clears it', async () => {
  const sampling = (id: string, parentId: string | null, data: JsonObject): JsonObject => ({
    type: 'custom',
    id,
    parentId,
    customType: 'pi-livecraft.basalt-sampling',
    data,
  })
  const carried = await readTwice(
    commandStub({
      full: { entries: [sampling('preset', null, { preset: 'focused' })], leafId: 'preset' },
      tail: { entries: [messageEntry('answer', 'preset', 'assistant')], leafId: 'answer' },
    }),
    new SessionHistoryCache(),
  )
  assert.equal(carried.basaltSampling, 'focused')

  const cleared = await readTwice(
    commandStub({
      full: { entries: [sampling('preset', null, { preset: 'creative' })], leafId: 'preset' },
      tail: { entries: [sampling('cleared', 'preset', {})], leafId: 'cleared' },
    }),
    new SessionHistoryCache(),
  )
  assert.equal(cleared.basaltSampling, undefined)
})

test('marks appended forkable messages with the current fork entry ids', async () => {
  const cache = new SessionHistoryCache()
  const command = commandStub({
    full: { entries: [messageEntry('one', null)], leafId: 'one' },
    tail: { entries: [messageEntry('two', 'one')], leafId: 'two' },
  })

  const history = await readTwice(command, cache, new Set(['two']))

  assert.deepEqual(history.messages[1], {
    entryId: 'two',
    role: 'user',
    content: [],
    forkEntryId: 'two',
  })
})

test('keeps only the most recent sessions and clears them on lifecycle events', async () => {
  const cache = new SessionHistoryCache({ maxSessions: 2, maxBytes: 1_000_000 })
  const history: SessionHistory = {
    cursor: 'one',
    messages: [],
    thinkingLevel: '',
    controls: {},
    bytes: 0,
  }
  cache.set('a', history)
  cache.set('b', history)
  cache.get('a')
  cache.set('c', history)

  // Reading `a` made it the newest, so the bounded store dropped the least recent session.
  assert.equal(cache.get('b'), undefined)
  assert.equal(cache.get('a')?.cursor, 'one')
  cache.dropSession('a')
  assert.equal(cache.get('a'), undefined)
  cache.clear()
  assert.equal(cache.get('c'), undefined)
})

test('drops the least recent histories once the retained conversation budget is exceeded', async () => {
  const cache = new SessionHistoryCache({ maxSessions: 10, maxBytes: 100 })
  const large: SessionHistory = {
    cursor: 'one',
    messages: [],
    thinkingLevel: '',
    controls: {},
    bytes: 80,
  }
  cache.set('a', large)
  cache.set('b', large)
  cache.set('c', large)

  assert.equal(cache.get('a'), undefined)
  assert.equal(cache.get('b'), undefined)
  assert.equal(cache.get('c')?.bytes, 80)
})

test('externalizes inline images once while extending a retained session history', async () => {
  const images = new SessionImageStore()
  const cache = new SessionHistoryCache({ images })
  const data = Buffer.alloc(900, 7).toString('base64')
  const calls: { since?: unknown }[] = []
  const command = commandStub({
    full: {
      entries: [{
        type: 'message',
        id: 'm1',
        parentId: null,
        message: {
          role: 'assistant',
          content: [
            { type: 'image', mimeType: 'image/png', data },
          ],
        },
      }],
      leafId: 'm1',
    },
    tail: { entries: [], leafId: 'm1' },
  }, calls)

  const history = await loadSessionHistory('with-images', command, cache)
  const part = (history.messages[0].content as JsonObject[])[0]
  assert.equal(part.data, undefined)
  assert.match(String(part.imageRef), /^[0-9a-f]{64}$/)
  assert.equal(images.bytes, 900)
  assert.ok(images.get(String(part.imageRef)))
  assert.ok(history.bytes < 500, 'the retained history bound excludes image bytes')

  await loadSessionHistory('with-images', command, cache)
  assert.equal(calls[1].since, history.cursor, 'the warm read uses the cursor, not a full reload')
  assert.equal(images.bytes, 900, 'an unchanged image is not stored twice')
})
