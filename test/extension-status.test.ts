import assert from 'node:assert/strict'
import test from 'node:test'
import {
  applyExtensionStatus,
  isDisplayableStatusKey,
  statusDisplayText,
} from '../shared/extension-status.ts'

test('keeps private status payloads out of the displayed statuses', () => {
  assert.equal(isDisplayableStatusKey('agent'), false)
  assert.equal(isDisplayableStatusKey('pi-livecraft.quotas'), false)
  assert.equal(isDisplayableStatusKey('thinking'), true)
  assert.equal(isDisplayableStatusKey('livecraft.activity'), true)
})

test('reduces terminal-styled status text to one bounded plain line', () => {
  assert.equal(
    statusDisplayText(
      '\u001b[38;5;214mthinking:\u001b[39m high\n\u001b]8;;https://x\u0007link\u001b]8;;\u0007',
    ),
    'thinking: high link',
  )
  assert.equal(statusDisplayText('\u001b[2m \u001b[22m'), undefined)
  assert.equal(statusDisplayText(undefined), undefined)
  assert.equal(statusDisplayText('x'.repeat(500))?.length, 240)
})

test('sets, clears, and bounds a session’s statuses without mutating the previous record', () => {
  const first = applyExtensionStatus(undefined, 'thinking', 'thinking: high')
  const second = applyExtensionStatus(first, 'git', 'main')
  assert.deepEqual(first, { thinking: 'thinking: high' })
  assert.deepEqual(applyExtensionStatus(second, 'thinking', undefined), { git: 'main' })

  let many: Record<string, string> = {}
  for (let index = 0; index < 20; index++) many = applyExtensionStatus(many, `key${index}`, 'on')
  assert.equal(Object.keys(many).length, 16)
  assert.equal(many.key0, undefined)
  assert.equal(many.key19, 'on')
})
