import assert from 'node:assert/strict'
import test from 'node:test'
import {
  buildPlanBundle,
  parseFrontmatterEntries,
  planDocKind,
  planFolderNumber,
  taskProgress,
} from '../server/features/plans/parse.ts'

test('recognises plan folder names and extracts the number', () => {
  assert.equal(planFolderNumber('plan103-restore-agent-web-tools'), 103)
  assert.equal(planFolderNumber('plan186'), 186)
  assert.equal(planFolderNumber('PLAN042-Slug'), 42)
  assert.equal(planFolderNumber('plans'), undefined)
  assert.equal(planFolderNumber('tasks'), undefined)
  assert.equal(planFolderNumber('plan'), undefined)
})

test('parses flat frontmatter fields and tolerates malformed blocks', () => {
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
  assert.deepEqual(parseFrontmatterEntries(head), {
    type: 'task',
    description: 'Task 103-01 - restore web tools',
    status: 'implemented',
    updated: '2026-06-11T21:47:18+02:00',
  })
  assert.deepEqual(parseFrontmatterEntries('no frontmatter here'), {})
  assert.deepEqual(parseFrontmatterEntries('---\nbroken: [unclosed\n'), {})
  assert.deepEqual(parseFrontmatterEntries('---\nkey:\n  nested: value\n---\n'), { key: '' })
})

test('derives the document kind from its file name', () => {
  assert.equal(planDocKind('plan103-spec.md'), 'spec')
  assert.equal(planDocKind('plan103-implementation.md'), 'implementation')
  assert.equal(planDocKind('plan103-prompt.md'), 'prompt')
  assert.equal(planDocKind('plan103.md'), 'plan')
  assert.equal(planDocKind('notes.md'), 'other')
})

test('rolls up progress, status, and newest update for one plan', () => {
  const bundle = buildPlanBundle(
    '.catherder/plans/plan103-restore-agent-web-tools',
    'plan103-restore-agent-web-tools',
    [
      {
        path: '.catherder/plans/plan103-restore-agent-web-tools/plan103-spec.md',
        name: 'plan103-spec.md',
        kind: 'spec',
        description: 'Plan 103 spec',
        status: 'ready',
        updated: '2026-06-11T21:40:24+02:00',
      },
      {
        path: '.catherder/plans/plan103-restore-agent-web-tools/plan103-implementation.md',
        name: 'plan103-implementation.md',
        kind: 'implementation',
        description: 'Plan 103 implementation',
        status: 'active',
        updated: '2026-06-11T21:47:58+02:00',
      },
    ],
    [
      {
        path: '.catherder/plans/plan103-restore-agent-web-tools/tasks/task103-01.md',
        name: 'task103-01.md',
        status: 'implemented',
        updated: '2026-06-11T21:47:18+02:00',
      },
      {
        path: '.catherder/plans/plan103-restore-agent-web-tools/tasks/task103-02.md',
        name: 'task103-02.md',
        status: 'blocked',
        updated: '2026-06-12T09:00:00+02:00',
      },
    ],
  )
  assert.equal(bundle.number, 103)
  assert.equal(bundle.title, 'Plan 103 implementation')
  assert.equal(bundle.status, 'active')
  assert.equal(bundle.updated, '2026-06-12T09:00:00+02:00')
  assert.equal(bundle.doneCount, 1)
  assert.equal(bundle.totalTasks, 2)
})

test('falls back when frontmatter or task files are missing', () => {
  const bare = buildPlanBundle('plans/plan176-css-cleanup', 'plan176-css-cleanup', [], [])
  assert.equal(bare.title, 'plan176-css-cleanup')
  assert.equal(bare.status, undefined)
  assert.equal(bare.updated, undefined)
  assert.deepEqual(taskProgress([]), { doneCount: 0, totalTasks: 0 })

  const singleFile = buildPlanBundle('plans/plan067', 'plan067', [
    {
      path: 'plans/plan067/plan067.md',
      name: 'plan067.md',
      kind: 'plan',
      status: 'completed',
      updated: '2026-01-01T00:00:00Z',
    },
  ], [])
  assert.equal(singleFile.status, 'completed')
  assert.equal(singleFile.number, 67)
  assert.deepEqual(taskProgress(singleFile.tasks), { doneCount: 0, totalTasks: 0 })
})
