import assert from 'node:assert/strict'
import test from 'node:test'
import { isOpenUiSummary } from '../src/features/conversation/openui-summary.ts'

const summary = `root = Stack([title, result], "column", "s")
title = TextContent("Test run", "large-heavy")
result = TextContent("18 passed · 2 failed · 1 skipped")`

test('accepts a static summary using the installed stock component signatures', () => {
  assert.ok(isOpenUiSummary(summary))
})

test('unsupported, malformed and active programs stay source', () => {
  for (
    const source of [
      summary.replace('"column"', '"invalid"'),
      summary.replace('title, result', 'root, result'),
      summary.replace('TextContent', 'Button'),
      summary.replace('Test run', '![image](https://example.org)'),
      summary.replace('"Test run"', '@ToAssistant("Test run")'),
      summary.replace('Test run', 'x'.repeat(4096)),
      summary + '\nq = Query("workspace", {})',
      summary.slice(0, -1),
    ]
  ) assert.equal(isOpenUiSummary(source), false, source)
})
