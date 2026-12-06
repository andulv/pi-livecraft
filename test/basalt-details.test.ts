import assert from 'node:assert/strict'
import test from 'node:test'
import { BasaltDetailsService } from '../server/features/basalt/basalt-details.ts'
import { parseBasaltDetailsReport } from '../shared/basalt-details.ts'
import type { ManagerEvent } from '../shared/types.ts'
import type { ManagerClient } from '../server/manager-client.ts'

// The extension imports Pi's SDK types, which Pi supplies at runtime; load it dynamically.
const { basaltDetails } = await import(
  new URL('../pi-extensions/basalt/details.ts', import.meta.url).href
) as { basaltDetails(...bodies: unknown[]): unknown }

const status = {
  service: 'basalt',
  model: 'qwen4-35b-a3b-nvfp4',
  loaded: true,
  loading: false,
  asleep: false,
  concurrency: { running: 1, queued: 0 },
  activity: { requests: 5, in_flight: 1 },
  models: [{ id: 'qwen4-35b-a3b-nvfp4', status: { value: 'loaded' } }],
}
const metrics = {
  engine: { version: '0.7.0', quant: 'IQ2_S', kv: 'int8', context: 262144, spec: 8 },
  live: {
    state: 'generating',
    phase: 'thinking',
    prompt_tokens: 85984,
    generated: 1283,
    tok_s: 66.1,
    queued: 0,
  },
  requests: [{
    id: 'r_1',
    path: '/v1/chat/completions',
    time: 1796575384.18,
    prompt_tokens: 100,
    reused: 90,
    output_tokens: 5,
    decode_tok_s: 52.4,
    input: 'never copied',
  }],
  best: { prefill: { tok_s: 1125.2 }, decode: { tok_s: 71.3 } },
  totals: {
    since: 1796560403,
    requests: 5,
    prompt: 500,
    reused: 450,
    written: 50,
    prompt_ms: 900,
    decode_ms: 4000,
  },
  hardware: {
    gpus: [{
      index: 0,
      util: 99,
      mem_used: 15e9,
      mem_total: 17e9,
      temp: 57,
      pcie_gen: 4,
      pcie_width: 8,
    }],
    cpu: 50.5,
  },
  hardware_static: { gpus: [{ index: 0, name: 'RTX 5060 Ti' }], cores: 8 },
  history: { tok_s: [60, 61, 'x'] },
}
const slots = [{ id: 0, n_ctx: 262144, is_processing: true, ctx_used: 87277 }]
const logs = { lines: [{ id: 7, t: 1796577075.875, src: 'eng', lvl: 'info', msg: 'prompt read' }] }

test('normalizes Basalt status, metrics, slots, and log into a validated report', () => {
  const details = basaltDetails(status, metrics, slots, logs)
  const report = parseBasaltDetailsReport({
    protocol: 'pi-livecraft.basalt-details',
    version: 1,
    nonce: 'n',
    fetchedAt: 1,
    details,
  })
  const parsed = report?.details
  assert.deepEqual(parsed?.live, {
    state: 'generating',
    phase: 'thinking',
    promptTokens: 85984,
    generated: 1283,
    tokensPerSecond: 66.1,
    contextUsed: 87277,
    contextSize: 262144,
    queued: 0,
  })
  assert.equal(parsed?.requests[0].time, 1796575384180)
  assert.equal(JSON.stringify(parsed).includes('never copied'), false)
  assert.deepEqual(parsed?.hardware.gpus[0], {
    name: 'RTX 5060 Ti',
    pcie: 'PCIe 4.0 x8',
    utilPercent: 99,
    memUsedBytes: 15e9,
    memTotalBytes: 17e9,
    temperatureC: 57,
  })
  assert.deepEqual(parsed?.speedHistory, [60, 61, 0])
  assert.deepEqual(parsed?.log, [
    { id: 7, time: 1796577075875, level: 'info', source: 'eng', message: 'prompt read' },
  ])
  assert.equal(parseBasaltDetailsReport({ ...report, details: { live: {} } }), undefined)
})

test('answers a details read with the report carrying its nonce, sharing concurrent reads', async () => {
  const messages: string[] = []
  let service: BasaltDetailsService
  const manager = {
    async request(request: { command: { message: string } }) {
      messages.push(request.command.message)
      const nonce = request.command.message.split(' ')[1]
      const event = (data: object): ManagerEvent => ({
        kind: 'event',
        event: 'pi',
        sessionId: 's',
        data: {
          type: 'extension_ui_request',
          method: 'setStatus',
          statusKey: 'pi-livecraft.basalt-details',
          statusText: JSON.stringify(data),
        },
      })
      // A stale report for another read must not answer this one.
      service.receiveManagerEvent(
        event({
          protocol: 'pi-livecraft.basalt-details',
          version: 1,
          nonce: 'old',
          fetchedAt: 1,
          error: 'stale',
        }),
      )
      service.receiveManagerEvent(
        event({
          protocol: 'pi-livecraft.basalt-details',
          version: 1,
          nonce,
          fetchedAt: 2,
          error: 'Basalt is not configured in this Pi session.',
        }),
      )
      return {}
    },
  } as unknown as ManagerClient
  service = new BasaltDetailsService(manager, async () => true)
  const [first, second] = await Promise.all([service.read('s', false), service.read('s', false)])
  assert.equal(messages.length, 1)
  assert.match(messages[0], /^\/livecraft-basalt-details [0-9a-f-]{36}$/)
  assert.equal(first.error, 'Basalt is not configured in this Pi session.')
  assert.equal(second, first)

  await service.read('s', true)
  assert.match(messages[1], / log$/)
})

test('never sends the command to a session without the Basalt extension', async () => {
  let sent = false
  const manager = {
    async request() {
      sent = true
      return {}
    },
  } as unknown as ManagerClient
  const service = new BasaltDetailsService(manager, async () => false)
  await assert.rejects(service.read('s', false), /no Basalt extension/)
  assert.equal(sent, false)
})
