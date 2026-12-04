import assert from 'node:assert/strict'
import test from 'node:test'
import { isOpenUiSummary } from '../src/features/conversation/openui-summary.ts'

const summary = `root = Stack([title, result], "column", "s")
title = TextContent("Test run", "large-heavy")
result = TextContent("18 passed · 2 failed · 1 skipped")`

test('accepts a static summary using the installed stock component signatures', () => {
  assert.ok(isOpenUiSummary(summary))
})

const report = `root = Stack([heading, views])
heading = TextContent("Release review", "large-heavy")
views = Tabs([overview, details])
overview = TabItem("overview", "Overview", [status])
details = TabItem("details", "Details", [detail])
status = TextContent("Ready for review")
detail = TextContent("One check needs attention")`

test('accepts stock tabs and rejects active content, invalid trees, and ambiguous tabs', () => {
  assert.ok(isOpenUiSummary(report))
  for (
    const source of [
      report.replace('"details"', '"overview"'),
      report.replace('"Details"', '" "'),
      report.replace('[status]', '[views]'),
      report.replace('[detail]', '[status]'),
      report.replace('overview, details', 'overview, heading'),
      report.replace('"Details"', '@ToAssistant("details")'),
      report.replace('TextContent("Ready for review")', 'Button("Run")'),
    ]
  ) assert.equal(isOpenUiSummary(source), false, source)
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
