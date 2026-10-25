import assert from 'node:assert/strict'
import test from 'node:test'
import { availableModels, selectIsolatedModel } from '../server/run-isolated-prompt.ts'
import type { JsonObject } from '../shared/types.ts'

/** Builds a `get_available_models` response with the given model entries. */
function listed(models: JsonObject[]): JsonObject {
  return { type: 'response', command: 'get_available_models', success: true, data: { models } }
}

const cheapRemote: JsonObject = {
  id: 'meta-llama/llama-3.3-70b-instruct',
  provider: 'openrouter',
  reasoning: false,
  cost: { input: 0, output: 0 },
}
const localModel: JsonObject = {
  id: 'qwen3.8-flash-next-iq3_s',
  provider: 'llama.cpp',
  reasoning: true,
  cost: { input: 0, output: 0 },
}
const paidModel: JsonObject = {
  id: 'claude-opus-4-5',
  provider: 'anthropic',
  reasoning: true,
  cost: { input: 5, output: 25 },
}

test('waits for a requested model that extension discovery has not listed yet', () => {
  const choice = selectIsolatedModel(listed([cheapRemote, paidModel]), {
    requested: { provider: 'llama.cpp', modelId: 'qwen3.8-flash-next-iq3_s' },
  })
  assert.equal(choice, undefined)
})

test('selects the requested model once discovery lists it', () => {
  const choice = selectIsolatedModel(listed([cheapRemote, localModel]), {
    requested: { provider: 'llama.cpp', modelId: 'qwen3.8-flash-next-iq3_s' },
  })
  assert.deepEqual(choice, {
    provider: 'llama.cpp',
    modelId: 'qwen3.8-flash-next-iq3_s',
    source: 'requested',
  })
})

test('prefers the isolated profile default model over a cheaper listed model', () => {
  const choice = selectIsolatedModel(listed([cheapRemote, localModel]), {
    profileDefault: { provider: 'llama.cpp', modelId: 'qwen3.8-flash-next-iq3_s' },
  })
  assert.equal(choice?.source, 'profile')
  assert.equal(choice?.modelId, 'qwen3.8-flash-next-iq3_s')
})

test('falls back to the cheapest listed model when nothing is wanted', () => {
  const choice = selectIsolatedModel(listed([paidModel, cheapRemote]), {})
  assert.deepEqual(choice, {
    provider: 'openrouter',
    modelId: 'meta-llama/llama-3.3-70b-instruct',
    source: 'cheapest',
  })
})

test('returns undefined when nothing is listed yet', () => {
  assert.equal(selectIsolatedModel(listed([]), {}), undefined)
  assert.equal(selectIsolatedModel(undefined, {}), undefined)
})

test('ignores malformed model entries when reading the listing', () => {
  const models = availableModels(
    listed([localModel, { id: 'no-provider' }, 'junk' as unknown as JsonObject]),
  )
  assert.deepEqual(models, [{ provider: 'llama.cpp', modelId: 'qwen3.8-flash-next-iq3_s' }])
})
