import assert from 'node:assert/strict'
import test from 'node:test'

const copilot = { provider: 'github-copilot', id: 'mai-code-2' }
const failure = {
  role: 'assistant',
  provider: copilot.provider,
  model: copilot.id,
  stopReason: 'error',
  errorMessage: 'github-copilot API error (429): rate limited',
}

type AssistantMessage = typeof failure
type Hooks = {
  session_start(): void
  before_provider_request(): void
  after_provider_response(
    event: { status: number; headers: Record<string, string> },
    ctx: { model?: typeof copilot },
  ): void
  message_end(event: { message: AssistantMessage }): { message: AssistantMessage } | undefined
}

// Pi supplies its SDK at runtime; it is not a Livecraft dependency.
const { default: register } = await import(
  new URL('../pi-extensions/copilot-rate-limits.ts', import.meta.url).href
) as {
  default: (pi: {
    on<K extends keyof Hooks>(event: K, handler: Hooks[K]): void
    appendEntry(customType: string, data: unknown): void
  }) => void
}

function request() {
  const hooks: Partial<Hooks> = {}
  const samples: { customType: string; data: unknown }[] = []
  register({
    on: (event, handler) => {
      hooks[event] = handler
    },
    appendEntry: (customType, data) => {
      samples.push({ customType, data })
    },
  })
  const activate = () => hooks.session_start!()
  const start = () => hooks.before_provider_request!()
  activate()
  start()
  return {
    activate,
    samples,
    start,
    response: (status: number, headers: Record<string, string>, model = copilot) =>
      hooks.after_provider_response!({ status, headers }, { model }),
    end: (message = failure) => hooks.message_end!({ message })?.message,
  }
}

test('appends only concise, allowlisted details from a Copilot 429', (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2030-01-01T00:00:00Z') })
  const turn = request()
  turn.response(429, {
    'retry-after': '60',
    'x-usage-ratelimit-session': 'ent=100&rem=0&rst=2030-01-01T00%3A02%3A00Z',
    'x-usage-ratelimit-weekly': 'ent=1000&rem=12.5',
    'x-usage-ratelimit-unknown': 'rem=99',
  })
  assert.deepEqual(turn.end(), {
    ...failure,
    errorMessage:
      `${failure.errorMessage} · Retry after 2030-01-01 00:01 UTC · Session: 0% left, resets 2030-01-01 00:02 UTC · Weekly: 12.5% left`,
  })
  assert.equal(turn.end(), undefined)
})

test('records one bounded, allowlisted header sample per session activation', () => {
  const turn = request()
  const responseHeaders = {
    'retry-after': '60',
    'x-github-request-id': ' 123A:456B ',
    'x-ratelimit-limit-requests': '9',
    'x-usage-ratelimit-session': 'ent=100&rem=5',
    'x-ratelimit-reset-tokens': '9'.repeat(513),
    'x-request-id': 'not\nprintable',
    'set-cookie': 'not collected',
    'authorization': 'not collected',
    'x-ratelimit-unknown': 'not collected',
  }
  turn.response(200, responseHeaders)
  turn.response(429, responseHeaders, { provider: 'openai', id: copilot.id })
  assert.deepEqual(turn.samples, [])

  turn.response(429, responseHeaders)
  turn.start()
  turn.response(429, { 'retry-after': '120' })
  assert.deepEqual(turn.samples, [{
    customType: 'pi-livecraft.copilot-429',
    data: {
      headers: {
        'retry-after': '60',
        'x-github-request-id': '123A:456B',
        'x-ratelimit-limit-requests': '9',
        'x-usage-ratelimit-session': 'ent=100&rem=5',
      },
    },
  }])

  turn.activate()
  turn.start()
  turn.response(429, {})
  assert.equal(turn.samples.length, 2)
  assert.deepEqual(turn.samples[1], {
    customType: 'pi-livecraft.copilot-429',
    data: { headers: {} },
  })
})

test('accepts absolute retry dates and prefers the millisecond header like Pi', (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2030-01-01T00:00:00Z') })
  const turn = request()
  turn.response(429, { 'retry-after': 'Tue, 01 Jan 2030 00:04:00 GMT' })
  assert.equal(
    turn.end()?.errorMessage,
    `${failure.errorMessage} · Retry after 2030-01-01 00:04 UTC`,
  )
  turn.start()
  turn.response(429, { 'retry-after': '60', 'retry-after-ms': '1200' })
  assert.equal(
    turn.end()?.errorMessage,
    `${failure.errorMessage} · Retry after 2030-01-01 00:00:02 UTC`,
  )
})

test('does not invent a retry time or a missing or unlimited window', () => {
  const turn = request()
  turn.response(429, {
    'retry-after': 'later',
    'x-usage-ratelimit-session': 'ent=100&rem=&rst=invalid',
    'x-usage-ratelimit-weekly': 'ent=-1&rem=100',
  })
  assert.equal(turn.end(), undefined)
})

test('discards a 429 hint after an automatic retry succeeds or a new request starts', () => {
  const turn = request()
  turn.response(429, { 'retry-after': '60' })
  turn.response(200, {})
  assert.equal(turn.end({ ...failure, stopReason: 'stop', errorMessage: '' }), undefined)
  assert.equal(turn.end(), undefined)

  turn.start()
  turn.response(429, { 'retry-after': '60' })
  turn.start()
  assert.equal(turn.end(), undefined)

  turn.start()
  turn.response(429, { 'retry-after': '60' })
  turn.response(429, {})
  assert.equal(turn.end(), undefined)
})

test('does not attach hints to other providers, models, or failures', () => {
  const turn = request()
  const headers = { 'retry-after': '60' }
  turn.response(429, headers, { provider: 'openai', id: copilot.id })
  assert.equal(turn.end({ ...failure, provider: 'openai' }), undefined)

  turn.start()
  turn.response(429, headers)
  assert.equal(turn.end({ ...failure, model: 'another-model' }), undefined)

  turn.start()
  turn.response(429, headers)
  assert.equal(turn.end({ ...failure, errorMessage: 'Connection reset' }), undefined)
})
