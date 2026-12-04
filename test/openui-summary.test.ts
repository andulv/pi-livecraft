import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { createParser } from '@openuidev/react-lang'
import { library } from '../src/features/conversation/openui-library.ts'

// The same parser OpenUiSummary.tsx uses to decide between rendering and showing source.
const parser = createParser(library.toJSONSchema(), library.root)
const resolves = (source: string) => parser.parse(source).root !== null

test('the stock parser resolves everything OpenUI Lang supports, including our components', () => {
  for (
    const source of [
      'root = Stack([a, b], "row", "s", "start", "start", true)\na = TextContent("x")\nb = Tag("y", null, "sm", "info")',
      // Deep nesting and stock components render; Livecraft no longer curates the vocabulary.
      'root = Stack([a])\na = Stack([b], "row")\nb = Stack([c], "row")\nc = BarChart(["x"], [Series("s", [1])])',
      'root = Stack([f])\nf = DraftPrompt("Next", "Investigate the failure.")',
      'root = Stack([s])\ns = ScrollingTextView("", "Untitled passage.")',
      'root = Stack([t])\nt = TextContent(@Sum([1, 2, 3]))',
    ]
  ) assert.ok(resolves(source), source)
})

test('nothing renders without a resolvable root', () => {
  for (
    const source of ['', 'not a program', 'root = Fancy("x")']
  ) assert.equal(resolves(source), false, source)
})

test('the agent skill examples resolve with the registered library', () => {
  const skill = readFileSync(
    new URL('../pi-skills/livecraft-openui/SKILL.md', import.meta.url),
    'utf8',
  )
  const examples = [...skill.matchAll(/```openui\n([^`]+)```/g)].map((match) => match[1])
  assert.ok(examples.length >= 2, String(examples.length))
  for (const program of examples) assert.ok(resolves(program), program)
})
