import assert from 'node:assert/strict'
import test from 'node:test'
import { EventScope } from '../server/event-scope.ts'

test('a stream receives everything until its tab names the sessions it shows', () => {
  const scope = new EventScope()
  const stream = {}
  const delta = { event: 'pi', sessionId: 'a', data: { type: 'message_update' } }
  assert.equal(scope.delivers(stream, delta), true)
  scope.attach(stream, 'abcd1234')
  assert.equal(scope.delivers(stream, delta), true)
})

test('stream deltas reach only the tabs showing that session; everything else reaches every tab', () => {
  const scope = new EventScope()
  const showingA = {}
  const showingB = {}
  const showingNone = {}
  const neverReported = {}
  scope.attach(showingA, 'aaaaaaaa')
  scope.attach(showingB, 'bbbbbbbb')
  scope.attach(showingNone, 'cccccccc')
  scope.attach(neverReported, 'dddddddd')
  scope.focus('aaaaaaaa', ['session-a'])
  scope.focus('bbbbbbbb', ['session-b'])
  scope.focus('cccccccc', [])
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

test('focus may arrive before the stream opens and is forgotten when the stream closes', () => {
  const scope = new EventScope()
  const first = {}
  const second = {}
  const delta = { event: 'pi', sessionId: 'other', data: { type: 'message_update' } }

  scope.focus('abcd1234', ['mine'])
  scope.attach(first, 'abcd1234')
  assert.equal(scope.delivers(first, delta), false)

  scope.detach(first)
  // The tab names its sessions again when its stream reopens; until then it receives everything.
  scope.attach(second, 'abcd1234')
  assert.equal(scope.delivers(second, delta), true)
})
