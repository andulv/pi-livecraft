import assert from 'node:assert/strict'
import test from 'node:test'
import { ManagerClient, ManagerOutage } from '../server/manager-client.ts'

test('one disconnect and one periodic summary across failed manager retries', () => {
  const outage = new ManagerOutage()
  assert.equal(outage.recovered(0), undefined)
  assert.equal(outage.closed(0), 'disconnected')
  for (let time = 500; time < 60_000; time += 500) assert.equal(outage.closed(time), undefined)
  assert.equal(outage.closed(60_000), 'retrying')
  assert.deepEqual(outage.recovered(60_500), { durationMs: 60_500, failedRetries: 120 })
  assert.equal(outage.closed(61_000), 'disconnected')
  assert.deepEqual(outage.recovered(61_500), { durationMs: 500, failedRetries: 0 })
})

test('waits briefly before reporting an unavailable manager', async () => {
  const client = new ManagerClient('127.0.0.1', 0)
  let settled = false
  const request = client.request({ action: 'list' }).finally(() => {
    settled = true
  })

  await new Promise((resolve) => setTimeout(resolve, 20))
  assert.equal(settled, false)
  await assert.rejects(request, /Pi manager is unavailable/)
})
