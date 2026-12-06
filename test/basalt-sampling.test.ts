import assert from 'node:assert/strict'
import test from 'node:test'
import {
  basaltSamplingReport,
  latestBasaltSampling,
  parseBasaltSampling,
} from '../shared/basalt-sampling.ts'

test('accepts only known Basalt sampling presets from entry data', () => {
  assert.equal(parseBasaltSampling({ preset: 'balanced' }), 'balanced')
  assert.equal(parseBasaltSampling({ preset: 'wild' }), undefined)
  assert.equal(parseBasaltSampling({}), undefined)
})

test('reads the preset of the active branch only', () => {
  const entries = [
    {
      type: 'custom',
      id: 'a',
      parentId: null,
      customType: 'pi-livecraft.basalt-sampling',
      data: { preset: 'focused' },
    },
    { type: 'message', id: 'b', parentId: 'a' },
    {
      type: 'custom',
      id: 'c',
      parentId: 'b',
      customType: 'pi-livecraft.basalt-sampling',
      data: { preset: 'creative' },
    },
  ]
  assert.equal(latestBasaltSampling(entries, 'c'), 'creative')
  assert.equal(latestBasaltSampling(entries, 'b'), 'focused')
  assert.equal(latestBasaltSampling(entries, undefined), undefined)
})

test('offers the selector only for Basalt models in sessions with the Basalt extension', () => {
  const commands = [{ name: 'basalt' }]
  const basalt = { provider: 'basalt', id: 'qwen4-35b-a3b-nvfp4' }
  assert.deepEqual(basaltSamplingReport('focused', basalt, commands), {
    supported: true,
    preset: 'focused',
  })
  assert.deepEqual(basaltSamplingReport(undefined, basalt, commands), { supported: true })
  assert.deepEqual(basaltSamplingReport('focused', { provider: 'openai' }, commands), {
    supported: false,
  })
  assert.deepEqual(basaltSamplingReport('focused', basalt, []), { supported: false })
})
