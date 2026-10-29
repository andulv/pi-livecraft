import assert from 'node:assert/strict'
import test from 'node:test'
import {
  buildPlanBundle,
  parseGoalSection,
  parseTaskTable,
  planDocKind,
  planFolderNumber,
  resolveTasks,
  splitFrontmatter,
} from '../server/features/plans/parse.ts'

test('recognises plan folder names and extracts the number', () => {
  assert.equal(planFolderNumber('plan103-restore-agent-web-tools'), 103)
  assert.equal(planFolderNumber('plan186'), 186)
  assert.equal(planFolderNumber('PLAN042-Slug'), 42)
  assert.equal(planFolderNumber('plans'), undefined)
  assert.equal(planFolderNumber('tasks'), undefined)
  assert.equal(planFolderNumber('plan'), undefined)
})

test('splits flat frontmatter fields and tolerates malformed blocks', () => {
  const head = [
    '---',
    'type: task',
    'description: "Task 103-01 - restore web tools"',
    'status: implemented',
    'updated: 2026-06-11T21:47:18+02:00',
    '---',
    '',
    '## Body follows',
  ]
    .join('\n')
  const { entries, body } = splitFrontmatter(head)
  assert.deepEqual(entries, {
    type: 'task',
    description: 'Task 103-01 - restore web tools',
    status: 'implemented',
    updated: '2026-06-11T21:47:18+02:00',
  })
  assert.equal(body, '\n## Body follows')
  assert.deepEqual(splitFrontmatter('no frontmatter here'), {
    entries: {},
    body: 'no frontmatter here',
  })
  const broken = splitFrontmatter('---\nbroken: [unclosed\n')
  assert.deepEqual(broken.entries, {})
  assert.deepEqual(splitFrontmatter('---\nkey:\n  nested: value\n---\n').entries, { key: '' })
})

test('derives the document kind from its file name', () => {
  assert.equal(planDocKind('plan103-spec.md'), 'spec')
  assert.equal(planDocKind('plan103-implementation.md'), 'implementation')
  assert.equal(planDocKind('plan103-prompt.md'), 'prompt')
  assert.equal(planDocKind('plan103.md'), 'plan')
  assert.equal(planDocKind('notes.md'), 'other')
})

test('extracts the goal paragraph from numbered and plain Goal headings', () => {
  const numbered = [
    '## 0. Required Context',
    '- list',
    '',
    '## 1. Goal',
    '',
    'Restore web tools.',
    'Fast.',
    '',
    '## 2. Context',
  ]
    .join('\n')
  assert.equal(parseGoalSection(numbered), 'Restore web tools. Fast.')
  const plain = ['# Title', '', '## Goal', 'One paragraph only.'].join('\n')
  assert.equal(parseGoalSection(plain), 'One paragraph only.')
  assert.equal(parseGoalSection('## Nothing here\n\nSome text.'), undefined)
  assert.equal(parseGoalSection('## Goal\n\n'), undefined)
})

test('parses the implementation task table into tasks', () => {
  const body = [
    '## 1. Tasks',
    '',
    'Allowed statuses: not-started, in-progress, blocked, implemented.',
    '',
    '| Status | Task |',
    '|---|---|',
    '| `implemented` | [Task P103-T01: Restore and filter local runtime tools](tasks/task103-01-restore-filter-local-tools.md) |',
    '| `blocked` | [Task P103-T02: Add regression tests](tasks/task103-02-test-verify-web-tools.md) |',
    '',
    '## 2. Task Parallelism',
  ]
    .join('\n')
  assert.deepEqual(parseTaskTable(body), [
    {
      title: 'Task P103-T01: Restore and filter local runtime tools',
      status: 'implemented',
      path: 'tasks/task103-01-restore-filter-local-tools.md',
    },
    {
      title: 'Task P103-T02: Add regression tests',
      status: 'blocked',
      path: 'tasks/task103-02-test-verify-web-tools.md',
    },
  ])
  assert.deepEqual(parseTaskTable('## No tasks section'), [])
  assert.deepEqual(parseTaskTable('## Tasks\n\n| Status | Task |\n|---|---|\n'), [])
})

test('prefers the implementation task table over task-file frontmatter', () => {
  const table = [{ title: 'T1', status: 'implemented' }]
  const files = [{ title: 'task103-01', status: 'blocked', path: 'tasks/task103-01.md' }]
  assert.equal(resolveTasks(table, files), table)
  assert.equal(resolveTasks([], files), files)
})

test('builds the card with explicit document presence and progress', () => {
  const bundle = buildPlanBundle(
    '.catherder/plans/plan103-restore-agent-web-tools',
    'plan103-restore-agent-web-tools',
    {
      path: '.catherder/plans/plan103-restore-agent-web-tools/plan103-spec.md',
      name: 'plan103-spec.md',
      kind: 'spec',
      description: 'Plan 103 spec',
      status: 'ready',
    },
    {
      path: '.catherder/plans/plan103-restore-agent-web-tools/plan103-implementation.md',
      name: 'plan103-implementation.md',
      kind: 'implementation',
      description: 'Plan 103 implementation',
      status: 'active',
    },
    'Restore web tools and filter by template patterns.',
    [{ title: 'Task T01', status: 'implemented' }, { title: 'Task T02', status: 'blocked' }],
  )
  assert.equal(bundle.number, 103)
  assert.equal(bundle.title, 'Plan 103 implementation')
  assert.equal(bundle.goal, 'Restore web tools and filter by template patterns.')
  assert.deepEqual(bundle.spec, { status: 'ready' })
  assert.deepEqual(bundle.implementation, { status: 'active' })
  assert.deepEqual(bundle.tasks, [
    { title: 'Task T01', status: 'implemented' },
    { title: 'Task T02', status: 'blocked' },
  ])
})

test('reports missing documents and falls back to the folder name', () => {
  const bundle = buildPlanBundle(
    'plans/plan225-stage-1',
    'plan225-stage-1',
    null,
    null,
    undefined,
    [],
  )
  assert.equal(bundle.title, 'plan225-stage-1')
  assert.equal(bundle.spec, null)
  assert.equal(bundle.implementation, null)
  assert.equal(bundle.goal, undefined)
  assert.deepEqual(bundle.tasks, [])
})
