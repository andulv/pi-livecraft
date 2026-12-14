import assert from 'node:assert/strict'
import test from 'node:test'
import { codemodeChildCalls } from '../src/features/conversation/codemode-child-calls.ts'
import { groupToolExecutions } from '../src/features/conversation/message-display.ts'
import {
  formatToolData,
  provisionalToolName,
  stripCodemodeScriptHeader,
  stripScripts,
  toolCallPresentation,
  toolWriteContent,
} from '../src/features/conversation/tool-presentation.ts'
import {
  applyToolCallUpdate,
  applyToolExecutionResult,
  applyToolExecutionUpdate,
  interruptToolCallGeneration,
  isToolCallPending,
  toolCallInUpdate,
  toolCallsInMessage,
  toolContentText,
  toolExecutionDurationInEvent,
  toolExecutionInStartEvent,
  toolExecutionUpdateInEvent,
  toolResultInMessage,
  type ToolCall,
  type ToolExecution,
} from '../src/features/conversation/tool-protocol.ts'

test('extracts tool calls and their resolved result from Pi messages', () => {
  const calls = toolCallsInMessage({
    role: 'assistant',
    content: [
      { type: 'text', text: 'Je regarde.' },
      { type: 'toolCall', id: 'call_1', name: 'read', arguments: { path: 'src/App.tsx' } },
    ],
  })
  const result = toolResultInMessage({
    role: 'toolResult',
    toolCallId: 'call_1',
    toolName: 'read',
    content: [{ type: 'text', text: 'import App' }],
    isError: false,
  })

  assert.deepEqual(calls, [{ id: 'call_1', name: 'read', args: { path: 'src/App.tsx' } }])
  assert.deepEqual(result, {
    toolCallId: 'call_1',
    toolName: 'read',
    content: [{ type: 'text', text: 'import App' }],
    isError: false,
    details: undefined,
  })
  assert.equal(toolContentText(result?.content), 'import App')
})

test('tracks raw tool arguments from generation start to completion', () => {
  const partialCall = {
    type: 'toolCall',
    id: 'call_1',
    name: 'read',
    arguments: { path: 'src/App' },
  }
  const start = toolCallInUpdate({
    type: 'message_update',
    assistantMessageEvent: {
      type: 'toolcall_start',
      contentIndex: 1,
      partial: { content: [{ type: 'text' }, partialCall] },
    },
  })
  const delta = toolCallInUpdate({
    type: 'message_update',
    assistantMessageEvent: {
      type: 'toolcall_delta',
      contentIndex: 1,
      delta: '{"path":"src/App',
      partial: { content: [{ type: 'text' }, partialCall] },
    },
  })
  const end = toolCallInUpdate({
    type: 'message_update',
    assistantMessageEvent: {
      type: 'toolcall_end',
      contentIndex: 1,
      toolCall: {
        type: 'toolCall',
        id: 'call_1',
        name: 'read',
        arguments: { path: 'src/App.tsx' },
      },
    },
  })

  assert.deepEqual(start, {
    call: { id: 'call_1', name: 'read', args: { path: 'src/App' } },
    contentIndex: 1,
    delta: '',
    phase: 'start',
  })
  assert.deepEqual(delta, {
    call: { id: 'call_1', name: 'read', args: { path: 'src/App' } },
    contentIndex: 1,
    delta: '{"path":"src/App',
    phase: 'delta',
  })
  assert.deepEqual(end, {
    call: { id: 'call_1', name: 'read', args: { path: 'src/App.tsx' } },
    contentIndex: 1,
    delta: '',
    phase: 'end',
  })
  assert.equal(
    toolCallInUpdate({ type: 'message_update', assistantMessageEvent: { type: 'text_delta' } }),
    null,
  )
})

test('accepts delta-only tool calls before execution starts', () => {
  const start = toolCallInUpdate({
    type: 'message_update',
    assistantMessageEvent: { type: 'toolcall_start', contentIndex: 0 },
  })
  const firstDelta = toolCallInUpdate({
    type: 'message_update',
    assistantMessageEvent: {
      type: 'toolcall_delta',
      contentIndex: 0,
      delta: '{"path":"src/App',
    },
  })
  const secondDelta = toolCallInUpdate({
    type: 'message_update',
    assistantMessageEvent: {
      type: 'toolcall_delta',
      contentIndex: 0,
      delta: '.tsx"}',
    },
  })

  assert.deepEqual(start?.call, { id: '', name: '', args: {} })
  const executions = applyToolCallUpdate(
    applyToolCallUpdate(
      applyToolCallUpdate([], start!, 'draft_1'),
      firstDelta!,
      'unused',
    ),
    secondDelta!,
    'unused',
  )

  assert.equal(executions[0]?.status, 'generating')
  assert.equal(executions[0]?.rawArguments, '{"path":"src/App.tsx"}')
  assert.deepEqual(executions[0]?.args, { path: 'src/App.tsx' })
})

test('accumulates arguments and preserves interrupted generations', () => {
  const start = {
    call: { id: '', name: 'write', args: {} },
    contentIndex: 0,
    delta: '',
    phase: 'start' as const,
  }
  const delta = {
    call: { id: 'call_1', name: 'write', args: { path: 'note' } },
    contentIndex: 0,
    delta: '{"path":"note',
    phase: 'delta' as const,
  }
  const executions = applyToolCallUpdate(applyToolCallUpdate([], start, 'draft_1'), delta, 'unused')

  assert.deepEqual(
    executions.map((execution) => ({ ...execution, startedAt: 0 })),
    [{
      id: 'call_1',
      name: 'write',
      args: { path: 'note' },
      contentIndex: 0,
      rawArguments: '{"path":"note',
      status: 'generating',
      startedAt: 0,
    }],
  )
  assert.ok(executions[0]?.startedAt)
  assert.equal(interruptToolCallGeneration(executions)[0]?.status, 'interrupted')

  const completed = applyToolCallUpdate(executions, {
    call: { id: 'call_1', name: 'write', args: { path: 'note.md' } },
    contentIndex: 0,
    delta: '',
    phase: 'end',
  }, 'unused')
  assert.equal(completed[0]?.status, 'running')
  assert.deepEqual(completed[0]?.args, { path: 'note.md' })
  assert.equal(completed[0]?.rawArguments, undefined)
})

test('final results release partial output but preserve progress-only metadata', () => {
  const result = { toolCallId: 'one', toolName: 'read', content: 'done', isError: false }
  const details = { progress: 1 }
  const running = [{
    id: 'one',
    name: 'read',
    args: {},
    status: 'running' as const,
    partialResult: { ...result, content: 'preview', details },
  }]
  const settled = applyToolExecutionResult(running, result)
  assert.equal(settled[0]?.result, result)
  assert.equal(settled[0]?.partialResult?.content, undefined)
  assert.equal(settled[0]?.partialResult?.details, details)
  assert.equal(running[0]?.partialResult.content, 'preview')
  assert.equal(
    applyToolExecutionResult(running, { ...result, details: {} })[0]?.partialResult,
    undefined,
  )
  assert.equal(applyToolExecutionResult(running, { ...result, toolCallId: 'other' }), running)
})

test('returns one tool call identity per message so cards can memoize', () => {
  const message = {
    role: 'assistant',
    content: [{ type: 'toolCall', id: 'call_1', name: 'read', arguments: { path: 'a.ts' } }],
  }

  const first = toolCallsInMessage(message)
  const second = toolCallsInMessage(message)

  assert.equal(first, second)
  assert.equal(first[0], second[0])
  assert.notEqual(first, toolCallsInMessage({ ...message }))
})

test('parses accumulated arguments that close after a nested object', () => {
  const start = {
    call: { id: '', name: '', args: {} },
    contentIndex: 0,
    delta: '',
    phase: 'start' as const,
  }
  const deltas = ['{"edits":[{"oldText":"a","newText":"b"}', '],"path":"note.md"}']
  const executions = deltas.reduce(
    (current, delta) =>
      applyToolCallUpdate(current, {
        call: { id: 'call_1', name: '', args: {} },
        contentIndex: 0,
        delta,
        phase: 'delta',
      }, 'unused'),
    applyToolCallUpdate([], start, 'draft_1'),
  )

  // The first delta ends on an inner brace and stays unparsed; the last one completes.
  assert.equal(executions[0]?.rawArguments, deltas.join(''))
  assert.deepEqual(executions[0]?.args, {
    edits: [{ oldText: 'a', newText: 'b' }],
    path: 'note.md',
  })
})

test('preserves partial arguments through multiple deltas', () => {
  const start = {
    call: { id: '', name: 'read', args: {} },
    contentIndex: 0,
    delta: '',
    phase: 'start' as const,
  }
  const first = applyToolCallUpdate(applyToolCallUpdate([], start, 'draft_1'), {
    call: { id: 'call_1', name: 'read', args: { path: 'src/App' } },
    contentIndex: 0,
    delta: '{"path":"src/App',
    phase: 'delta',
  }, 'unused')
  const second = applyToolCallUpdate(first, {
    call: { id: 'call_1', name: 'read', args: { path: 'src/App.tsx' } },
    contentIndex: 0,
    delta: '.tsx"}',
    phase: 'delta',
  }, 'unused')

  assert.equal(second[0]?.status, 'generating')
  assert.deepEqual(second[0]?.args, { path: 'src/App.tsx' })
})

test('marks a tool call as pending until its result arrives', () => {
  assert.equal(isToolCallPending(undefined), true)
  assert.equal(
    isToolCallPending({ toolCallId: 'call_1', toolName: 'read', content: '', isError: false }),
    false,
  )
})

test('ignores non-tool content and formats tool arguments safely', () => {
  assert.deepEqual(
    toolCallsInMessage({ role: 'assistant', content: [{ type: 'text', text: 'Bonjour' }] }),
    [],
  )
  assert.equal(toolResultInMessage({ role: 'user', content: 'Bonjour' }), null)
  assert.equal(formatToolData({ command: 'pwd' }), '{\n  "command": "pwd"\n}')
})

test('carries details from Pi tool result messages in history', () => {
  const result = toolResultInMessage({
    role: 'toolResult',
    toolCallId: 'edit_1',
    toolName: 'edit',
    content: 'Successfully replaced 1 block(s).',
    isError: false,
    details: { diff: '+1 added', firstChangedLine: 1 },
  })
  assert.deepEqual(result, {
    toolCallId: 'edit_1',
    toolName: 'edit',
    content: 'Successfully replaced 1 block(s).',
    isError: false,
    details: { diff: '+1 added', firstChangedLine: 1 },
  })
})

test('extracts validated tool_execution_update events and rejects malformed ones', () => {
  assert.equal(toolExecutionUpdateInEvent({ type: 'other' }), null)
  assert.equal(toolExecutionUpdateInEvent({ type: 'tool_execution_update' }), null)
  assert.equal(
    toolExecutionUpdateInEvent({
      type: 'tool_execution_update',
      toolCallId: 'call_1',
      toolName: 'bash',
      partialResult: null,
    }),
    null,
  )

  const update = toolExecutionUpdateInEvent({
    type: 'tool_execution_update',
    toolCallId: 'call_1',
    toolName: 'bash',
    partialResult: { content: [{ type: 'text', text: 'line 1' }], details: { truncation: null } },
  })
  assert.equal(update?.toolCallId, 'call_1')
  assert.equal(update?.toolName, 'bash')
  assert.equal(toolContentText(update?.partialResult.content), 'line 1')
  assert.deepEqual(update?.partialResult.details, { truncation: null })
  assert.equal(
    toolExecutionUpdateInEvent({
      type: 'tool_execution_update',
      toolCallId: 'call_1',
      toolName: 'bash',
      partialResult: 'not an object',
    }),
    null,
  )
})

test('uses Pi authoritative tool execution durations and rejects invalid values', () => {
  assert.equal(toolExecutionDurationInEvent({ type: 'tool_execution_end', durationMs: 0 }), 0)
  assert.equal(
    toolExecutionDurationInEvent({ type: 'tool_execution_end', durationMs: 275.5 }),
    275.5,
  )
  assert.equal(
    toolExecutionDurationInEvent({ type: 'tool_execution_end', durationMs: -1 }),
    undefined,
  )
  assert.equal(
    toolExecutionDurationInEvent({ type: 'tool_execution_end', durationMs: Number.NaN }),
    undefined,
  )
  assert.equal(
    toolExecutionDurationInEvent({ type: 'tool_execution_start', durationMs: 100 }),
    undefined,
  )
})

test('replaces partial results for matching running executions', () => {
  const execution: ToolExecution = {
    id: 'call_1',
    name: 'bash',
    args: { command: 'ls' },
    status: 'running',
  }
  const executions = [{ ...execution }]

  const first = applyToolExecutionUpdate(executions, {
    toolCallId: 'call_1',
    toolName: 'bash',
    partialResult: { toolCallId: 'call_1', toolName: 'bash', content: 'a', isError: false },
  })
  assert.equal(toolContentText(first[0]?.partialResult?.content), 'a')

  const second = applyToolExecutionUpdate(first, {
    toolCallId: 'call_1',
    toolName: 'bash',
    partialResult: { toolCallId: 'call_1', toolName: 'bash', content: 'ab', isError: false },
  })
  assert.equal(toolContentText(second[0]?.partialResult?.content), 'ab')
})

test('does not touch executions that are not running', () => {
  const settled: ToolExecution = {
    id: 'call_1',
    name: 'bash',
    args: {},
    result: { toolCallId: 'call_1', toolName: 'bash', content: 'done', isError: false },
    status: 'running',
  }
  const executions = [settled]
  assert.equal(interruptToolCallGeneration(executions), executions)
  const updated = applyToolExecutionUpdate(executions, {
    toolCallId: 'call_1',
    toolName: 'bash',
    partialResult: { toolCallId: 'call_1', toolName: 'bash', content: 'partial', isError: false },
  })
  assert.equal(updated, executions)
  assert.equal(toolContentText(updated[0]?.result?.content), 'done')
  assert.equal(updated[0]?.partialResult, undefined)
})

test('extracts write tool content and rejects non-string arguments', () => {
  assert.equal(
    toolWriteContent({ content: 'Hello', path: 'note.md' }),
    'Hello',
  )
  assert.equal(toolWriteContent({ content: 'multiline\ntext', path: 'a' }), 'multiline\ntext')
  assert.equal(toolWriteContent(null), null)
  assert.equal(toolWriteContent({}), null)
  assert.equal(toolWriteContent({ path: 'a' }), null)
  assert.equal(toolWriteContent({ content: '' }), null)
  assert.equal(toolWriteContent({ content: 42 }), null)
})

test('strips executable HTML from the inline preview', () => {
  assert.equal(
    stripScripts(
      '<button onclick="run()">Open</button><script>run()</script>'
        + '<script src="app.js"></script><a href="javascript:run()">Run</a>'
        + '<img onerror=run() src="image.png">',
    ),
    '<button>Open</button><a>Run</a><img src="image.png">',
  )
})

test('keeps live Codemode children out of standalone cards before result details arrive', () => {
  const parent: ToolExecution = { id: 'script', name: 'codemode', args: {}, status: 'running' }
  const child = toolExecutionInStartEvent({
    type: 'tool_execution_start',
    toolCallId: 'script/1',
    toolName: 'read',
    args: { path: 'test.ts' },
    parentToolCallId: 'script',
  })
  assert.ok(child)
  assert.ok(child.startedAt)
  assert.equal(child.parentToolCallId, parent.id)

  const standalone: ToolExecution = { id: 'script/2', name: 'read', args: {}, status: 'running' }
  const otherParent = { id: 'other', name: 'other_tool', args: {} }
  const otherChild = { ...child, id: 'other/1', parentToolCallId: otherParent.id }
  const descendant = { ...child, id: 'script/1/1', parentToolCallId: child.id }
  const extras = new Map([child, standalone, otherChild, descendant].map((call) => [call.id, call]))
  const empty = new Map<string, ToolCall>()
  const scriptMessage = new Map<string, ToolCall>([[parent.id, parent]])
  const history = new Map<string, ToolCall>([[otherParent.id, otherParent]])

  const childrenByParent = new Map([[parent.id, [child, descendant]]])
  assert.deepEqual(groupToolExecutions(new Map([[parent.id, parent], ...extras]), history, empty), {
    standalone: [parent, standalone, otherChild],
    childrenByParent,
  })
  assert.deepEqual(groupToolExecutions(extras, history, scriptMessage), {
    standalone: [standalone, otherChild],
    childrenByParent,
  })
  assert.deepEqual(groupToolExecutions(extras, new Map([...history, ...scriptMessage]), empty), {
    standalone: [standalone, otherChild],
    childrenByParent,
  })
  assert.deepEqual(groupToolExecutions(extras, history, empty).standalone, [
    child,
    standalone,
    otherChild,
    descendant,
  ])
})

test('merges Codemode child calls by ID and uses live output only for the matching call', () => {
  const output = { toolCallId: 'script/1', toolName: 'bash', isError: false, content: 'done' }
  const first: ToolExecution = {
    id: 'script/1',
    name: 'bash',
    args: { command: 'echo live\necho second line' },
    status: 'running',
    result: output,
  }
  const second: ToolExecution = {
    id: 'script/2',
    name: 'bash',
    args: { command: 'other command' },
    status: 'running',
  }
  const calls = codemodeChildCalls('script', [
    { id: first.id, name: 'bash', args: '{"command":"preview"}', status: 'ok', durationMs: 12 },
    { id: 'script/?', name: 'bash', args: '{"command":"not real args"}', status: 'running' },
    {
      id: 'script/models.classify/1',
      name: 'models.classify',
      args: '{}',
      status: 'ok',
      cost: 0.02,
    },
  ], [first, second])
  assert.deepEqual(calls.map((call) => call.id), [first.id, second.id, 'script/models.classify/1'])
  assert.deepEqual(calls[0]?.args, first.args)
  assert.equal(calls[0]?.execution?.result, output)
  assert.equal(calls[0]?.durationMs, 12)
  assert.deepEqual(calls[1]?.args, second.args)
  assert.equal(calls[1]?.execution?.result, undefined)
  assert.equal(calls[2]?.cost, 0.02)
})

test('uses bounded saved arguments and preserves unavailable results and previews in history', () => {
  const saved = {
    calls: [
      { id: 'script/1', name: 'read', arguments: { path: 'saved.txt' }, status: 'ok' },
      { id: 'script/1/1', name: 'grep', status: 'error', error: 'failed to read' },
      { id: 'script/2', name: 'sleep', status: 'unfinished' },
    ],
    complete: false,
  }
  const result = toolResultInMessage({
    role: 'toolResult',
    toolCallId: 'script',
    toolName: 'codemode',
    nestedCalls: saved,
  })
  const calls = codemodeChildCalls(
    'script',
    [
      { id: 'script/1', name: 'read', args: '{"path":"truncated…', status: 'ok' },
      { id: 'script/?', name: 'bash', args: '{"command":"truncated…', status: 'cancelled' },
      { id: 'script/?', name: 'sleep', args: '{"duration":5}', status: 'cancelled' },
    ],
    [],
    result?.nestedCalls,
  )
  assert.deepEqual(calls[0]?.args, { path: 'saved.txt' })
  assert.equal(calls[0]?.execution, undefined)
  assert.equal(calls[1]?.argsPreview, '{"command":"truncated…')
  assert.equal(calls[1]?.status, 'cancelled')
  assert.equal(calls[2]?.id, 'script/2')
  assert.equal(calls[2]?.status, 'cancelled')
  assert.equal(calls[3]?.id, 'script/1/1')
  assert.equal(calls[3]?.error, 'failed to read')
  assert.equal(calls.length, 4)
})

test('codemode presentation shows the script and ignores calls without details', () => {
  const presentation = toolCallPresentation({
    id: 'call_1',
    name: 'codemode',
    args: { code: 'const file = await tools.read({ path: "a.ts" })' },
  })

  assert.match(presentation.expandedInput ?? '', /tools\.read/)
  assert.equal(presentation.headerDetail, undefined)
  assert.equal(presentation.nestedCalls, undefined)
})

test('codemode presentation lists nested calls from the result details', () => {
  const presentation = toolCallPresentation({
    id: 'call_1',
    name: 'codemode',
    args: { code: 'script' },
    details: {
      calls: [
        { id: 'call_1/1', name: 'bash', args: '{"command":"ls"}', status: 'ok', durationMs: 510 },
        {
          id: 'call_1/2',
          name: 'models.classify',
          args: '{"provider":"typesafe"}',
          status: 'ok',
          durationMs: 1900,
          cost: 0.0123,
        },
        { id: 'call_1/3', name: 'write', args: '{"path":"/tmp/x"}', status: 'cancelled' },
      ],
    },
  })

  assert.equal(presentation.headerDetail?.text, '3 nested calls · 1 model call')
  assert.equal(presentation.headerDetail?.title, 'bash, models.classify, write')
  assert.equal(presentation.headerDetail?.suffix, '$0.01')
  assert.deepEqual(presentation.nestedCalls?.map((call) => call.name), [
    'bash',
    'models.classify',
    'write',
  ])
  assert.equal(presentation.nestedCalls?.[0]?.durationMs, 510)
  assert.equal(presentation.nestedCalls?.[1]?.cost, 0.0123)
  assert.equal(presentation.nestedCalls?.[2]?.status, 'cancelled')
})

test('codemode presentation marks a running snapshot as so far', () => {
  const presentation = toolCallPresentation({
    id: 'call_1',
    name: 'codemode',
    args: { code: 'script' },
    details: {
      calls: [{ id: 'call_1/1', name: 'bash', args: '{"command":"ls"}', status: 'running' }],
    },
  })

  assert.equal(presentation.headerDetail?.text, '1 nested call so far')
  assert.equal(presentation.nestedCalls?.[0]?.status, 'running')
})

test('codemode presentation ignores invalid arguments and malformed call records', () => {
  assert.deepEqual(toolCallPresentation({ id: 'call_1', name: 'codemode', args: {} }), {})
  assert.deepEqual(toolCallPresentation({ id: 'call_1', name: 'codemode', args: null }), {})
  assert.deepEqual(
    toolCallPresentation({ id: 'call_1', name: 'codemode', args: { code: 42 } }),
    {},
  )
  assert.deepEqual(
    toolCallPresentation({
      id: 'call_1',
      name: 'codemode',
      args: { code: 'script' },
      details: { calls: [{ name: 42, status: 'unknown' }, null] },
    }),
    { expandedInput: 'script' },
  )
})

test('infers the codemode tool name from complete or partial arguments', () => {
  assert.equal(provisionalToolName({ code: 'await tools.bash({ command: "ls" })' }), 'codemode')
})

test('strips the codemode script header from output', () => {
  assert.equal(
    stripCodemodeScriptHeader(
      'Script completed\nWall time 3.8 seconds\nOutput:\n==> text 1/1 <==\nhello',
    ),
    '==> text 1/1 <==\nhello',
  )
  assert.equal(
    stripCodemodeScriptHeader(
      'Script completed\nWall time 2.0 seconds\nOutput:\n\n==> text 1/1 <==\nhi',
    ),
    '==> text 1/1 <==\nhi',
  )
  assert.equal(
    stripCodemodeScriptHeader(
      'Script failed\nWall time 1.2 seconds\nOutput:\npartial\n\nScript error:\nboom',
    ),
    'partial\n\nScript error:\nboom',
  )
  assert.equal(stripCodemodeScriptHeader('plain output'), 'plain output')
})
