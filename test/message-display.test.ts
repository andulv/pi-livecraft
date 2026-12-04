import assert from 'node:assert/strict'
import test from 'node:test'
import {
  assistantResponseNotices,
  conversationViewFromStorage,
  detailPresetFromViews,
  detailPresetViews,
  hasVisibleContent,
  isAssistantResponseMessage,
  isVisibleConversationMessage,
  mergeConsecutiveReasoningContent,
  mergeReasoningMessages,
  providerError,
  reasoningOnlyMessageText,
  reasoningExpandedByDefault,
  reasoningTextForDisplay,
  reasoningViewFromStorage,
  supersededProviderFailures,
  turnViewFromStorage,
  userPromptText,
} from '../src/features/conversation/message-display.ts'

test('defaults tool calls to shown and preserves visibility from older preferences', () => {
  assert.equal(conversationViewFromStorage(null, null), 'show')
  assert.equal(conversationViewFromStorage('unknown', null), 'show')
  assert.equal(conversationViewFromStorage('hide', null), 'hide')
  assert.equal(conversationViewFromStorage('show', 'false'), 'show')
  assert.equal(conversationViewFromStorage('simple', 'true'), 'hide')
  for (const value of ['semi-detailed', 'detailed', 'simple-expanded']) {
    assert.equal(conversationViewFromStorage(value, 'false'), 'show')
  }
  assert.equal(conversationViewFromStorage(null, 'false'), 'hide')
})

test('defaults reasoning display to live-only and rejects malformed stored values', () => {
  assert.equal(reasoningViewFromStorage('expanded'), 'expanded')
  assert.equal(reasoningViewFromStorage('live'), 'live')
  assert.equal(reasoningViewFromStorage('collapsed'), 'collapsed')
  assert.equal(reasoningViewFromStorage('hidden'), 'hidden')
  assert.equal(reasoningViewFromStorage('unknown'), 'live')
  assert.equal(reasoningViewFromStorage(null), 'live')
})

test('defaults turn summary display to shown and reads every supported mode', () => {
  assert.equal(turnViewFromStorage('show'), 'show')
  assert.equal(turnViewFromStorage('responses'), 'responses')
  assert.equal(turnViewFromStorage('hide'), 'hide')
  assert.equal(turnViewFromStorage('unknown'), 'show')
  assert.equal(turnViewFromStorage(null), 'show')
})

test('resolves reasoning expansion without affecting explicit disclosure controls', () => {
  assert.equal(reasoningExpandedByDefault('expanded', false), true)
  assert.equal(reasoningExpandedByDefault('live', true), true)
  assert.equal(reasoningExpandedByDefault('live', false), false)
  assert.equal(reasoningExpandedByDefault('collapsed', true), false)
  assert.equal(reasoningExpandedByDefault('hidden', true), false)
})

test('identifies response messages without treating tool or reasoning blocks as responses', () => {
  assert.equal(
    isAssistantResponseMessage({
      role: 'assistant',
      content: [{ type: 'text', text: 'Done.' }],
    }),
    true,
  )
  assert.equal(
    isAssistantResponseMessage({
      role: 'assistant',
      content: [{ type: 'image', mimeType: 'image/png', data: 'abc' }],
    }),
    true,
  )
  assert.equal(
    isAssistantResponseMessage({
      role: 'assistant',
      content: [{ type: 'toolCall', id: 'call_1', name: 'read' }],
    }),
    false,
  )
  assert.equal(
    isAssistantResponseMessage({
      role: 'assistant',
      content: [{ type: 'thinking', thinking: 'Working…' }],
    }),
    false,
  )
})

test('merges adjacent reasoning content without crossing visible output', () => {
  assert.deepEqual(
    mergeConsecutiveReasoningContent([
      { type: 'thinking', thinking: 'Inspect the files.' },
      { type: 'thinking', thinking: 'Then tighten the layout.' },
      { type: 'text', text: 'Visible response.' },
      { type: 'thinking', thinking: 'Check the result.' },
    ]),
    [
      { type: 'thinking', thinking: 'Inspect the files.\n\nThen tighten the layout.' },
      { type: 'text', text: 'Visible response.' },
      { type: 'thinking', thinking: 'Check the result.' },
    ],
  )
})

test('merges consecutive reasoning-only assistant messages into one disclosure', () => {
  const first = {
    role: 'assistant',
    model: 'fixture-model',
    content: [
      { type: 'thinking', thinking: 'Read the implementation.' },
      { type: 'toolCall', id: 'call_1', name: 'read' },
    ],
  }
  const second = {
    role: 'assistant',
    content: [
      { type: 'thinking', thinking: 'Plan the smallest change.' },
      { type: 'thinking', thinking: 'Keep the existing interaction model.' },
    ],
  }

  assert.equal(
    reasoningOnlyMessageText(first),
    'Read the implementation.',
  )
  assert.deepEqual(mergeReasoningMessages([first, second]), {
    ...first,
    content: [{
      type: 'thinking',
      thinking:
        'Read the implementation.\n\nPlan the smallest change.\n\nKeep the existing interaction model.',
    }],
  })
  assert.equal(
    mergeReasoningMessages([
      first,
      { role: 'assistant', content: [{ type: 'text', text: 'Visible response.' }] },
    ]),
    undefined,
  )
})

test('suppresses reasoning-only messages when reasoning is hidden', () => {
  const reasoningOnly = {
    role: 'assistant',
    content: [{ type: 'thinking', thinking: 'Internal draft' }],
  }
  const mixed = {
    role: 'assistant',
    content: [
      { type: 'thinking', thinking: 'Internal draft' },
      { type: 'text', text: 'Visible answer' },
    ],
  }

  assert.equal(isVisibleConversationMessage(reasoningOnly), true)
  assert.equal(isVisibleConversationMessage(reasoningOnly, false), false)
  assert.equal(isVisibleConversationMessage(mixed, false), true)
})

test('removes standard CSI SGR truecolor styling and resets', () => {
  assert.equal(
    reasoningTextForDisplay(
      'assistant',
      '\x1b[38;2;56;189;248mThinking:\x1b[39m details\x1b[0m',
    ),
    'Thinking: details',
  )
})

test('removes C1 CSI SGR sequences', () => {
  assert.equal(
    reasoningTextForDisplay('assistant', '\x9b1;38;2;56;189;248mThinking\x9b0m'),
    'Thinking',
  )
})

test('preserves Markdown, bracketed text, and non-SGR controls', () => {
  const text = '[38;2;56;189;248m **Markdown** \x1b[2J'

  assert.equal(reasoningTextForDisplay('assistant', text), text)

  const styledCustomContent = '\x1b[31mextension-owned\x1b[0m'
  assert.equal(reasoningTextForDisplay('custom', styledCustomContent), styledCustomContent)
})

test('keeps failed provider responses visible with their safe error details', () => {
  const message = {
    role: 'assistant',
    content: [],
    stopReason: 'error',
    errorMessage: 'Rate limit exceeded',
    model: 'gpt-5',
  }

  assert.equal(isVisibleConversationMessage(message), true)
  assert.equal(
    reasoningOnlyMessageText({
      role: 'assistant',
      content: [{ type: 'thinking', thinking: 'Partial reasoning' }],
      stopReason: 'error',
      errorMessage: 'Rate limit exceeded',
    }),
    undefined,
  )
  assert.deepEqual(providerError(message), {
    errorMessage: 'Rate limit exceeded',
    model: 'gpt-5',
  })
})

test('reports truncation, interruptions, and future stop codes without needing visible content', () => {
  const length = { role: 'assistant', stopReason: 'length', content: [] }
  const aborted = { role: 'assistant', stopReason: 'aborted', content: [] }
  const unknown = { role: 'assistant', stopReason: 'future_reason', content: [] }
  const malformed = { role: 'assistant', stopReason: 'raw provider diagnostic\nsecret=value' }
  const notices = assistantResponseNotices([length, aborted, unknown, malformed], true)

  assert.equal(notices.get(length)?.title, 'Response truncated')
  assert.equal(notices.get(aborted)?.title, 'Response interrupted')
  assert.deepEqual(notices.get(unknown), {
    title: 'Unexpected stop reason',
    detail: 'Pi reported an unrecognized stop reason: future_reason.',
  })
  assert.equal(notices.get(malformed)?.detail, 'Pi reported an unrecognized stop reason.')
})

test('only reports a missing answer for the final normal stop of a settled turn', () => {
  const user = { role: 'user' }
  const reasoning = {
    role: 'assistant',
    stopReason: 'stop',
    content: [{ type: 'thinking', thinking: 'Internal draft' }],
  }
  const empty = { role: 'assistant', stopReason: 'stop', content: [] }
  const answer = { role: 'assistant', stopReason: 'stop', content: 'Done.' }
  const call = {
    role: 'assistant',
    stopReason: 'stop',
    content: [{ type: 'toolCall', id: 'call_1', name: 'read' }],
  }
  const answeredTurn = [user, reasoning, answer, user, call, { role: 'toolResult' }]
  assert.equal(assistantResponseNotices(answeredTurn, false).size, 0)

  const messages = [...answeredTurn, user, reasoning, user, empty]
  const settled = assistantResponseNotices(messages, false)
  assert.deepEqual([...settled.keys()], [reasoning, empty])
  assert.equal(settled.get(reasoning)?.title, 'Model finished without an answer')
  assert.deepEqual([...assistantResponseNotices(messages, true).keys()], [reasoning])

  for (const stopReason of ['error', 'pending', 'toolUse', undefined]) {
    assert.equal(assistantResponseNotices([user, { ...empty, stopReason }], false).size, 0)
  }
})

test('uses a diagnostic message without exposing its stack when direct error text is absent', () => {
  assert.deepEqual(
    providerError({
      role: 'assistant',
      content: [],
      stopReason: 'error',
      diagnostics: [{
        error: { message: 'Provider connection closed', stack: 'sensitive implementation details' },
      }],
    }),
    { errorMessage: 'Provider connection closed' },
  )
})

test('collapses automatic retry attempts to their final empty provider failure', () => {
  const first = { role: 'assistant', content: [], stopReason: 'error' }
  const second = { role: 'assistant', content: [], stopReason: 'error' }
  const final = { role: 'assistant', content: [], stopReason: 'error' }
  const nextTurnFailure = { role: 'assistant', content: [], stopReason: 'error' }

  const superseded = supersededProviderFailures([
    { role: 'user', content: 'First request' },
    first,
    second,
    final,
    { role: 'user', content: 'Second request' },
    nextTurnFailure,
  ])

  assert.equal(superseded.has(first), true)
  assert.equal(superseded.has(second), true)
  assert.equal(superseded.has(final), false)
  assert.equal(superseded.has(nextTurnFailure), false)
})

test('extracts user text for retrying a failed turn', () => {
  assert.equal(
    userPromptText({
      role: 'user',
      content: [{ type: 'text', text: 'First line' }, { type: 'text', text: 'Second line' }],
    }),
    'First line\nSecond line',
  )
  assert.equal(userPromptText({ role: 'assistant', content: 'No retry prompt' }), undefined)
})

test('treats a referenced session image as visible without requiring its inline data', () => {
  assert.equal(
    hasVisibleContent([{
      type: 'image',
      mimeType: 'image/png',
      imageRef: 'a'.repeat(64),
    }]),
    true,
  )
  assert.equal(
    hasVisibleContent([{ type: 'image', mimeType: 'image/png', imageRef: '../not-a-hash' }]),
    false,
  )
})

test('maps each display preset to its documented tool, reasoning, and turn policy', () => {
  assert.deepEqual(detailPresetViews.full, {
    conversationView: 'show',
    reasoningView: 'expanded',
    turnView: 'show',
  })
  assert.deepEqual(detailPresetViews.medium, {
    conversationView: 'show',
    reasoningView: 'collapsed',
    turnView: 'responses',
  })
  assert.deepEqual(detailPresetViews.minimal, {
    conversationView: 'hide',
    reasoningView: 'hidden',
    turnView: 'hide',
  })
})

test('derives the matching preset from the display policies and custom otherwise', () => {
  assert.equal(detailPresetFromViews('show', 'expanded', 'show'), 'full')
  assert.equal(detailPresetFromViews('show', 'collapsed', 'responses'), 'medium')
  assert.equal(detailPresetFromViews('hide', 'hidden', 'hide'), 'minimal')
  assert.equal(detailPresetFromViews('show', 'live', 'show'), 'custom')
  assert.equal(detailPresetFromViews('hide', 'expanded', 'hide'), 'custom')
})
