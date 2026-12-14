import assert from 'node:assert/strict'
import test from 'node:test'
import { QuotaCache } from '../server/features/quotas/quota-cache.ts'
import type { BasaltServerStatus, ManagerEvent } from '../shared/types.ts'

// The extension modules import Pi's SDK types, which Pi supplies at runtime; load them dynamically.
const client = await import(new URL('../pi-extensions/basalt/client.ts', import.meta.url).href) as {
  normalizeServerUrl(value: string): string
  parseModelList(value: unknown): unknown[]
  parseServerStatus(value: unknown): BasaltServerStatus | undefined
  parseSamplingDefaults(value: unknown): Record<string, number> | undefined
}
const models = await import(new URL('../pi-extensions/basalt/models.ts', import.meta.url).href) as {
  thinkingLevelMap(modelId: string): Record<string, string | null>
}

const modelRows = [
  {
    id: 'qwen3.8-flash-next-iq3_s',
    object: 'model',
    status: { value: 'loading' },
    asleep: false,
    meta: { n_ctx: 262144 },
    architecture: { input_modalities: ['text', 'image'], output_modalities: ['text'] },
  },
  {
    id: 'qwen4-35b-a3b-nvfp4',
    object: 'model',
    status: { value: 'unloaded' },
    asleep: false,
    architecture: { input_modalities: ['text'], output_modalities: ['text'] },
  },
  { id: 'broken', status: { value: 'failed', error: 'no weights' } },
  { object: 'model' },
]

/** Trimmed from a live `GET /v1/status` taken during a model swap. */
const swappingStatus = {
  service: 'basalt',
  model: 'qwen3.8-flash-next-iq3_s',
  loaded: false,
  loading: true,
  load: { kind: 'weights', percent: 88, gib: 45.5 },
  asleep: false,
  uptime_s: 2038,
  concurrency: { serving: 1, requested: 1, running: 0, queued: 0 },
  activity: { requests: 30, in_flight: 0, last_request_at: 1796562382 },
  last_timings: { prompt_per_second: 596.3, predicted_per_second: 51.0 },
  machine: {
    gpu: {
      name: 'NVIDIA GeForce RTX 5060 Ti',
      used_mib: 14891.0,
      total_mib: 16311.0,
      util_pct: 0,
      temp_c: 35,
    },
  },
  models: modelRows,
  swap: {
    from: 'qwen4-35b-a3b-nvfp4',
    to: 'qwen3.8-flash-next-iq3_s',
    phase: 'loading',
    waiting: 2,
  },
}

test('normalizes Basalt server URLs to their root', () => {
  assert.equal(client.normalizeServerUrl(' https://basalt.example/v1/ '), 'https://basalt.example')
  assert.equal(client.normalizeServerUrl('http://127.0.0.1:8080'), 'http://127.0.0.1:8080')
})

test('reads context and image input from the Basalt model list', () => {
  assert.deepEqual(client.parseModelList({ object: 'list', data: modelRows }), [
    {
      id: 'qwen3.8-flash-next-iq3_s',
      status: 'loading',
      asleep: false,
      contextWindow: 262144,
      input: ['text', 'image'],
    },
    { id: 'qwen4-35b-a3b-nvfp4', status: 'unloaded', asleep: false, input: ['text'] },
    { id: 'broken', status: 'failed', error: 'no weights', asleep: false, input: ['text'] },
  ])
})

test('offers only the thinking levels each Basalt model family distinguishes', () => {
  assert.deepEqual(models.thinkingLevelMap('qwen3.8-flash-next-iq3_s'), {
    off: 'none',
    minimal: null,
    low: 'low',
    medium: 'medium',
    high: 'high',
    xhigh: null,
    max: null,
  })
  assert.deepEqual(models.thinkingLevelMap('qwen4-35b-a3b-nvfp4'), {
    off: 'none',
    minimal: null,
    low: 'low',
    medium: null,
    high: 'high',
    xhigh: 'max',
    max: null,
  })
  assert.equal(models.thinkingLevelMap('DeepSeek-V4.1-Flash').max, 'max')
  assert.equal(models.thinkingLevelMap('gemma-4-31b').low, null)
})

test('normalizes a Basalt status taken during a model swap', () => {
  assert.deepEqual(client.parseServerStatus(swappingStatus), {
    state: 'loading',
    model: 'qwen3.8-flash-next-iq3_s',
    loadPercent: 88,
    swap: { from: 'qwen4-35b-a3b-nvfp4', to: 'qwen3.8-flash-next-iq3_s', waiting: 2 },
    running: 0,
    queued: 0,
    requests: 30,
    lastRequestAt: 1796562382000,
    decodeTokensPerSecond: 51,
    promptTokensPerSecond: 596.3,
    uptimeSeconds: 2038,
    gpu: {
      name: 'NVIDIA GeForce RTX 5060 Ti',
      usedMib: 14891,
      totalMib: 16311,
      utilPercent: 0,
      temperatureC: 35,
    },
    models: [
      { id: 'qwen3.8-flash-next-iq3_s', status: 'loading', asleep: false },
      { id: 'qwen4-35b-a3b-nvfp4', status: 'unloaded', asleep: false },
      { id: 'broken', status: 'failed', asleep: false },
    ],
  })
  assert.equal(client.parseServerStatus({ status: 'ok' }), undefined)
  assert.equal(
    client
      .parseServerStatus({ ...swappingStatus, loading: false, loaded: true, swap: null })
      ?.state,
    'ready',
  )
})

test('caches the Basalt card, keeps its link when offline, and omits it when unconfigured', () => {
  const cache = new QuotaCache()
  const base = {
    protocol: 'pi-livecraft.quotas',
    version: 1,
    openai: { ok: true, data: [] },
    copilot: { ok: true, data: [] },
  }
  cache.receiveManagerEvent(statusEvent({ ...base, refreshedAt: 100 }))
  assert.equal(cache.snapshot(false).basalt, undefined)

  const status = client.parseServerStatus(swappingStatus)
  const statusUrl = 'https://basalt.example/'
  cache.receiveManagerEvent(statusEvent({
    ...base,
    refreshedAt: 200,
    basalt: { ok: true, data: [status], statusUrl },
  }))
  assert.deepEqual(cache.snapshot(false).basalt, {
    data: [status],
    updatedAt: 200,
    stale: false,
    statusUrl,
  })

  cache.receiveManagerEvent(statusEvent({
    ...base,
    refreshedAt: 300,
    basalt: { ok: false, error: 'The Basalt server is unreachable.', statusUrl },
  }))
  const offline = cache.snapshot(false).basalt
  assert.equal(offline?.stale, true)
  assert.equal(offline?.error, 'The Basalt server is unreachable.')
  assert.equal(offline?.statusUrl, statusUrl)

  // A link the card would render must be http(s).
  cache.receiveManagerEvent(statusEvent({
    ...base,
    refreshedAt: 400,
    basalt: { ok: true, data: [status], statusUrl: 'javascript:alert(1)' },
  }))
  assert.equal(cache.snapshot(false).basalt?.updatedAt, 200)
})

function statusEvent(report: unknown): ManagerEvent {
  return {
    kind: 'event',
    event: 'pi',
    sessionId: '',
    data: {
      type: 'extension_ui_request',
      method: 'setStatus',
      statusKey: 'pi-livecraft.quotas',
      statusText: JSON.stringify(report),
    },
  }
}

const progress = await import(
  new URL('../pi-extensions/basalt/progress.ts', import.meta.url).href
) as {
  promptProgress(data: unknown): { total: number; cache: number; processed: number } | undefined
  startsReply(data: unknown): boolean
  readingText(progress: { total: number; cache: number; processed: number }): string
  waitingText(status: BasaltServerStatus, model: string): string | undefined
}

test('reads prompt progress and the first reply chunk from Basalt stream chunks', () => {
  const chunk = (delta: object, extra: object = {}) => ({
    choices: [{ index: 0, delta }],
    ...extra,
  })
  const reading = chunk({ role: 'assistant', content: null }, {
    prompt_progress: { total: 60_000, cache: 30_000, processed: 43_210, time_ms: 900 },
  })
  assert.deepEqual(progress.promptProgress(reading), {
    total: 60_000,
    cache: 30_000,
    processed: 43_210,
  })
  assert.equal(progress.startsReply(reading), false)
  assert.equal(progress.startsReply(chunk({ role: 'assistant', content: '' })), false)
  assert.equal(progress.startsReply(chunk({ reasoning_content: 'Hm' })), true)
  assert.equal(progress.startsReply(chunk({ tool_calls: [{ index: 0 }] })), true)
  assert.equal(
    progress.readingText({ total: 60_000, cache: 30_000, processed: 43_210 }),
    'Basalt: reading prompt 72% (43k/60k, 30k cached)',
  )
  assert.equal(
    progress.readingText({ total: 169_420, cache: 0, processed: 169_400 }),
    'Basalt: reading prompt 99% (169k/169k)',
  )
})

test('explains what keeps a Basalt request from starting', () => {
  const status = client.parseServerStatus(swappingStatus)!
  assert.equal(
    progress.waitingText(status, 'qwen3.8-flash-next-iq3_s'),
    'Basalt: loading qwen3.8-flash-next-iq3_s 88% (unloading qwen4-35b-a3b-nvfp4)',
  )
  assert.equal(
    progress.waitingText(status, 'qwen4-35b-a3b-nvfp4'),
    'Basalt: waiting for qwen3.8-flash-next-iq3_s to load',
  )
  const ready = { ...status, state: 'ready' as const, swap: undefined, queued: 0 }
  assert.equal(progress.waitingText(ready, 'qwen3.8-flash-next-iq3_s'), undefined)
  assert.equal(
    progress.waitingText({ ...ready, queued: 2, running: 1 }, 'qwen3.8-flash-next-iq3_s'),
    'Basalt: queued (2 waiting, 1 running)',
  )
})

test('reads Basalt sampling defaults from /props and carries them through the quota cache', () => {
  assert.deepEqual(
    client.parseSamplingDefaults({
      default_generation_settings: {
        n_ctx: 262144,
        params: { temperature: 1.0, top_p: 0.95, top_k: 20, n_predict: -1 },
      },
    }),
    { temperature: 1, top_p: 0.95, top_k: 20 },
  )
  assert.equal(
    client.parseSamplingDefaults({ error: { message: 'the engine is not running' } }),
    undefined,
  )

  const cache = new QuotaCache()
  const status = {
    ...client.parseServerStatus(swappingStatus),
    samplingDefaults: { temperature: 0.3, top_p: 0.9, top_k: 20, min_p: 0, seed: 'x' },
    samplingDefaultsModel: 'qwen3-32b',
  }
  cache.receiveManagerEvent(statusEvent({
    protocol: 'pi-livecraft.quotas',
    version: 1,
    refreshedAt: 100,
    openai: { ok: true, data: [] },
    copilot: { ok: true, data: [] },
    basalt: { ok: true, data: [status], statusUrl: 'https://basalt.example/' },
  }))
  assert.deepEqual(cache.snapshot(false).basalt?.data[0].samplingDefaults, {
    temperature: 0.3,
    top_p: 0.9,
    top_k: 20,
    min_p: 0,
  })
  assert.equal(cache.snapshot(false).basalt?.data[0].samplingDefaultsModel, 'qwen3-32b')
})
