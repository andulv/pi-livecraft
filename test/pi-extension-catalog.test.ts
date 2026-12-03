import assert from 'node:assert/strict'
import { resolve } from 'node:path'
import test from 'node:test'
import { catalogWorkspacePaths } from '../server/features/pi-extension-catalog/extension-catalog.ts'

test('validates and deduplicates the registered workspace set for offline discovery', () => {
  const one = resolve('one')
  const two = resolve('two')
  assert.deepEqual(catalogWorkspacePaths([two, one, two]), [one, two])
  assert.deepEqual(catalogWorkspacePaths([]), [])
  assert.equal(catalogWorkspacePaths(['./relative']), undefined)
  assert.equal(catalogWorkspacePaths([`${one}\0`]), undefined)
  assert.equal(catalogWorkspacePaths(Array.from({ length: 65 }, () => one)), undefined)
})
