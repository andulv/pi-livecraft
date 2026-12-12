import assert from 'node:assert/strict'
import test from 'node:test'
import { diagnosticError } from '../shared/diagnostic-error.ts'
import { validClientFields } from '../shared/client-log.ts'
import { pageInfo } from '../src/features/diagnostics/workload.ts'

test('client diagnostics retain only browser family, version, capabilities and build', () => {
  const info = pageInfo('private Firefox/156.2', ['event'])
  assert.equal(info.browser, 'firefox')
  assert.equal(info.browserMajor, 156)
  assert.equal(info.longTaskApi, 0)
  assert.equal(info.eventTiming, 1)
  assert.ok(validClientFields(info))
  assert.ok(!JSON.stringify(info).includes('private'))
})

test('classifies failures and groups Firefox stacks without sending URLs or user text', () => {
  const error = new Error('Pi manager is unavailable')
  error.stack =
    'run@http://localhost:3000/secret.js:45:123\nnext@http://localhost:3000/secret.js:84:19'
  const fields = diagnosticError(error)
  assert.equal(fields.framesAt, '45:123,84:19')
  assert.equal(fields.fault, 'manager-unavailable')
  assert.ok(validClientFields(fields))
  assert.ok(!JSON.stringify(fields).includes('secret'))
})

test('rejects unknown dimensions, payloads and malformed values', () => {
  for (
    const invalid of [
      { text: 'draft' },
      { browser: 'arbitrary' },
      { keysUnder50: -2 },
      { dom: Infinity },
      { revision: 'path/to/file' },
      { panel: {} },
      { constructor: 3 },
    ]
  ) {
    assert.equal(validClientFields(invalid), false)
  }
})
