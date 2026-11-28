import assert from 'node:assert/strict'
import test from 'node:test'
import { EventScope } from '../server/event-scope.ts'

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
