import assert from 'node:assert/strict'
import test from 'node:test'
import { MetadataCache } from '../server/features/session-metadata/metadata-cache.ts'
import { SessionHistoryCache } from '../server/session-history.ts'
import { loadSnapshotRequests, type SnapshotRpcMeasurements } from '../server/snapshot-requests.ts'
import type { JsonObject } from '../shared/types.ts'

const userMessage: JsonObject = {
  type: 'message',
  id: 'one',
  parentId: null,
  message: { role: 'user', content: [] },
}

function fakeResponses(overrides: Record<string, JsonObject> = {}): Record<string, JsonObject> {
  return {
    get_state: { model: { provider: 'test', id: 'model' }, isStreaming: false },
    get_entries: { entries: [userMessage], leafId: 'one' },
    get_session_stats: { totalMessages: 1 },
    get_available_models: { models: [{ id: 'model' }] },
    get_commands: { commands: [{ name: 'command' }] },
    get_fork_messages: { messages: [{ entryId: 'one' }] },
    get_available_thinking_levels: { levels: ['off', 'high'] },
    ...overrides,
  }
}

test('loads independent snapshot RPCs, then history and model-dependent thinking levels', async () => {
  const calls: string[] = []
  const measurement: SnapshotRpcMeasurements = { waitsMs: {} }
  const result = await loadSnapshotRequests(
    'session-a',
    async (_sessionId, command) => {
      calls.push(String(command.type))
      const data = fakeResponses()
      return { data: data[String(command.type)] }
    },
    new MetadataCache(),
    new SessionHistoryCache(),
    measurement,
  )

  assert.deepEqual(result.stateData, {
    model: { provider: 'test', id: 'model' },
    isStreaming: false,
  })
  assert.equal(result.history.cursor, 'one')
  assert.deepEqual(result.history.messages, [
    { entryId: 'one', role: 'user', content: [], forkEntryId: 'one' },
  ])
  assert.deepEqual(result.stats, { totalMessages: 1 })
  assert.deepEqual(result.models, [{ id: 'model' }])
  assert.deepEqual(result.commands, [{ name: 'command' }])
  assert.deepEqual(result.forkMessages, [{ entryId: 'one' }])
  assert.deepEqual(result.thinkingLevels, ['off', 'high'])
  assert.deepEqual(result.cacheHits, [false, false, false, false])
  assert.deepEqual(
    new Set(calls.slice(0, 5)),
    new Set([
      'get_state',
      'get_session_stats',
      'get_available_models',
      'get_commands',
      'get_fork_messages',
    ]),
  )
  assert.equal(calls[5], 'get_entries')
  assert.equal(calls[6], 'get_available_thinking_levels')
  assert.deepEqual(
    Object.keys(measurement.waitsMs).sort(),
    [
      'state',
      'entries',
      'stats',
      'models',
      'commands',
      'fork',
      'thinking',
    ]
      .sort(),
  )
  assert.ok(Object.values(measurement.waitsMs).every((duration) => duration >= 0))
})

test('refreshes forkable messages when a new user turn is appended', async () => {
  const metadata = new MetadataCache()
  const histories = new SessionHistoryCache()
  const entry = (id: string, parentId: string | null): JsonObject => ({
    type: 'message',
    id,
    parentId,
    message: { role: 'user', content: id },
  })
  let forkReads = 0
  const respond = async (_sessionId: string, command: JsonObject) => {
    const data: Record<string, JsonObject> = {
      get_state: { model: { provider: 'test', id: 'model' } },
      get_session_stats: {},
      get_available_models: { models: [] },
      get_commands: { commands: [] },
      get_available_thinking_levels: { levels: ['off'] },
    }
    if (command.type === 'get_fork_messages') {
      forkReads += 1
      data.get_fork_messages = forkReads === 1
        ? { messages: [{ entryId: 'one' }] }
        : { messages: [{ entryId: 'one' }, { entryId: 'two' }] }
    }
    if (command.type === 'get_entries') {
      data.get_entries = command.since === 'one'
        ? { entries: [entry('two', 'one')], leafId: 'two' }
        : { entries: [entry('one', null)], leafId: 'one' }
    }
    return { data: data[String(command.type)] ?? {} }
  }

  await loadSnapshotRequests('session-a', respond, metadata, histories)
  const second = await loadSnapshotRequests('session-a', respond, metadata, histories)

  assert.equal(forkReads, 2)
  assert.deepEqual(second.history.messages, [
    { entryId: 'one', role: 'user', content: 'one', forkEntryId: 'one' },
    { entryId: 'two', role: 'user', content: 'two', forkEntryId: 'two' },
  ])
})

test('reads history for a cached session through the Pi entry cursor', async () => {
  const histories = new SessionHistoryCache()
  const entry = (id: string, parentId: string | null): JsonObject => ({
    type: 'message',
    id,
    parentId,
    message: { role: 'user', content: [] },
  })
  const calls: { type: string; since?: unknown }[] = []
  const respond = async (_sessionId: string, command: JsonObject) => {
    calls.push({ type: String(command.type), since: command.since })
    const data: Record<string, JsonObject> = {
      get_state: { model: { provider: 'test', id: 'model' } },
      get_session_stats: {},
      get_available_models: { models: [] },
      get_commands: { commands: [] },
      get_fork_messages: { messages: [] },
      get_available_thinking_levels: { levels: ['off'] },
    }
    if (command.type === 'get_entries') {
      data.get_entries = command.since === 'one'
        ? { entries: [entry('two', 'one')], leafId: 'two' }
        : { entries: [entry('one', null)], leafId: 'one' }
    }
    return { data: data[String(command.type)] ?? {} }
  }

  const first = await loadSnapshotRequests('session-a', respond, new MetadataCache(), histories)
  const second = await loadSnapshotRequests('session-a', respond, new MetadataCache(), histories)

  const entryCalls = calls.filter((call) => call.type === 'get_entries')
  assert.deepEqual(entryCalls, [{ type: 'get_entries', since: undefined }, {
    type: 'get_entries',
    since: 'one',
  }])
  assert.deepEqual(second.history.messages, [
    { entryId: 'one', role: 'user', content: [] },
    { entryId: 'two', role: 'user', content: [] },
  ])
  assert.equal(second.history.cursor, 'two')
  assert.equal(first.history.messages.length, 1)
})

test('observes an early session failure while other RPCs are still pending', async () => {
  const failure = new Error('Unknown session')
  const measurement: SnapshotRpcMeasurements = { waitsMs: {} }
  await assert.rejects(
    loadSnapshotRequests(
      'session-a',
      async (_sessionId, command) => {
        if (command.type === 'get_entries') throw failure
        if (command.type === 'get_available_models')
          await new Promise<void>((resolve) => setTimeout(resolve, 10))
        return { data: {} }
      },
      new MetadataCache(),
      new SessionHistoryCache(),
      measurement,
    ),
    failure,
  )
  assert.equal(measurement.failedCommand, 'entries')
  // Node's test runner also fails this test if a detached RPC rejects as unhandled.
  await new Promise<void>((resolve) => setTimeout(resolve, 20))
})
