import assert from 'node:assert/strict'
import test from 'node:test'
import { EventScope, streamResume } from '../server/event-scope.ts'
import { LiveSessionEvents } from '../server/session-snapshot.ts'
import { assistantMessageAfterEvent } from '../shared/assistant-message-stream.ts'

test('resume provides the skipped prefix before new deltas, without repeating lifecycle effects', () => {
  const live = new LiveSessionEvents()
  const delta = (text: string) => ({
    type: 'message_update',
    assistantMessageEvent: { type: 'text_delta', contentIndex: 0, delta: text },
  })
  live.receive({ type: 'agent_start' }, 1)
  live.receive({ type: 'message_start', message: { role: 'assistant', content: [] } }, 2)
  live.receive(delta('before'), 3)
  live.receive(delta(' hidden'), 4)
  live.receive({ type: 'queue_update', steering: ['next'] }, 5)
  const frame = streamResume('s', 5, live.snapshot())
  assert.equal(frame.sequence, 5)
  assert.ok(Array.isArray(frame.data))
  assert.deepEqual(frame.data.map((event) => event.type), ['message_start', 'message_update'])
  const prefix = assistantMessageAfterEvent(null, frame.data[1])
  assert.deepEqual(assistantMessageAfterEvent(prefix, delta(' visible'))?.content, [
    { type: 'text', text: 'before hidden visible' },
  ])
  live.receive({ type: 'agent_settled' }, 6)
  assert.deepEqual(streamResume('s', 6, live.snapshot()).data, [])
})

test('a stream receives everything until it names the sessions its tab shows', () => {
  const scope = new EventScope()
  const delta = { event: 'pi', sessionId: 'a', data: { type: 'message_update' } }
  assert.equal(scope.delivers({}, delta), true)
})

test('stream deltas reach only the tabs showing that session; everything else reaches every tab', () => {
  const scope = new EventScope()
  const showingA = {}
  const showingB = {}
  const showingNone = {}
  const neverReported = {}
  scope.focus(showingA, ['session-a'])
  scope.focus(showingB, ['session-b'])
  scope.focus(showingNone, [])
  const streams = [showingA, showingB, showingNone, neverReported]

  for (
    const type of [
      'message_start',
      'message_update',
      'message_end',
      'tool_execution_start',
      'tool_execution_update',
    ]
  ) {
    const event = { event: 'pi', sessionId: 'session-a', data: { type } }
    assert.deepEqual(
      streams.map((stream) => scope.delivers(stream, event)),
      [true, false, false, true],
      type,
    )
  }

  // `tool_execution_end` refreshes the Git widget for any session in the workspace, and lifecycle
  // events drive the session list.
  for (
    const event of [
      { event: 'pi', sessionId: 'session-z', data: { type: 'tool_execution_end' } },
      { event: 'pi', sessionId: 'session-z', data: { type: 'agent_start' } },
      { event: 'pi', sessionId: 'session-z', data: { type: 'extension_ui_request' } },
      { event: 'session_created', sessionId: 'session-z' },
    ]
  ) {
    for (const stream of streams) {
      assert.equal(scope.delivers(stream, event), true, JSON.stringify(event))
    }
  }
})

test('focus belongs to one stream: a newer stream of the same tab starts unscoped', () => {
  const scope = new EventScope()
  const delta = { event: 'pi', sessionId: 'other', data: { type: 'message_update' } }
  const before = {}
  scope.focus(before, ['mine'])
  assert.equal(scope.delivers(before, delta), false)
  // A reopened stream names its sessions again on open; until then it receives everything.
  const after = {}
  assert.equal(scope.delivers(after, delta), true)
  scope.focus(after, ['mine'])
  assert.equal(scope.delivers(after, delta), false)
  // Refocusing replaces the previous set.
  scope.focus(after, ['other'])
  assert.equal(scope.delivers(after, delta), true)
})
