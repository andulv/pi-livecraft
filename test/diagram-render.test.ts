import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdtemp, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import {
  DiagramRenderError,
  renderWorkspaceDiagram,
  type ReladrawRenderer,
} from '../server/features/diagram/render.ts'
import { WorkspaceFileError } from '../server/workspace-file.ts'

async function workspaceWithDiagram(name = 'diagram.reladraw', content = 'node a\n') {
  const root = await mkdtemp(join(tmpdir(), 'livecraft-diagram-'))
  const path = join(root, name)
  await writeFile(path, content)
  return { root, path }
}

test('renders an unchanged diagram once for repeated requests', async () => {
  const { root, path } = await workspaceWithDiagram()
  let spawns = 0
  const renderer: ReladrawRenderer = async () => {
    spawns += 1
    return '<svg>cached</svg>'
  }
  const first = await renderWorkspaceDiagram(root, path, renderer)
  const second = await renderWorkspaceDiagram(root, path, renderer)
  assert.equal(spawns, 1)
  assert.equal(second.svg, first.svg)
})

test('re-renders when the diagram changes', async () => {
  const { root, path } = await workspaceWithDiagram()
  let spawns = 0
  const renderer: ReladrawRenderer = async () => {
    spawns += 1
    return `<svg>${spawns}</svg>`
  }
  await renderWorkspaceDiagram(root, path, renderer)
  // Same size, new mtime: a save that rewrote identical bytes still re-renders.
  const later = new Date(Date.now() + 2000)
  await utimes(path, later, later)
  const rewritten = await renderWorkspaceDiagram(root, path, renderer)
  // A different size re-renders too.
  await writeFile(path, 'node a\nnode b\n')
  const grown = await renderWorkspaceDiagram(root, path, renderer)
  assert.equal(spawns, 3)
  assert.equal(rewritten.svg, '<svg>2</svg>')
  assert.equal(grown.svg, '<svg>3</svg>')
})

test('concurrent requests share one render', async () => {
  const { root, path } = await workspaceWithDiagram()
  let spawns = 0
  let entered = false
  let release!: () => void
  const gate = new Promise<void>((resolveGate) => {
    release = resolveGate
  })
  const renderer: ReladrawRenderer = async () => {
    spawns += 1
    entered = true
    await gate
    return '<svg>shared</svg>'
  }
  const first = renderWorkspaceDiagram(root, path, renderer)
  while (!entered) await new Promise((tick) => setTimeout(tick, 1))
  // Give the first request a beat to register its in-flight render.
  await new Promise((tick) => setTimeout(tick, 5))
  const second = renderWorkspaceDiagram(root, path, renderer)
  release()
  const [a, b] = await Promise.all([first, second])
  assert.equal(spawns, 1)
  assert.equal(b.svg, a.svg)
})

test('refuses paths that are not .reladraw files', async () => {
  const root = await mkdtemp(join(tmpdir(), 'livecraft-diagram-'))
  await writeFile(join(root, 'notes.txt'), 'text')
  await assert.rejects(
    renderWorkspaceDiagram(root, 'notes.txt', async () => '<svg/>'),
    (error: unknown) => error instanceof WorkspaceFileError && error.status === 415,
  )
})

test('surfaces the renderer diagnostic as a DiagramRenderError', async () => {
  const { root, path } = await workspaceWithDiagram('broken.reladraw')
  const renderer: ReladrawRenderer = () =>
    Promise.reject(new DiagramRenderError('broken.reladraw:3: "c" does not say', 422))
  await assert.rejects(
    renderWorkspaceDiagram(root, path, renderer),
    (error: unknown) =>
      error instanceof DiagramRenderError && error.status === 422
      && error.message.startsWith('broken.reladraw:3'),
  )
})

test('a failed render is not cached', async () => {
  const { root, path } = await workspaceWithDiagram()
  let spawns = 0
  let fail = true
  const renderer: ReladrawRenderer = async () => {
    spawns += 1
    if (fail) throw new DiagramRenderError('bad statement', 422)
    return '<svg>recovered</svg>'
  }
  await assert.rejects(
    renderWorkspaceDiagram(root, path, renderer),
    (error: unknown) => error instanceof DiagramRenderError,
  )
  fail = false
  const recovered = await renderWorkspaceDiagram(root, path, renderer)
  assert.equal(spawns, 2)
  assert.equal(recovered.svg, '<svg>recovered</svg>')
})

test('renders a real diagram with the reladraw CLI when installed', async (t) => {
  const installed = await new Promise<boolean>((resolve) => {
    execFile('reladraw', ['--help'], (error) => resolve(!error))
  })
  if (!installed) t.skip('reladraw is not installed')
  const { root, path } = await workspaceWithDiagram(
    'real.reladraw',
    'node browser "Browser"\nnode api "API server"  right of browser\n',
  )
  const diagram = await renderWorkspaceDiagram(root, path)
  assert.match(diagram.svg, /<svg[\s>]/)
})
