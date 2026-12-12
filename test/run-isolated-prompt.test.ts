import assert from 'node:assert/strict'
import { lstat, mkdtemp, mkdir, readFile, symlink, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import {
  availableModels,
  linkProfileFile,
  selectIsolatedModel,
} from '../server/run-isolated-prompt.ts'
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

test('selects the cheapest model within a requested provider family', () => {
  const choice = selectIsolatedModel(
    listed([
      cheapRemote,
      {
        id: 'qwen-token-plan-pro',
        provider: 'qwen-token-plan-individual',
        reasoning: false,
        cost: { input: 2, output: 4 },
      },
      {
        id: 'qwen-token-plan-lite',
        provider: 'qwen-token-plan-cn',
        reasoning: false,
        cost: { input: 0.5, output: 1 },
      },
    ]),
    { requestedProvider: 'qwen' },
  )
  assert.deepEqual(choice, {
    provider: 'qwen-token-plan-cn',
    modelId: 'qwen-token-plan-lite',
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

/** Creates a main/isolated profile pair and returns their auth.json paths. */
async function profilePair(name: string): Promise<{ main: string; isolated: string }> {
  const root = await mkdtemp(join(tmpdir(), `livecraft-profile-${name}-`))
  const main = join(root, 'main')
  const isolated = join(root, 'isolated')
  await mkdir(main)
  await mkdir(isolated)
  return { main: join(main, 'auth.json'), isolated: join(isolated, 'auth.json') }
}

test('links a missing isolated auth file and reads through the main file', async () => {
  const { main, isolated } = await profilePair('read')
  await writeFile(main, '{"anthropic":{"type":"oauth"}}')
  assert.equal(await linkProfileFile(main, isolated), true)
  assert.equal((await lstat(isolated)).isSymbolicLink(), true)
  assert.equal(await readFile(isolated, 'utf8'), '{"anthropic":{"type":"oauth"}}')
})

test('keeps the newer main credentials when replacing an older isolated copy', async () => {
  const { main, isolated } = await profilePair('main-newer')
  await writeFile(isolated, '{"anthropic":{"refresh":"old"}}')
  await utimes(isolated, new Date(1_000), new Date(1_000))
  await writeFile(main, '{"anthropic":{"refresh":"new"}}')
  assert.equal(await linkProfileFile(main, isolated), true)
  assert.equal(await readFile(main, 'utf8'), '{"anthropic":{"refresh":"new"}}')
  assert.equal(await readFile(isolated, 'utf8'), '{"anthropic":{"refresh":"new"}}')
})

test('moves a newer isolated token to the main profile before linking', async () => {
  const { main, isolated } = await profilePair('isolated-newer')
  await writeFile(main, '{"anthropic":{"refresh":"old"}}')
  await utimes(main, new Date(1_000), new Date(1_000))
  await writeFile(isolated, '{"anthropic":{"refresh":"rotated"}}')
  assert.equal(await linkProfileFile(main, isolated), true)
  assert.equal(await readFile(main, 'utf8'), '{"anthropic":{"refresh":"rotated"}}')
  assert.equal(await readFile(isolated, 'utf8'), '{"anthropic":{"refresh":"rotated"}}')
})

test('moves an only isolated copy to the main profile instead of dropping it', async () => {
  const { main, isolated } = await profilePair('only-isolated')
  await writeFile(isolated, '{"zai":{"type":"api_key"}}')
  assert.equal(await linkProfileFile(main, isolated), true)
  assert.equal(await readFile(main, 'utf8'), '{"zai":{"type":"api_key"}}')
  assert.equal(await readFile(isolated, 'utf8'), '{"zai":{"type":"api_key"}}')
})

test('keeps an existing correct link without touching either file', async () => {
  const { main, isolated } = await profilePair('existing-link')
  await writeFile(main, '{"anthropic":{"type":"oauth"}}')
  await symlink(main, isolated)
  assert.equal(await linkProfileFile(main, isolated), true)
  assert.equal(await readFile(main, 'utf8'), '{"anthropic":{"type":"oauth"}}')
})
