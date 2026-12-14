import assert from 'node:assert/strict'
import test from 'node:test'
import { ConversationStream } from '../src/features/conversation/conversation-stream.ts'
import type { ToolExecution } from '../src/features/conversation/tool-protocol.ts'

test('one immutable frame publishes messages and executions together, even with late subscribers', () => {
  const stream = new ConversationStream()
  const messages = [{ id: 'live', message: { role: 'assistant' } }]
  const tools: ToolExecution[] = [{
    id: 'call',
    name: 'read',
    args: {},
    status: 'running',
    startedAt: 1,
  }]
  const initial = stream.getSnapshot()
  stream.publish(messages, tools)
  const frame = stream.getSnapshot()
  assert.equal(frame.liveMessages, messages)
  assert.equal(frame.toolExecutions, tools)
  assert.deepEqual(initial.liveMessages, [])
  const seen: unknown[] = []
  const unsubscribe = stream.subscribe(() => seen.push(stream.getSnapshot()))
  stream.publish(messages, tools)
  stream.publish()
  assert.deepEqual(seen, [])
  stream.publish([], [])
  unsubscribe()
  stream.publish(messages)
  assert.equal(seen.length, 1)
  assert.deepEqual(seen[0], initial)
  assert.equal(frame.liveMessages, messages)
})

test('a concurrent call does not pin another tool’s stale streaming payload in the badge', () => {
  const stream = new ConversationStream()
  const partial = {
    id: 'one',
    name: 'write',
    status: 'generating' as const,
    args: { text: 'value' },
    rawArguments: 'draft',
  }
  const other = {
    id: 'two',
    name: 'read',
    status: 'running' as const,
    args: {},
    partialResult: { toolCallId: 'two', toolName: 'read', content: 'preview', isError: false },
  }
  stream.publish([], [partial, other])
  const summary = stream.getToolSummary()
  assert.equal(summary[0]?.rawArguments, undefined)
  assert.equal(summary[0]?.args, undefined)
  assert.equal(summary[1]?.partialResult, undefined)
  assert.equal(stream.getTools()[1]?.partialResult?.content, 'preview')
  stream.publish(undefined, [{ ...partial, rawArguments: 'updated' }, other])
  assert.equal(stream.getToolSummary(), summary)
})

test('text and tool deltas leave the failure badge and history usage snapshot stable', () => {
  const stream = new ConversationStream()
  const tool: ToolExecution = {
    id: 'call',
    name: 'read',
    args: {},
    status: 'running',
    startedAt: 1,
  }
  const tools = [tool]
  stream.publish([], tools)
  stream.publish([{ id: 'live', message: { role: 'assistant', content: 'delta' } }])
  assert.equal(stream.getTools(), tools)
  const partialResult = {
    toolCallId: tool.id,
    toolName: tool.name,
    content: 'part',
    isError: false,
  }
  stream.publish(undefined, [{ ...tool, partialResult }])
  assert.notEqual(stream.getTools(), tools)
  assert.equal(stream.getToolSummary(), tools)
  const complete = [{ ...tool, result: { ...partialResult, isError: true } }]
  stream.publish(undefined, complete)
  assert.equal(stream.getToolSummary(), complete)
  stream.publish([], [])
  assert.deepEqual(stream.getToolSummary(), [])
})
