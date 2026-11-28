import assert from 'node:assert/strict'
import test from 'node:test'
import { formatSessionTime } from '../src/features/workspace/session-time.ts'

test('formats updates from today as a compact time', () => {
  const now = new Date(2026, 7, 14, 12).getTime()
  assert.equal(formatSessionTime(new Date(2026, 7, 14, 9, 5).getTime(), now), '09:05')
  assert.equal(formatSessionTime(new Date(2026, 7, 14, 23, 59).getTime(), now), '23:59')
})

test('formats earlier updates as a day or year', () => {
  const now = new Date(2026, 0, 20).getTime()
  assert.equal(formatSessionTime(new Date(2026, 0, 14, 9, 5).getTime(), now), 'Jan 14')
  assert.equal(formatSessionTime(new Date(2025, 7, 14, 9, 5).getTime(), now), '2025')
})
